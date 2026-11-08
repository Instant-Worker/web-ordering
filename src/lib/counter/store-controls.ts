import type { StoreChannel, StoreConfigView } from "./types";

/* Buka tutup toko dan saklar cara pesan (KSR-07). Words and rules the Kelola screen shares with its tests. */

export const CHANNEL_NAME: Record<StoreChannel, string> = {
  dine_in: "Makan di sini",
  takeaway: "Bawa pulang",
  delivery: "Delivery",
};

/** How long "Tutup toko sementara" lasts; null is until someone opens it again. */
export const CLOSE_OPTIONS: { id: string; label: string; minutes: number | null }[] = [
  { id: "30", label: "30 menit", minutes: 30 },
  { id: "60", label: "1 jam", minutes: 60 },
  { id: "120", label: "2 jam", minutes: 120 },
  { id: "open", label: "Sampai saya buka lagi", minutes: null },
];

/** The body of `PATCH store-config` for closing the store for `minutes` (null: no end time). */
export function closeBody(minutes: number | null, now: number): { isPaused: true; pausedUntil?: string } {
  return minutes === null ? { isPaused: true } : { isPaused: true, pausedUntil: new Date(now + minutes * 60_000).toISOString() };
}

/** Whether switching `channel` off would leave the store with no way to take an order. */
export function isLastChannel(config: StoreConfigView, channel: StoreChannel): boolean {
  const on = config.channels.filter((c) => c.isEnabled);
  return on.length === 1 && on[0].channel === channel;
}

/** The channels Servana Kasir can switch, in a fixed order. */
export function switchable(config: StoreConfigView): StoreConfigView["channels"] {
  const order: StoreChannel[] = ["dine_in", "takeaway", "delivery"];
  return order.flatMap((name) => config.channels.filter((c) => c.channel === name));
}
