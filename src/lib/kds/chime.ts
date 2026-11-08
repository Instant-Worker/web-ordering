/*
 * The sound for a new order. Browsers refuse sound until the person has touched the page once, so `unlock`
 * runs from a tap and tells whether sound is now allowed. Each `play` frees its own nodes when it ends, and
 * `close` frees the audio context, so a screen left on for days does not pile up audio objects.
 */

interface Osc {
  type: string;
  frequency: { value: number };
  connect(node: unknown): void;
  start(at: number): void;
  stop(at: number): void;
  onended: (() => void) | null;
  disconnect(): void;
}
interface Gain {
  gain: { setValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void };
  connect(node: unknown): void;
  disconnect(): void;
}
export interface AudioContextLike {
  state: string;
  currentTime: number;
  destination: unknown;
  resume(): Promise<void>;
  close(): Promise<void>;
  createOscillator(): Osc;
  createGain(): Gain;
}

export function createChime(make: (() => AudioContextLike) | null) {
  let ctx: AudioContextLike | null = null;

  return {
    /** Call from a tap. True when sound is allowed now. */
    async unlock(): Promise<boolean> {
      if (!make) return false;
      try {
        ctx ??= make();
        if (ctx.state !== "running") await ctx.resume();
        return ctx.state === "running";
      } catch {
        return false;
      }
    },
    /** Two short notes. Does nothing until unlocked. */
    play() {
      const c = ctx;
      if (!c || c.state !== "running") return;
      [660, 880].forEach((hz, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        const t = c.currentTime + i * 0.18;
        osc.type = "sine";
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0.3, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
        osc.connect(gain);
        gain.connect(c.destination);
        osc.onended = () => {
          osc.disconnect();
          gain.disconnect();
        };
        osc.start(t);
        osc.stop(t + 0.17);
      });
    },
    close() {
      const c = ctx;
      ctx = null;
      void c?.close().catch(() => undefined);
    },
  };
}
