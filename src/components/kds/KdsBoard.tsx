"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Maximize2, Minimize2, RefreshCw, Volume2, VolumeX } from "lucide-react";
import { columnOf, timerLevel, type KdsColumn, type KdsThresholds } from "@/lib/kds/rules";
import { createChime, type AudioContextLike } from "@/lib/kds/chime";
import { createPoller } from "@/lib/kds/poller";
import { createWakeLock, type WakeLockState } from "@/lib/kds/wake-lock";
import "./kds.css";

export interface BoardTicket {
  orderId: string;
  orderNo: string;
  queueNumber: string | null;
  channel: string;
  tableCode: string | null;
  orderNote: string | null;
  arrivedAt: string;
  column: KdsColumn;
  items: { id: string; name: string; qty: number; note: string | null; options: string[]; status: string | null }[];
}
export interface BoardState {
  tickets: BoardTicket[];
  thresholds: KdsThresholds;
  serverNow: string;
}
export type AdvanceResult = { ok: true; board: BoardState } | { ok: false; error: string; board?: BoardState };

interface Props {
  initial: BoardState;
  storeName: string;
  /** Reads the board; throws when the server cannot be reached. */
  load: () => Promise<BoardState>;
  /** Moves one ticket a step. */
  advance: (orderId: string) => Promise<AdvanceResult>;
  /** The store brand's `--brand-*` variables; the board derives its dark surfaces from them. */
  brandVars?: Record<string, string>;
  /** Studio shows the board inside its page; a paired screen fills the display. */
  variant: "studio" | "screen";
}

const POLL_MS = 10_000;
const MAX_BACKOFF_MS = 60_000;
const ARM_MS = 5_000;
const NEW_MS = 30_000;
const OFFLINE_AFTER_FAILURES = 2;
const RELOAD_AFTER_FAILURES = 10;
const RELOAD_GAP_MS = 5 * 60 * 1000;
const MUTE_KEY = "kds_muted";

