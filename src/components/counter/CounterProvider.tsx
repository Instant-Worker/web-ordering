"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { nativeBridge, tagNativeDevice, type ServanaCounterNative } from "@/lib/printing/bridge";
import { createPreviewBridge, type PreviewTicket } from "@/lib/printing/preview";
import {
  builtinPrinter,
  clearSetup,
  defaultSetup,
  normalizePrinter,
  readSetup,
  routePrinter,
  suggestPaperWidth,
  writeSetup,
  type LocalPrintSetup,
} from "@/lib/printing/local-setup";
import { PrintSpooler, type SpoolerAlert, type SpoolerJob } from "@/lib/printing/spooler";
import { CounterApiError, CounterClient } from "@/lib/counter/api";
import type { EnrollResult, EnrollStart } from "@/lib/counter/enroll";
import { indexMenu, type MenuIndex } from "@/lib/counter/cart";
import { coalesce } from "@/lib/counter/coalesce";
import { CounterLive, liveUrl, type LiveState } from "@/lib/counter/live";
import { DEFAULT_HEARTBEAT_SECONDS, LATE_ALARM_MS, NO_LATE, printerReport, readHeartbeat, type LateTickets, type PrinterReport } from "@/lib/counter/late";
import {
  DEFAULT_SOUND_SETTINGS,
  holdsIncoming,
  newIncomingOrders,
  newServiceRequests,
  playSound,
  readSoundSettings,
  unlockAudio,
  writeSoundSettings,
  type SoundSettings,
} from "@/lib/counter/sounds";
import type { LiveTopic } from "@/lib/counter/live-protocol";
import { spoolerApi } from "@/lib/counter/print-api";
import { reservationChanges, reservationNotice, type ReservationList, type ReservationStatus } from "@/lib/counter/reservations";
import { LocalJournal, readSecret, writeSecret } from "@/lib/counter/storage";
import type { ServiceRequestView, Snapshot } from "@/lib/counter/types";
import { forgetStaff, reportError, setTelemetryContext, track } from "@/lib/telemetry/browser";

/*
 * State shared by every Counter screen: the API client with the device and cashier tokens, the last
 * snapshot of the store, the print spooler and its alerts, and short notices.
 *
 * New work reaches the device over the live socket (ADR-027): a print job starts printing as soon as
 * the server has it. The API is polled as well, often while the socket is down and rarely while it is up,
 * so a lost socket message only delays a print by one poll.
 */

/** `setup`: just paired, the manager picks the stations and printers of this device (KSR-03). */
export type Phase = "boot" | "pair" | "setup" | "signin" | "ready";

export interface Notice {
  id: number;
  tone: "success" | "error" | "info";
  text: string;
}

