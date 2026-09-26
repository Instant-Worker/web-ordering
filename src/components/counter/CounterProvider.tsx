"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { nativeBridge, type ServanaCounterNative } from "@/lib/printing/bridge";
import { createPreviewBridge, type PreviewTicket } from "@/lib/printing/preview";
import { PrintSpooler, type SpoolerAlert, type SpoolerJob } from "@/lib/printing/spooler";
import { CounterApiError, CounterClient } from "@/lib/counter/api";
import { indexMenu, type MenuIndex } from "@/lib/counter/cart";
import { spoolerApi } from "@/lib/counter/print-api";
import { LocalJournal, readSecret, writeSecret } from "@/lib/counter/storage";
import type { Snapshot } from "@/lib/counter/types";
import { forgetStaff, reportError, setTelemetryContext, track } from "@/lib/telemetry/browser";

/*
 * State shared by every Counter screen: the API client with the device and cashier tokens, the last
 * snapshot of the store, the print spooler and its alerts, and short notices.
 */

export type Phase = "boot" | "pair" | "signin" | "ready";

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
  alerts: SpoolerAlert[];
  printJobs: SpoolerJob[];
  previewEnabled: boolean;
  previewTickets: PreviewTicket[];
  hasShell: boolean;
  notices: Notice[];
  pair(code: string): Promise<void>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  refresh(): Promise<void>;
  syncPrints(): Promise<void>;
  resolvePrint(job: SpoolerJob, outcome: "printed" | "reprint" | "cancel" | "move", printerId?: string): Promise<void>;
  retryPrint(job: SpoolerJob): Promise<void>;
  setPreviewEnabled(on: boolean): void;
  clearPreview(): void;
  notify(tone: Notice["tone"], text: string): void;
  setOnline(online: boolean): void;
  /** Runs an action and turns any failure into a notice; returns undefined when it failed. */
  attempt<T>(action: () => Promise<T>): Promise<T | undefined>;
}

const Ctx = createContext<CounterState | null>(null);

export function useCounter(): CounterState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useCounter outside CounterProvider");
  return value;
}

const PRINT_SYNC_MS = 4_000;
const SNAPSHOT_SYNC_MS = 30_000;

export function CounterProvider({ children }: { children: ReactNode }) {
  // One client for the app's lifetime; its tokens change in place when the device pairs or a cashier signs in.
  const [client] = useState(() => new CounterClient({ deviceToken: null, sessionToken: null }));

  const [phase, setPhase] = useState<Phase>("boot");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [online, setOnline] = useState(true);
  const [alerts, setAlerts] = useState<SpoolerAlert[]>([]);
  const [printJobs, setPrintJobs] = useState<SpoolerJob[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [previewEnabled, setPreviewState] = useState(false);
  const [previewTickets, setPreviewTickets] = useState<PreviewTicket[]>([]);
  const [hasShell, setHasShell] = useState(false);
  const spoolerRef = useRef<PrintSpooler | null>(null);
  const snapshotRef = useRef<Snapshot | null>(null);
  const noticeId = useRef(0);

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

  // Telemetry: which merchant, store and device this app runs on; the gates it shows; its connection.
  const merchantId = snapshot?.store.merchant.id;
  const storeId = snapshot?.store.id;
  const deviceId = snapshot?.device.id;
  useEffect(() => {
    if (merchantId) setTelemetryContext({ service: "counter", merchantId, storeId, deviceId });
    else setTelemetryContext({ service: "counter" });
  }, [merchantId, storeId, deviceId]);
  useEffect(() => {
    if (phase === "pair" || phase === "signin") track("counter.screen_viewed", { screen: phase });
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
    let bridge: ServanaCounterNative | null = null;
    if (hasShell) bridge = nativeBridge();
    else if (previewEnabled) {
      bridge = createPreviewBridge(
        (ticket) => setPreviewTickets((list) => [ticket, ...list].slice(0, 20)),
        (request) => snapshotRef.current?.printers.find((p) => p.address === request.address && p.driver === request.driver)?.name ?? "Printer",
      );
    }
    const spooler = new PrintSpooler({
      deviceId: snapshot.device.id,
      api: spoolerApi(client),
      bridge,
      journal: new LocalJournal(),
      timeZone: snapshot.store.timezone,
      cashMethodNames: snapshot.paymentMethods.filter((m) => m.type === "cash").map((m) => m.name),
      newId: client.newId,
    });
    spoolerRef.current = spooler;
    const unsubscribe = spooler.subscribe(setAlerts);
    const tick = async () => {
      try {
        await spooler.sync();
        setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
      } catch {
        // Offline: the journal keeps every step; the next tick continues.
      }
    };
    void tick();
    const timer = window.setInterval(tick, PRINT_SYNC_MS);
    return () => {
      window.clearInterval(timer);
      unsubscribe();
      spooler.stop();
      spoolerRef.current = null;
    };
    // The spooler depends on the device, not on every snapshot refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, snapshot?.device.id, hasShell, previewEnabled, client]);

  useEffect(() => {
    if (phase !== "ready") return;
    const timer = window.setInterval(() => void refresh().catch(() => undefined), SNAPSHOT_SYNC_MS);
    const onOnline = () => void refresh().catch(() => undefined);
    window.addEventListener("online", onOnline);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [phase, refresh]);

  const syncPrints = useCallback(async () => {
    const spooler = spoolerRef.current;
    if (!spooler) return;
    await spooler.sync();
    setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
  }, [client]);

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
    phase,
    client,
    snapshot,
    menu: useMemo(() => (snapshot ? indexMenu(snapshot) : null), [snapshot]),
    online,
    alerts,
    printJobs,
    previewEnabled,
    previewTickets,
    hasShell,
    notices,
    notify,
    setOnline,
    attempt,
    refresh,
    syncPrints,
    async pair(code) {
      const result = await client.send<{ deviceToken: string }>("POST", "devices/pair", { pairingCode: code.trim().toUpperCase() });
      client.setDeviceToken(result.deviceToken);
      await writeSecret("device", result.deviceToken);
      setPhase("signin");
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
    async resolvePrint(job, outcome, printerId) {
      const spooler = spoolerRef.current;
      if (spooler) await spooler.resolve(job, outcome, printerId);
      else await client.send("POST", `print-jobs/${job.id}/resolve`, { outcome, printerId });
      setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
    },
    async retryPrint(job) {
      await spoolerRef.current?.retryNow(job);
      setPrintJobs(await client.get<SpoolerJob[]>("print-jobs"));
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