const COLUMNS: { id: KdsColumn; title: string; empty: string; action: string; confirm: string }[] = [
  { id: "baru", title: "Baru", empty: "Belum ada pesanan baru.", action: "Mulai masak", confirm: "Ya, mulai masak" },
  { id: "dimasak", title: "Dimasak", empty: "Tidak ada yang sedang dimasak.", action: "Siap diantar", confirm: "Ya, sudah siap" },
  { id: "siap", title: "Siap diantar", empty: "Tidak ada yang menunggu diantar.", action: "Sudah diantar", confirm: "Ya, sudah diantar" },
];
const CHANNELS: Record<string, string> = { dine_in: "Makan di tempat", takeaway: "Bawa pulang", delivery: "Antar" };

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} detik lalu`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} menit lalu` : `${Math.floor(m / 60)} jam lalu`;
}
// The mute choice lives in the browser (a convenience, not state that must survive); the store keeps it readable when storage is blocked.
let mutedNow: boolean | null = null;
const muteListeners = new Set<() => void>();
function readMuted(): boolean {
  if (mutedNow === null) {
    try {
      mutedNow = window.localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      mutedNow = false;
    }
  }
  return mutedNow;
}
function writeMuted(value: boolean) {
  mutedNow = value;
  try {
    window.localStorage.setItem(MUTE_KEY, value ? "1" : "0");
  } catch {
    /* the choice just is not remembered */
  }
  muteListeners.forEach((fn) => fn());
}
function subscribeMuted(fn: () => void) {
  muteListeners.add(fn);
  return () => void muteListeners.delete(fn);
}
const noSubscribe = () => () => undefined;
function reloadOnce() {
  try {
    const last = Number(window.sessionStorage.getItem("kds_reload_at") ?? 0);
    if (Date.now() - last < RELOAD_GAP_MS) return;
    window.sessionStorage.setItem("kds_reload_at", String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
}

export function KdsBoard({ initial, storeName, load, advance, variant, brandVars }: Props) {
  const [board, setBoard] = useState(initial);
  const [lastOkAt, setLastOkAt] = useState(() => Date.now());
  const [failures, setFailures] = useState(0);
  const [browserOnline, setBrowserOnline] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [wake, setWake] = useState<WakeLockState>("inactive");
  const muted = useSyncExternalStore(subscribeMuted, readMuted, () => false);
  const canFullscreen = useSyncExternalStore(noSubscribe, () => Boolean(document.fullscreenEnabled), () => false);
  const [soundOn, setSoundOn] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [fresh, setFresh] = useState<Record<string, number>>({});

  const root = useRef<HTMLDivElement>(null);
  // The server's clock against this tablet's at the last read, so a wrong tablet clock still shows true ages.
  const [sync, setSync] = useState(() => ({ server: Date.parse(initial.serverNow), client: Date.now() }));
  const seen = useRef(new Set(initial.tickets.map((t) => t.orderId)));
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chime = useRef<ReturnType<typeof createChime> | null>(null);
  const mutedRef = useRef(false);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const apply = useCallback((next: BoardState) => {
    setSync({ server: Date.parse(next.serverNow), client: Date.now() });
    const arrived = next.tickets.filter((t) => !seen.current.has(t.orderId));
    seen.current = new Set(next.tickets.map((t) => t.orderId));
    if (arrived.length) {
      const stamp = Date.now();
      setFresh((old) => ({ ...old, ...Object.fromEntries(arrived.map((t) => [t.orderId, stamp])) }));
      setAnnounce(`Pesanan baru: ${arrived.map((t) => t.queueNumber ?? t.orderNo).join(", ")}`);
      if (!mutedRef.current) chime.current?.play();
    }
    setBoard(next);
    setLastOkAt(Date.now());
    setFailures(0);
  }, []);

  // One refresh loop for the whole board; the cleanup leaves no timer behind.
  useEffect(() => {
    const poller = createPoller({
      run: async () => apply(await loadRef.current()),
      intervalMs: POLL_MS,
      maxBackoffMs: MAX_BACKOFF_MS,
      onResult: (ok, count) => {
        if (!ok) {
          setFailures(count);
          if (count >= RELOAD_AFTER_FAILURES && navigator.onLine) reloadOnce();
        }
      },
    });
    poller.start();
    const onOnline = () => {
      setBrowserOnline(true);
      poller.pollNow();
    };
    const onOffline = () => setBrowserOnline(false);
    const onVisible = () => {
      if (document.visibilityState === "visible") poller.pollNow();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      poller.stop();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [apply]);

  // One clock for every timer on the board.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const lock = createWakeLock(navigator as never, document, setWake);
    lock.start();
    return () => lock.stop();
  }, []);

  useEffect(() => {
    const Ctor = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as
      | (new () => AudioContextLike)
      | undefined;
    chime.current = createChime(Ctor ? () => new Ctor() : null);
    const onFullscreen = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      chime.current?.close();
      chime.current = null;
      if (armTimer.current) clearTimeout(armTimer.current);
    };
  }, []);

  // Forget the highlight of tickets once it has run its course.
  useEffect(() => {
    if (!Object.keys(fresh).length) return;
    const id = setTimeout(() => setFresh((old) => Object.fromEntries(Object.entries(old).filter(([, at]) => Date.now() - at < NEW_MS))), NEW_MS);
    return () => clearTimeout(id);
  }, [fresh]);

  const connection = !browserOnline || failures >= OFFLINE_AFTER_FAILURES ? "offline" : failures > 0 ? "retrying" : "online";
  const locked = connection === "offline";
  const serverNow = new Date(now - sync.client + sync.server);

  const groups = useMemo(() => {
    const out: Record<KdsColumn, BoardTicket[]> = { baru: [], dimasak: [], siap: [] };
    for (const ticket of board.tickets) out[columnOf(ticket.items.map((i) => i.status))].push(ticket);
    return out;
  }, [board.tickets]);
  const levels = board.tickets.map((t) => timerLevel(new Date(t.arrivedAt), serverNow, board.thresholds).level);
  const warnCount = levels.filter((l) => l === "warn").length;
  const lateCount = levels.filter((l) => l === "late").length;

  function arm(orderId: string) {
    if (armTimer.current) clearTimeout(armTimer.current);
    setArmed(orderId);
    armTimer.current = setTimeout(() => setArmed(null), ARM_MS);
  }

  async function tap(orderId: string) {
    if (locked || busy) return;
    if (armed !== orderId) {
      setMessage(null);
      arm(orderId);
      return;
    }
    if (armTimer.current) clearTimeout(armTimer.current);
    setArmed(null);
    setBusy(orderId);
    try {
      const result = await advance(orderId);
      if (result.board) apply(result.board);
      setMessage(result.ok ? null : result.error);
    } catch {
      setMessage("Tidak tersambung ke server. Tiket belum berubah. Coba lagi sesudah koneksi pulih.");
    } finally {
      setBusy(null);
    }
  }

  async function turnOnSound() {
    setSoundOn(await (chime.current?.unlock() ?? Promise.resolve(false)));
  }
  function toggleMute() {
    writeMuted(!muted);
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.current?.requestFullscreen();
    } catch {
      /* the browser refused; the button stays */
    }
  }

  const connectionText = { online: "Tersambung", retrying: "Mencoba menyambung lagi", offline: "Putus" }[connection];

  return (
    <div ref={root} className="kds" data-variant={variant} data-fullscreen={fullscreen || undefined} style={brandVars as CSSProperties}>
      <header className="kds-bar">
        <div className="kds-title">
          <h1>Dapur</h1>
          <span>{storeName}</span>
        </div>
        <div className="kds-counts" aria-label="Ringkasan pesanan">
          <span>{board.tickets.length} pesanan</span>
          {warnCount > 0 && <span data-level="warn">{warnCount} HAMPIR</span>}
          {lateCount > 0 && <span data-level="late">{lateCount} TERLAMBAT</span>}
        </div>
        <div className="kds-conn" data-state={connection}>
          <span role="status" className="kds-conn-state">
            <span className="kds-dot" aria-hidden="true" />
            {connectionText}
          </span>
          <span className="kds-conn-age">Data terakhir: {agoText(now - lastOkAt)}</span>
        </div>
        <div className="kds-tools">
          {!soundOn ? (
            <button type="button" className="kds-tool" onClick={turnOnSound}>
              <Volume2 aria-hidden="true" size={20} /> Nyalakan suara
            </button>
          ) : (
            <button type="button" className="kds-tool" aria-pressed={muted} onClick={toggleMute}>
              {muted ? <VolumeX aria-hidden="true" size={20} /> : <Volume2 aria-hidden="true" size={20} />}
              {muted ? "Suara mati" : "Suara menyala"}
            </button>
          )}
          {canFullscreen && (
            <button type="button" className="kds-tool" onClick={toggleFullscreen}>
              {fullscreen ? <Minimize2 aria-hidden="true" size={20} /> : <Maximize2 aria-hidden="true" size={20} />}
              {fullscreen ? "Keluar layar penuh" : "Layar penuh"}
            </button>
          )}
          <button type="button" className="kds-tool" onClick={() => window.location.reload()}>
            <RefreshCw aria-hidden="true" size={20} /> Muat ulang
          </button>
        </div>
      </header>

      {connection !== "online" && (
        <p className="kds-banner" data-tone="danger">
          {browserOnline ? "Koneksi ke server terputus." : "Tablet tidak tersambung ke internet."} Tombol dikunci sampai tersambung lagi. Timer tetap berjalan; pesanan baru
          muncul sendiri begitu koneksi pulih.
        </p>
      )}
      {wake !== "active" && (
        <p className="kds-banner">
          {wake === "unsupported" ? "Peramban ini tidak bisa menahan layar tetap menyala." : "Layar belum ditahan menyala."} Di pengaturan tablet, atur layar agar tidak
          tidur saat dicolok pengisi daya.
        </p>
      )}
      {!soundOn && (
        <p className="kds-banner">Ketuk «Nyalakan suara» sekali agar bunyi pesanan baru terdengar. Peramban tidak mengizinkan suara sebelum ada ketukan.</p>
      )}
      {message && (
        <p className="kds-banner" data-tone="danger" role="alert">
          {message}
        </p>
      )}

      <div className="kds-sr" role="status" aria-live="polite">
        {announce}
      </div>

      <div className="kds-columns">
        {COLUMNS.map((col) => (
          <section key={col.id} className="kds-col" aria-labelledby={`kds-${col.id}`}>
            <h2 id={`kds-${col.id}`}>
              {col.title} <span>{groups[col.id].length}</span>
            </h2>
            {groups[col.id].length === 0 ? (
              <p className="kds-empty">{board.tickets.length === 0 ? "Belum ada pesanan di dapur. Pesanan baru muncul di sini sendiri." : col.empty}</p>
            ) : (
              <ul>
                {groups[col.id].map((ticket) => {
                  const timer = timerLevel(new Date(ticket.arrivedAt), serverNow, board.thresholds);
                  const label = ticket.queueNumber ?? ticket.orderNo;
                  const isArmed = armed === ticket.orderId;
                  return (
                    <li key={ticket.orderId} className="kds-ticket" data-level={timer.level} data-new={fresh[ticket.orderId] ? "true" : undefined}>
                      <div className="kds-ticket-head">
                        <strong>{label}</strong>
                        <span className="kds-timer">
                          {clock(timer.seconds)}
                          {timer.level === "warn" && <b> HAMPIR</b>}
                          {timer.level === "late" && <b> TERLAMBAT</b>}
                        </span>
                      </div>
                      <p className="kds-ticket-meta">
                        {CHANNELS[ticket.channel] ?? ticket.channel}
                        {ticket.tableCode ? ` · Meja ${ticket.tableCode}` : ""}
                        {fresh[ticket.orderId] ? " · Baru" : ""}
                      </p>
                      <ul className="kds-items">
                        {ticket.items.map((item) => (
                          <li key={item.id}>
                            <span className="kds-qty">{item.qty}×</span> {item.name}
                            {item.options.length > 0 && <small>{item.options.join(", ")}</small>}
                            {item.note && <small className="kds-note">Catatan: {item.note}</small>}
                          </li>
                        ))}
                      </ul>
                      {ticket.orderNote && <p className="kds-note">Catatan pesanan: {ticket.orderNote}</p>}
                      <button
                        type="button"
                        className="kds-action"
                        data-armed={isArmed || undefined}
                        disabled={locked || busy !== null}
                        aria-label={`${isArmed ? col.confirm : col.action}, pesanan ${label}`}
                        onClick={() => tap(ticket.orderId)}
                      >
                        {busy === ticket.orderId ? "Memproses..." : isArmed ? col.confirm : col.action}
                      </button>
                      {isArmed && <small className="kds-hint">Langkah ini tidak bisa dibatalkan. Ketuk sekali lagi untuk memastikan.</small>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