interface CounterState {
  phase: Phase;
  client: CounterClient;
  snapshot: Snapshot | null;
  menu: MenuIndex | null;
  online: boolean;
  /** Whether the live socket is connected; while it is not, the app polls every PRINT_POLL_DOWN_MS. */
  live: LiveState;
  /** Goes up when orders or tables changed at the store; screens that list them read again. */
  storeVersion: number;
  alerts: SpoolerAlert[];
  printJobs: SpoolerJob[];
  previewEnabled: boolean;
  previewTickets: PreviewTicket[];
  hasShell: boolean;
  /** The printing bridge in use: the Android shell, or the on-screen printer when it is on; null otherwise. */
  bridge: ServanaCounterNative | null;
  /** What this device prints with, kept on the device (ADR-110). */
  printSetup: LocalPrintSetup;
  /** Saves the printers of this device; false when the device cannot keep them. */
  savePrintSetup(setup: LocalPrintSetup): boolean;
  notices: Notice[];
  /** Pairing (KSR-11): sign in with an account that may manage devices, then pick the store. */
  startEnroll(email: string, password: string): Promise<EnrollStart>;
  finishEnroll(input: { storeId: string; name: string }): Promise<void>;
  cancelEnroll(): Promise<void>;
  /** Leaves the setup screen after pairing. */
  finishSetup(): void;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  refresh(): Promise<void>;
  syncPrints(): Promise<void>;
  resolvePrint(job: SpoolerJob, outcome: "printed" | "reprint" | "cancel"): Promise<void>;
  retryPrint(job: SpoolerJob): Promise<void>;
  /** Prints a ticket held because auto print is off, or a late one: a person tapped it (`manual: true`). */
  printNow(job: SpoolerJob): Promise<void>;
  /** Kitchen tickets unprinted for 10 minutes, as the server counts them (KSR-04); read with every device heartbeat. */
  late: LateTickets;
  /** "Cetak semua yang terlambat": prints every late ticket of this device, oldest first. Resolves with how many were sent to the printer. */
  printLate(): Promise<number>;
  /** The last device heartbeat (KSR-04): when it went through and the printer state it carried. */
  heartbeat: { at: number; ok: boolean; printer: PrinterReport | null } | null;
  setPreviewEnabled(on: boolean): void;
  clearPreview(): void;
  notify(tone: Notice["tone"], text: string): void;
  setOnline(online: boolean): void;
  /** Reads everything on screen again: the snapshot, the lists and the print queue (pull to refresh). */
  reloadAll(): Promise<void>;
  sounds: SoundSettings;
  setSounds(settings: SoundSettings): void;
  /** The store's reservations for today and the next days (ADR-046); null until read or while signed out. */
  reservations: ReservationList | null;
  /** Marks a guest arrived or no-show; every till's list follows through the live topic. */
  markReservation(id: string, outcome: "arrived" | "no_show"): Promise<boolean>;
  /** Guests' open requests from their tables (call a waiter, bring the bill), oldest first. */
  serviceRequests: ServiceRequestView[];
  /** Marks a table request done; it leaves every till's list. */
  resolveServiceRequest(request: ServiceRequestView): Promise<void>;
  /** Guest orders that arrived since the cashier last opened Pesanan: the tab badge and the Jual banner. */
  unseenOrders: string[];
  markOrdersSeen(): void;
  /** Runs an action and turns any failure into a notice; returns undefined when it failed. */
  attempt<T>(action: () => Promise<T>): Promise<T | undefined>;
}

const Ctx = createContext<CounterState | null>(null);

export function useCounter(): CounterState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useCounter outside CounterProvider");
  return value;
}

/**
 * Print jobs are read this often while the live socket is down: a new job starts within this time, which
 * leaves room in the 5 second budget for a printer that takes 2 seconds and one ticket ahead of it.
 */
const PRINT_POLL_DOWN_MS = 1_000;
/** And this often while it is up, in case a socket message was lost. */
const PRINT_POLL_LIVE_MS = 15_000;
const SNAPSHOT_POLL_DOWN_MS = 30_000;
const SNAPSHOT_POLL_LIVE_MS = 60_000;
/** Events that arrive together (one order, several tickets) cause one read. */
const EVENT_DEBOUNCE_MS = 60;
/** While the internet is down the app tries the server this often, and sounds the alarm this often. */
const OFFLINE_RETRY_MS = 5_000;
const OFFLINE_ALARM_MS = 30_000;

