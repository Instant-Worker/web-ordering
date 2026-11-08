/*
 * Servana Kasir's sounds, made with the Web Audio API so there are no audio files to license or load:
 * Servana's own new-order chime (the default) and a choice of cheerful others, a bell for a late kitchen
 * ticket (KSR-05), and an alarm while the internet is down. What plays, and how
 * loud, is a setting of this device (kept in localStorage; it holds no customer data).
 */

export const ORDER_SOUNDS = {
  servana: "Servana",
  tring: "Tring kasir",
  "ding-dong": "Ding-dong",
  bebek: "Bebek",
  meong: "Meong",
  gelembung: "Gelembung",
  marimba: "Marimba",
} as const;

export type OrderSound = keyof typeof ORDER_SOUNDS;

export interface SoundSettings {
  /** Play a chime when a guest's order arrives (Servana Order, QR, kiosk). */
  orderEnabled: boolean;
  orderSound: OrderSound;
  /** Ring when a guest calls a waiter or asks for the bill from the table; its own sound, not an order chime. */
  serviceEnabled: boolean;
  /** Ring while a kitchen ticket is late (10 minutes unprinted, KSR-04), once a minute. */
  lateEnabled: boolean;
  /** Sound an alarm while the internet is down. */
  offlineAlarm: boolean;
  /** 0 to 1. */
  volume: number;
  /** Print a guest's order (its kitchen ticket) as soon as it arrives. */
  autoPrintIncoming: boolean;
  /**
   * When auto print was last switched on (epoch ms). Tickets that arrived while it was off stay in the
   * queue for the cashier instead of all printing at once when it comes back on.
   */
  autoPrintSince: number;
  /**
   * Show the "Dibuat" column on the order board. A store whose kitchen works from printed tickets
   * ("terkirim = tercetak") without marking cooking turns it off: orders go from Baru to Siap diambil.
   */
  boardCooking: boolean;
}

export const DEFAULT_SOUND_SETTINGS: SoundSettings = {
  orderEnabled: true,
  orderSound: "servana",
  serviceEnabled: true,
  lateEnabled: true,
  offlineAlarm: true,
  volume: 0.8,
  autoPrintIncoming: true,
  autoPrintSince: 0,
  boardCooking: true,
};

const KEY = "servana.counter.sounds";

export function isOrderSound(value: unknown): value is OrderSound {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ORDER_SOUNDS, value);
}

/** Reads the device's settings; anything missing or malformed falls back to the default. */
export function readSoundSettings(storage: Pick<Storage, "getItem"> | null): SoundSettings {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? "{}") as Partial<Record<keyof SoundSettings, unknown>>;
    return {
      orderEnabled: typeof raw.orderEnabled === "boolean" ? raw.orderEnabled : DEFAULT_SOUND_SETTINGS.orderEnabled,
      orderSound: isOrderSound(raw.orderSound) ? raw.orderSound : DEFAULT_SOUND_SETTINGS.orderSound,
      serviceEnabled: typeof raw.serviceEnabled === "boolean" ? raw.serviceEnabled : DEFAULT_SOUND_SETTINGS.serviceEnabled,
      lateEnabled: typeof raw.lateEnabled === "boolean" ? raw.lateEnabled : DEFAULT_SOUND_SETTINGS.lateEnabled,
      offlineAlarm: typeof raw.offlineAlarm === "boolean" ? raw.offlineAlarm : DEFAULT_SOUND_SETTINGS.offlineAlarm,
      volume: typeof raw.volume === "number" && raw.volume >= 0 && raw.volume <= 1 ? raw.volume : DEFAULT_SOUND_SETTINGS.volume,
      autoPrintIncoming: typeof raw.autoPrintIncoming === "boolean" ? raw.autoPrintIncoming : DEFAULT_SOUND_SETTINGS.autoPrintIncoming,
      autoPrintSince: typeof raw.autoPrintSince === "number" && raw.autoPrintSince >= 0 ? raw.autoPrintSince : DEFAULT_SOUND_SETTINGS.autoPrintSince,
      boardCooking: typeof raw.boardCooking === "boolean" ? raw.boardCooking : DEFAULT_SOUND_SETTINGS.boardCooking,
    };
  } catch {
    return DEFAULT_SOUND_SETTINGS;
  }
}