export function CounterProvider({ children }: { children: ReactNode }) {
  // One client for the app's lifetime; its tokens change in place when the device pairs or a cashier signs in.
  const [client] = useState(() => new CounterClient({ deviceToken: null, sessionToken: null }));

  const [phase, setPhase] = useState<Phase>("boot");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [online, setOnline] = useState(true);
  const [live, setLive] = useState<LiveState>("down");
  const [storeVersion, setStoreVersion] = useState(0);
  const [reservationVersion, setReservationVersion] = useState(0);
  const [reservations, setReservations] = useState<ReservationList | null>(null);
  const [unseenOrders, setUnseenOrders] = useState<string[]>([]);
  const knownReservations = useRef<Map<string, ReservationStatus> | null>(null);
  const [serviceVersion, setServiceVersion] = useState(0);
  const [serviceRequests, setServiceRequests] = useState<ServiceRequestView[]>([]);
  const knownRequests = useRef<Set<string> | null>(null);
  const [alerts, setAlerts] = useState<SpoolerAlert[]>([]);
  const [printJobs, setPrintJobs] = useState<SpoolerJob[]>([]);
  const printJobsRef = useRef<SpoolerJob[]>([]);
  const [late, setLate] = useState<LateTickets>(NO_LATE);
  const [heartbeat, setHeartbeat] = useState<CounterState["heartbeat"]>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [previewEnabled, setPreviewState] = useState(false);
  const [previewTickets, setPreviewTickets] = useState<PreviewTicket[]>([]);
  const [hasShell, setHasShell] = useState(false);
  const [pairedDeviceId, setPairedDeviceId] = useState<string | null>(null);
  const spoolerRef = useRef<PrintSpooler | null>(null);
  const enrollRef = useRef<{ token: string; key: { signature: string; id: string } | null } | null>(null);
  const [printSetup, setPrintSetupState] = useState<LocalPrintSetup>(() => {
    if (typeof window === "undefined") return defaultSetup();
    try {
      return readSetup(window.localStorage) ?? defaultSetup(suggestPaperWidth({ width: window.innerWidth, height: window.innerHeight }));
    } catch {
      return defaultSetup();
    }
  });
  const setupRef = useRef(printSetup);
  useEffect(() => {
    setupRef.current = printSetup;
  }, [printSetup]);
  const previewBridge = useMemo(
    () =>
      createPreviewBridge(
        (ticket) => setPreviewTickets((list) => [ticket, ...list].slice(0, 20)),
        () => "Printer",
      ),
    [],
  );
  const printSyncRef = useRef<(() => Promise<void>) | null>(null);
  const snapshotRef = useRef<Snapshot | null>(null);
  const noticeId = useRef(0);
  const [sounds, setSoundState] = useState<SoundSettings>(() => {
    try {
      return typeof window === "undefined" ? DEFAULT_SOUND_SETTINGS : readSoundSettings(window.localStorage);
    } catch {
      return DEFAULT_SOUND_SETTINGS;
    }
  });
  useEffect(() => {
    printJobsRef.current = printJobs;
  }, [printJobs]);
  const soundsRef = useRef(sounds);
  useEffect(() => {
    soundsRef.current = sounds;
  }, [sounds]);
  const knownOrders = useRef<Set<string> | null>(null);

  const notify = useCallback((tone: Notice["tone"], text: string) => {
    const id = ++noticeId.current;
    setNotices((list) => [...list.slice(-2), { id, tone, text }]);
    window.setTimeout(() => setNotices((list) => list.filter((n) => n.id !== id)), tone === "error" ? 7000 : 3500);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const cursor = snapshotRef.current?.cursor;
      const next = await client.get<Snapshot>(`sync/pull${cursor ? `?cursor=${cursor}` : ""}`);
      const merged = next.unchanged && snapshotRef.current ? { ...snapshotRef.current, ...next, unchanged: true } : next;
      snapshotRef.current = merged as Snapshot;
      setSnapshot(merged as Snapshot);
      setOnline(true);
    } catch (error) {
      if (error instanceof CounterApiError && error.code === "unauthorized") {
        client.setSessionToken(null);
        await writeSecret("session", null);
        setPhase("signin");
        return;
      }
      if (error instanceof CounterApiError && error.isNetwork) setOnline(false);
      throw error;
    }
  }, [client]);

  // Boot: tokens from storage decide the first screen.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [device, session] = await Promise.all([readSecret("device"), readSecret("session")]);
      if (cancelled) return;
      setHasShell(Boolean(nativeBridge()));
      try {
        setPreviewState(window.localStorage.getItem("servana.counter.preview-printer") === "1");
      } catch {
        // Storage off: the preview printer simply stays off.
      }
      client.setDeviceToken(device);
      client.setSessionToken(session);
      if (!device) return setPhase("pair");
      if (!session) return setPhase("signin");
      try {
        await refresh();
        if (!cancelled) setPhase("ready");
      } catch {
        // Offline at start with a session: show the app; the next sync retries.
        if (!cancelled) setPhase(snapshotRef.current ? "ready" : "signin");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, refresh]);

  // A device with nothing saved prints with its built-in printer if it has one; any other shell has none
  // until a manager adds a printer (KSR-03), and the first ticket says so instead of failing on a printer nobody chose.
  useEffect(() => {
    const bridge = nativeBridge();
    if (!bridge) return;
    try {
      if (readSetup(window.localStorage)) return;
    } catch {
      // Storage off: the default below stays for this session.
    }
    void bridge
      .capabilities()
      .then((caps) => {
        const paper = suggestPaperWidth({ width: window.innerWidth, height: window.innerHeight });
        setPrintSetupState(
          caps.builtin === "sunmi" || caps.builtin === "imin" ? { version: 1, printers: [builtinPrinter(paper, caps.builtin)] } : { version: 1, printers: [] },
        );
      })
      .catch(() => undefined);
  }, []);

  // Telemetry: which merchant, store and device this app runs on; the gates it shows; its connection.
  const merchantId = snapshot?.store.merchant.id;
  const storeId = snapshot?.store.id;
  const deviceId = snapshot?.device.id;
  // Native crash reports carry the same device id, cleared while the app is not paired. Signed out
  // after a restart, the id is not known yet: the tag stays as the shell last had it.
  const nativeDeviceId = phase === "pair" ? null : (deviceId ?? pairedDeviceId);
  useEffect(() => {
    if (phase === "boot" || (phase !== "pair" && !nativeDeviceId)) return;
    void tagNativeDevice(nativeBridge(), nativeDeviceId);
  }, [phase, nativeDeviceId]);
  useEffect(() => {
    if (merchantId) setTelemetryContext({ service: "counter", merchantId, storeId, deviceId });
    else setTelemetryContext({ service: "counter" });
  }, [merchantId, storeId, deviceId]);
  useEffect(() => {
    if (phase === "pair" || phase === "setup" || phase === "signin") track("counter.screen_viewed", { screen: phase });
  }, [phase]);
  const wasOnline = useRef(online);
  useEffect(() => {
    if (wasOnline.current === online) return;
    wasOnline.current = online;
    track("counter.connection_changed", { online });
  }, [online]);

  // One spooler per session and printer bridge.
  useEffect(() => {
    if (phase !== "ready" || !snapshot) return;
    const bridge = hasShell ? nativeBridge() : previewEnabled ? previewBridge : null;
    const spooler = new PrintSpooler({
      deviceId: snapshot.device.id,
      printerFor: (job) => routePrinter(setupRef.current, job),
      api: spoolerApi(client),
      bridge,
      journal: new LocalJournal(),
      timeZone: snapshot.store.timezone,
      cashMethodNames: snapshot.paymentMethods.filter((m) => m.type === "cash").map((m) => m.name),
      newId: client.newId,
      holdIncoming: (job) => holdsIncoming(soundsRef.current, job.createdAt),
    });
    spoolerRef.current = spooler;
    const unsubscribe = spooler.subscribe(setAlerts);
    const sync = coalesce(async () => {
      await spooler.sync();
      setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
    });
    printSyncRef.current = sync;
    const tick = () =>
      sync().catch(() => {
        // Offline: the journal keeps every step; the next tick continues.
      });
    void tick();
    return () => {
      unsubscribe();
      void spooler.stop();
      spoolerRef.current = null;
      printSyncRef.current = null;
    };
    // The spooler depends on the device, not on every snapshot refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, snapshot?.device.id, hasShell, previewEnabled, previewBridge, client]);

  // Polling: the fallback while the live socket is down, a safety net while it is up. Keyed on up or not,
  // so reconnect attempts (connecting, down, connecting) do not restart the timers before they fire.
  const up = live === "live";
  useEffect(() => {
    if (phase !== "ready") return;
    const prints = window.setInterval(() => void printSyncRef.current?.().catch(() => undefined), up ? PRINT_POLL_LIVE_MS : PRINT_POLL_DOWN_MS);
    // Each snapshot poll also re-reads the order and table screens: without the socket nothing else says a
    // guest ordered, so a new order shows up within SNAPSHOT_POLL_DOWN_MS.
    const snapshots = window.setInterval(() => {
      void refresh().catch(() => undefined);
      setStoreVersion((v) => v + 1);
      setReservationVersion((v) => v + 1);
      setServiceVersion((v) => v + 1);
    }, up ? SNAPSHOT_POLL_LIVE_MS : SNAPSHOT_POLL_DOWN_MS);
    return () => {
      window.clearInterval(prints);
      window.clearInterval(snapshots);
    };
  }, [phase, up, refresh]);

  // The live socket, while a cashier is signed in.
  useEffect(() => {
    if (phase !== "ready") return;
    const pending = new Set<LiveTopic>();
    let debounce: number | null = null;
    const flush = () => {
      debounce = null;
      const topics = new Set(pending);
      pending.clear();
      const all = topics.has("resync");
      if (all || topics.has("print")) void printSyncRef.current?.().catch(() => undefined);
      if (all || topics.has("orders") || topics.has("tables") || topics.has("config")) {
        void refresh().catch(() => undefined);
        setStoreVersion((v) => v + 1);
      }
      if (all || topics.has("reservations")) setReservationVersion((v) => v + 1);
      if (all || topics.has("service")) setServiceVersion((v) => v + 1);
    };
    const connection = new CounterLive({
      url: liveUrl(window.location),
      tokens: () => (client.deviceToken && client.sessionToken ? { deviceToken: client.deviceToken, sessionToken: client.sessionToken } : null),
      onEvent: (topic) => {
        pending.add(topic);
        debounce ??= window.setTimeout(flush, EVENT_DEBOUNCE_MS);
      },
      onState: setLive,
    });
    connection.start();
    const onOnline = () => {
      connection.reconnectNow();
      void refresh().catch(() => undefined);
      void printSyncRef.current?.().catch(() => undefined);
    };
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      if (debounce !== null) window.clearTimeout(debounce);
      connection.stop();
    };
  }, [phase, client, refresh]);

  // Audio unlocked by the first touch, so later chimes can play without one.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  // A chime when a guest's order arrives: each time the store's orders change, compare the open orders.
  useEffect(() => {
    if (phase !== "ready") {
      knownOrders.current = null;
      return;
    }
    let cancelled = false;
    client
      .get<{ id: string; source: string }[]>("orders?scope=open")
      .then((rows) => {
        if (cancelled) return;
        const { known, incoming, incomingIds } = newIncomingOrders(knownOrders.current, rows);
        knownOrders.current = known;
        // An order settled or cancelled elsewhere stops counting as new.
        setUnseenOrders((list) => {
          const next = [...list.filter((id) => known.has(id)), ...incomingIds.filter((id) => !list.includes(id))];
          return next.length === list.length && next.every((id, i) => id === list[i]) ? list : next;
        });
        const settings = soundsRef.current;
        if (incoming > 0) {
          notify("info", incoming === 1 ? "Pesanan baru masuk." : `${incoming} pesanan baru masuk.`);
          if (settings.orderEnabled) playSound(settings.orderSound, settings.volume);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [phase, storeVersion, client, notify]);

  // Reservations: read them whenever they change, and tell the till about new and guest-cancelled ones.
  useEffect(() => {
    if (phase !== "ready") {
      knownReservations.current = null;
      return;
    }
    let cancelled = false;
    client
      .get<ReservationList>("reservations")
      .then((list) => {
        if (cancelled) return;
        setReservations(list);
        const change = reservationChanges(knownReservations.current, [...list.today, ...list.upcoming]);
        knownReservations.current = change.known;
        const text = reservationNotice(change, list.date);
        if (!text) return;
        notify("info", text);
        const settings = soundsRef.current;
        if (change.added.length && settings.orderEnabled) playSound(settings.orderSound, settings.volume);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [phase, reservationVersion, client, notify]);

  // Guests calling from their tables: read the open requests whenever they change, and ring for new ones.
  useEffect(() => {
    if (phase !== "ready") {
      knownRequests.current = null;
      return;
    }
    let cancelled = false;
    client
      .get<ServiceRequestView[]>("service-requests")
      .then((rows) => {
        if (cancelled) return;
        setServiceRequests(rows);
        const { known, fresh } = newServiceRequests(knownRequests.current, rows);
        knownRequests.current = known;
        if (!fresh.length) return;
        const first = rows.find((r) => r.id === fresh[0]);
        if (first) notify("info", fresh.length === 1 ? `Meja ${first.table.code}: ${first.type === "call_waiter" ? "panggil pelayan" : "minta bill"}.` : `${fresh.length} panggilan meja baru.`);
        const settings = soundsRef.current;
        if (settings.serviceEnabled) playSound("service", settings.volume);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [phase, serviceVersion, client, notify]);

  // The internet: the browser says so at once; while it is down, keep trying and sound the alarm.
  useEffect(() => {
    const onOffline = () => setOnline(false);
    window.addEventListener("offline", onOffline);
    return () => window.removeEventListener("offline", onOffline);
  }, []);
  useEffect(() => {
    if (online || phase !== "ready") return;
    const alarm = () => {
      const settings = soundsRef.current;
      if (settings.offlineAlarm) playSound("offline", settings.volume);
    };
    alarm();
    const retry = window.setInterval(() => void refresh().catch(() => undefined), OFFLINE_RETRY_MS);
    const repeat = window.setInterval(alarm, OFFLINE_ALARM_MS);
    return () => {
      window.clearInterval(retry);
      window.clearInterval(repeat);
    };
  }, [online, phase, refresh]);


  // Device heartbeat (KSR-04): every 30 seconds the server learns this device is alive and what its printer
  // says, and answers with the late kitchen tickets. A missed beat is only a missed beat: the next one tries again.
  useEffect(() => {
    if (phase !== "ready" || !online) return;
    let cancelled = false;
    let timer: number | null = null;
    let appVersion = "web";
    let reports: PrinterReport[] = [];
    const beat = async () => {
      let printer: PrinterReport | null = null;
      reports = [];
      try {
        const bridge = hasShell ? nativeBridge() : null;
        if (bridge && appVersion === "web") appVersion = `shell-${(await bridge.capabilities()).shellVersion}`.slice(0, 40);
        for (const config of setupRef.current.printers) {
          const report = printerReport(config.name.slice(0, 60), (await spoolerRef.current?.printerStatus(config)) ?? null);
          if (report) reports.push(report);
        }
        // The screen shows one line: the first printer with a problem, else the first.
        printer = reports.find((r) => r.state !== "ok") ?? reports[0] ?? null;
      } catch {
        // The printer could not be asked: the beat goes without it.
      }
      let next = DEFAULT_HEARTBEAT_SECONDS;
      try {
        const answer = readHeartbeat(
          await client.send("POST", "devices/heartbeat", { sentAt: new Date().toISOString(), appVersion, ...(reports.length ? { printers: reports } : {}) }),
        );
        if (cancelled) return;
        if (answer) {
          next = answer.intervalSeconds;
          setLate((before) => (before.count === answer.lateTickets.count && before.jobIds.join() === answer.lateTickets.jobIds.join() ? before : answer.lateTickets));
          setHeartbeat({ at: Date.now(), ok: true, printer });
          // The queue shows which tickets are late; read it again when the set changes.
          if (answer.lateTickets.count > 0) void printSyncRef.current?.().catch(() => undefined);
        }
      } catch {
        if (!cancelled) setHeartbeat((before) => ({ at: before?.at ?? Date.now(), ok: false, printer }));
      }
      if (!cancelled) timer = window.setTimeout(() => void beat(), next * 1000);
    };
    void beat();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [phase, online, hasShell, client]);

  // A late kitchen ticket rings when it first appears and then once a minute while any is left (KSR-05).
  const hasLate = phase === "ready" && late.count > 0;
  useEffect(() => {
    if (!hasLate) return;
    const ring = () => {
      const settings = soundsRef.current;
      if (settings.lateEnabled) playSound("late", settings.volume);
    };
    ring();
    const repeat = window.setInterval(ring, LATE_ALARM_MS);
    return () => window.clearInterval(repeat);
  }, [hasLate]);

  const syncPrints = useCallback(async () => {
    await printSyncRef.current?.();
  }, []);

  const attempt = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await action();
      } catch (error) {
        if (error instanceof CounterApiError) {
          if (error.isNetwork) setOnline(false);
          notify("error", error.message);
        } else {
          // Not an answer from the Counter API: a bug in the app itself.
          reportError(error, { where: "counter.attempt" });
          notify("error", error instanceof Error ? error.message : String(error));
        }
        return undefined;
      }
    },
    [notify],
  );

  const value: CounterState = {
    unseenOrders: phase === "ready" ? unseenOrders : [],
    markOrdersSeen: () => setUnseenOrders((list) => (list.length ? [] : list)),
    phase,
    client,
    snapshot,
    menu: useMemo(() => (snapshot ? indexMenu(snapshot) : null), [snapshot]),
    online,
    live,
    storeVersion,
    alerts,
    printJobs,
    previewEnabled,
    previewTickets,
    hasShell,
    notices,
    notify,
    setOnline,
    sounds,
    setSounds(settings) {
      setSoundState(settings);
      try {
        writeSoundSettings(window.localStorage, settings);
      } catch {
        // No storage: the setting lasts until the app restarts.
      }
    },
    async reloadAll() {
      await Promise.all([refresh().catch(() => undefined), printSyncRef.current?.().catch(() => undefined)]);
      setStoreVersion((v) => v + 1);
      setReservationVersion((v) => v + 1);
      setServiceVersion((v) => v + 1);
    },
    // A signed-out till shows no guest's booking, even the ones it read before.
    reservations: phase === "ready" ? reservations : null,
    async markReservation(id, outcome) {
      const done = await attempt(() => client.send("POST", `reservations/${id}/mark`, { outcome }));
      setReservationVersion((v) => v + 1);
      return done !== undefined;
    },
    // A signed-out till shows no table's requests, even the ones it read before.
    serviceRequests: phase === "ready" ? serviceRequests : [],
    async resolveServiceRequest(request) {
      const done = await attempt(() => client.send("POST", `service-requests/${request.id}/done`, {}));
      if (done === undefined) return;
      setServiceRequests((list) => list.filter((r) => r.id !== request.id));
      setServiceVersion((v) => v + 1);
    },
    attempt,
    refresh,
    syncPrints,
    async startEnroll(email, password) {
      const started = await client.send<EnrollStart>("POST", "enroll/session", { email: email.trim(), password });
      enrollRef.current = { token: started.enrollToken, key: null };
      return started;
    },
    async finishEnroll({ storeId, name }) {
      const enrollment = enrollRef.current;
      if (!enrollment) throw new CounterApiError("unauthorized", "Sesi pemasangan berakhir. Masuk lagi untuk memasang perangkat.", 401, undefined);
      // The same store and name keep one key, so a retry after a lost answer is the same request: the
      // server gives the same device a new token instead of making a second one.
      const signature = `${storeId}|${name.trim()}`;
      if (enrollment.key?.signature !== signature) enrollment.key = { signature, id: client.newId() };
      const caps = await nativeBridge()?.capabilities().catch(() => null);
      const result = await new CounterClient({ deviceToken: null, sessionToken: enrollment.token }).send<EnrollResult>(
        "POST",
        "enroll/device",
        { storeId, name: name.trim(), ...(caps ? { appVersion: caps.shellVersion } : {}) },
        enrollment.key.id,
      );
      enrollRef.current = null;
      client.setDeviceToken(result.deviceToken);
      setPairedDeviceId(result.device.id);
      await writeSecret("device", result.deviceToken);
      // Another store's stations mean nothing here: start from the device's own defaults.
      try {
        clearSetup(window.localStorage);
      } catch {
        // Storage off.
      }
      setPrintSetupState(defaultSetup(suggestPaperWidth({ width: window.innerWidth, height: window.innerHeight })));
      if (!result.session) return setPhase("signin");
      client.setSessionToken(result.session.sessionToken);
      await writeSecret("session", result.session.sessionToken);
      snapshotRef.current = null;
      try {
        await refresh();
        setPhase("setup");
      } catch {
        setPhase("signin");
      }
    },
    async cancelEnroll() {
      const enrollment = enrollRef.current;
      enrollRef.current = null;
      if (enrollment) await new CounterClient({ deviceToken: null, sessionToken: enrollment.token }).send("DELETE", "enroll/session").catch(() => undefined);
    },
    finishSetup() {
      setPhase("ready");
    },
    bridge: hasShell ? nativeBridge() : previewEnabled ? previewBridge : null,
    printSetup,
    savePrintSetup(setup) {
      const next: LocalPrintSetup = { version: 1, printers: setup.printers.map(normalizePrinter) };
      setupRef.current = next;
      setPrintSetupState(next);
      let kept = false;
      try {
        kept = writeSetup(window.localStorage, next);
      } catch {
        kept = false;
      }
      // A job that waited for a printer starts now.
      void printSyncRef.current?.().catch(() => undefined);
      return kept;
    },
    async signIn(email, password) {
      const result = await client.send<{ sessionToken: string }>("POST", "auth/login", { email: email.trim(), password });
      client.setSessionToken(result.sessionToken);
      await writeSecret("session", result.sessionToken);
      snapshotRef.current = null;
      await refresh();
      setPhase("ready");
    },
    async signOut() {
      await client.send("POST", "auth/logout").catch(() => undefined);
      client.setSessionToken(null);
      await writeSecret("session", null);
      snapshotRef.current = null;
      setSnapshot(null);
      forgetStaff();
      setPhase("signin");
    },
    async resolvePrint(job, outcome) {
      const spooler = spoolerRef.current;
      if (spooler) await spooler.resolve(job, outcome);
      else await client.send("POST", `print-jobs/${job.id}/resolve`, { outcome });
      await (printSyncRef.current?.() ?? client.get<SpoolerJob[]>("print-jobs").then(setPrintJobs));
    },
    async retryPrint(job) {
      await spoolerRef.current?.retryNow(job);
      setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
    },
    async printNow(job) {
      await spoolerRef.current?.retryNow(job);
      setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
    },
    late: phase === "ready" ? late : NO_LATE,
    heartbeat: phase === "ready" ? heartbeat : null,
    async printLate() {
      const spooler = spoolerRef.current;
      if (!spooler) return 0;
      // The server's list decides what is late; the queue only supplies the jobs this device can print.
      const wanted = new Set(late.jobIds);
      const jobs = printJobsRef.current
        .filter((job) => (job.late || wanted.has(job.id)) && (job.status === "queued" || job.status === "failed"))
        .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
      for (const job of jobs) await spooler.retryNow(job);
      // Whatever the printer was busy with is picked up now, still as a person's request.
      await printSyncRef.current?.();
      setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
      return jobs.length;
    },
    setPreviewEnabled(on) {
      try {
        window.localStorage.setItem("servana.counter.preview-printer", on ? "1" : "0");
      } catch {
        // Not saved; it stays on for this session only.
      }
      setPreviewState(on);
    },
    clearPreview() {
      setPreviewTickets([]);
    },
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