export function writeSoundSettings(storage: Pick<Storage, "setItem"> | null, settings: SoundSettings): void {
  try {
    storage?.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Private mode or full storage: the setting lasts until the app restarts.
  }
}

/** One note: a waveform from `from` Hz (gliding to `to`), starting `at` seconds in, for `dur` seconds. */
interface Note {
  at: number;
  dur: number;
  from: number;
  to?: number;
  wave?: OscillatorType;
  gain?: number;
  /** A low-pass filter cutoff in Hz, for softer or nasal tones. */
  filter?: number;
  /** Vibrato depth in Hz. */
  vibrato?: number;
}

/** Sounds that are not a choice of order chime: a table calling, a late kitchen ticket, and the internet alarm. */
export type SystemSound = "service" | "late" | "offline";

const SCORES: Record<OrderSound | SystemSound, Note[]> = {
  // Servana's own chime: two quick rising notes, then a held bell that opens a little (G, C, then E with its
  // octave), like a plate set down at the pass. Higher and warmer than the marimba, so it is known at once.
  servana: [
    { at: 0, dur: 0.18, from: 783.99, wave: "triangle", gain: 0.7 },
    { at: 0.1, dur: 0.22, from: 1046.5, wave: "triangle", gain: 0.75 },
    { at: 0.22, dur: 0.9, from: 1318.5, wave: "sine", gain: 0.85 },
    { at: 0.22, dur: 0.6, from: 2637, wave: "sine", gain: 0.12 },
    { at: 0.22, dur: 0.9, from: 1568, wave: "sine", gain: 0.3 },
  ],
  // Two bright bells, like a cash register.
  tring: [
    { at: 0, dur: 0.5, from: 1318.5, wave: "sine", gain: 0.9 },
    { at: 0.12, dur: 0.7, from: 1760, wave: "sine", gain: 0.8 },
    { at: 0.12, dur: 0.4, from: 3520, wave: "sine", gain: 0.15 },
  ],
  "ding-dong": [
    { at: 0, dur: 0.6, from: 659.3, wave: "triangle" },
    { at: 0.45, dur: 0.9, from: 523.3, wave: "triangle" },
  ],
  // Two quacks: a buzzy tone that drops in pitch, through a nasal filter.
  bebek: [
    { at: 0, dur: 0.16, from: 620, to: 380, wave: "sawtooth", gain: 0.5, filter: 1400 },
    { at: 0.24, dur: 0.2, from: 600, to: 340, wave: "sawtooth", gain: 0.5, filter: 1400 },
  ],
  // A meow: rises, then falls, with a little wobble.
  meong: [
    { at: 0, dur: 0.28, from: 520, to: 980, wave: "triangle", vibrato: 12 },
    { at: 0.28, dur: 0.4, from: 980, to: 560, wave: "triangle", vibrato: 16 },
  ],
  // Rising pops.
  gelembung: [
    { at: 0, dur: 0.09, from: 500, to: 900, wave: "sine" },
    { at: 0.1, dur: 0.09, from: 650, to: 1150, wave: "sine" },
    { at: 0.2, dur: 0.09, from: 800, to: 1400, wave: "sine" },
    { at: 0.3, dur: 0.12, from: 1000, to: 1800, wave: "sine" },
  ],
  // C, E, G, C.
  marimba: [
    { at: 0, dur: 0.3, from: 523.3, wave: "sine" },
    { at: 0.11, dur: 0.3, from: 659.3, wave: "sine" },
    { at: 0.22, dur: 0.3, from: 784, wave: "sine" },
    { at: 0.33, dur: 0.6, from: 1046.5, wave: "sine" },
  ],
  // A hand bell rung three times, high and short: someone at a table wants staff, not a new order.
  service: [0, 0.22, 0.44].flatMap((at, i) => [
    { at, dur: 0.32, from: i === 2 ? 2349.3 : 2093, wave: "sine" as OscillatorType, gain: 0.8 },
    { at, dur: 0.18, from: i === 2 ? 4698.6 : 4186, wave: "sine" as OscillatorType, gain: 0.18 },
  ]),
  // A ticket is late: three short pulses and a long one, low and urgent without being the internet alarm
  // (that one falls; this one climbs and stops on a held note).
  late: [
    ...[0, 0.2, 0.4].map((at) => ({ at, dur: 0.14, from: 698.5, wave: "triangle" as OscillatorType, gain: 0.8, filter: 2000 })),
    { at: 0.64, dur: 0.7, from: 932.3, wave: "triangle" as OscillatorType, gain: 0.85, filter: 2000 },
  ],
  // Falling two-tone, three times: clearly not an order.
  offline: [0, 0.5, 1].flatMap((at) => [
    { at, dur: 0.22, from: 880, wave: "square" as OscillatorType, gain: 0.35, filter: 2400 },
    { at: at + 0.24, dur: 0.22, from: 587.3, wave: "square" as OscillatorType, gain: 0.35, filter: 2400 },
  ]),
};

let context: AudioContext | null = null;

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  context ??= new Ctor();
  return context;
}

/**
 * Browsers start audio suspended until the person touches the page. Counter calls this on the first
 * touch so a chime can play later without one.
 */
export function unlockAudio(): void {
  const ctx = audio();
  if (ctx && ctx.state === "suspended") void ctx.resume().catch(() => undefined);
}

export function playSound(name: OrderSound | SystemSound, volume: number): void {
  const ctx = audio();
  if (!ctx || volume <= 0) return;
  if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
  const start = ctx.currentTime + 0.02;
  const master = ctx.createGain();
  master.gain.value = Math.min(Math.max(volume, 0), 1) * 0.6;
  master.connect(ctx.destination);
  for (const note of SCORES[name]) {
    const t0 = start + note.at;
    const osc = ctx.createOscillator();
    osc.type = note.wave ?? "sine";
    osc.frequency.setValueAtTime(note.from, t0);
    if (note.to) osc.frequency.exponentialRampToValueAtTime(note.to, t0 + note.dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(note.gain ?? 0.7, t0 + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + note.dur);
    let out: AudioNode = osc;
    if (note.filter) {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = note.filter;
      osc.connect(lp);
      out = lp;
    }
    if (note.vibrato) {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = 7;
      depth.gain.value = note.vibrato;
      lfo.connect(depth).connect(osc.frequency);
      lfo.start(t0);
      lfo.stop(t0 + note.dur);
    }
    out.connect(env).connect(master);
    osc.start(t0);
    osc.stop(t0 + note.dur + 0.05);
  }
}

/** Guest orders arrive by themselves; the cashier's own sales from this till should not chime. */
export function isIncomingOrder(source: string): boolean {
  return source !== "console";
}

/**
 * Which of the open orders are new since the last look. The first look only learns what is already
 * there, so opening the app does not chime for every open order.
 */
export function newIncomingOrders(
  known: ReadonlySet<string> | null,
  rows: readonly { id: string; source: string }[],
): { known: Set<string>; incoming: number; incomingIds: string[] } {
  const next = new Set(rows.map((r) => r.id));
  if (!known) return { known: next, incoming: 0, incomingIds: [] };
  const incomingIds = rows.filter((r) => !known.has(r.id) && isIncomingOrder(r.source)).map((r) => r.id);
  return { known: next, incoming: incomingIds.length, incomingIds };
}

/** Whether a ticket the server queued by itself waits for the cashier under these settings. */
export function holdsIncoming(settings: Pick<SoundSettings, "autoPrintIncoming" | "autoPrintSince">, createdAt: string | undefined): boolean {
  if (!settings.autoPrintIncoming) return true;
  if (!settings.autoPrintSince || !createdAt) return false;
  return new Date(createdAt).getTime() < settings.autoPrintSince;
}

/**
 * Which table requests are new since the last look, counting a guest asking again as new. The first
 * look only learns what is open, so opening the app does not ring for every waiting table.
 */
export function newServiceRequests(
  known: ReadonlySet<string> | null,
  rows: readonly { id: string; requestCount: number }[],
): { known: Set<string>; fresh: string[] } {
  const keys = rows.map((r) => `${r.id}:${r.requestCount}`);
  const next = new Set(keys);
  if (!known) return { known: next, fresh: [] };
  return { known: next, fresh: rows.filter((_, i) => !known.has(keys[i])).map((r) => r.id) };
}
