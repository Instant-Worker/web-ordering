/**
 * The payment channels a guest chooses between (PAY-10, R-PCH and R-PCG). Pure, so Studio, the guest
 * loader and the save path share one catalog and one rule. No gateway name and no fee appears here: the
 * fee is the store's alone and a guest never sees it (owner, 13 Nov 2026).
 */

export const PAY_CHANNELS = ["qris", "pay_at_counter", "virtual_account", "ewallet", "card"] as const;
export type PayChannel = (typeof PAY_CHANNELS)[number];

export const PAY_CHANNEL_INFO: Record<PayChannel, { name: string; hint: string }> = {
  qris: { name: "QRIS", hint: "Bayar dari aplikasi bank atau e-wallet" },
  pay_at_counter: { name: "Bayar di kasir", hint: "Bayar tunai atau kartu di kasir" },
  virtual_account: { name: "Transfer virtual account", hint: "Per bank" },
  ewallet: { name: "E-wallet", hint: "Belum diaktifkan" },
  card: { name: "Kartu", hint: "Belum diaktifkan" },
};

export const LAST_CHANNEL_MESSAGE = "Sisakan minimal satu cara bayar yang aktif.";

export interface PayChannelSetting {
  channel: PayChannel;
  enabled: boolean;
}

export function isPayChannel(value: unknown): value is PayChannel {
  return typeof value === "string" && (PAY_CHANNELS as readonly string[]).includes(value);
}

/** The first reason a Studio list cannot be saved, or null. `available` is what the store can really offer now. */
export function payChannelProblem(list: readonly PayChannelSetting[], available: ReadonlySet<PayChannel>): string | null {
  const seen = new Set<PayChannel>();
  for (const item of list) {
    if (!isPayChannel(item.channel) || seen.has(item.channel)) return "Cara bayar tidak dikenal.";
    seen.add(item.channel);
    if (item.enabled && !available.has(item.channel)) return `${PAY_CHANNEL_INFO[item.channel].name} belum tersedia.`;
  }
  if (seen.size !== PAY_CHANNELS.length) return "Daftar cara bayar tidak lengkap. Muat ulang halaman.";
  if (!list.some((item) => item.enabled)) return LAST_CHANNEL_MESSAGE;
  return null;
}

/**
 * A store's list as Studio shows it: the saved order first, channels it never saved after, in catalog
 * order. With nothing saved, every available channel is on.
 */
export function mergePayChannels(
  saved: readonly (PayChannelSetting & { sortOrder: number })[],
  available: ReadonlySet<PayChannel>,
): PayChannelSetting[] {
  if (!saved.length) return PAY_CHANNELS.map((channel) => ({ channel, enabled: available.has(channel) }));
  const byChannel = new Map(saved.map((row) => [row.channel, row]));
  const ordered = [...saved].sort((a, b) => a.sortOrder - b.sortOrder).map((row) => row.channel);
  const rest = PAY_CHANNELS.filter((channel) => !byChannel.has(channel));
  return [...ordered, ...rest].map((channel) => ({ channel, enabled: (byChannel.get(channel)?.enabled ?? false) && available.has(channel) }));
}

/** What a guest is offered: the channels that are on and available, in the store's order. */
export function guestPayChannels(list: readonly PayChannelSetting[], available: ReadonlySet<PayChannel>): PayChannel[] {
  return list.filter((item) => item.enabled && available.has(item.channel)).map((item) => item.channel);
}

/** The guest-facing channel a payment method belongs to, or null for methods not offered as a pay channel (cash, EDC cards). */
export function payChannelOfMethod(code: string): PayChannel | null {
  if (code === "qris") return "qris";
  if (code.startsWith("va_")) return "virtual_account";
  if (["gopay", "shopeepay", "dana", "ovo"].includes(code)) return "ewallet";
  return null;
}

/**
 * Applies a store's saved channel list to the methods it offers guests: a method whose channel is off
 * is dropped, and the rest follow the store's channel order (methods of one channel keep their order).
 * `settings` null means the store never saved a list, so nothing changes. Methods with no pay channel stay last.
 */
export function applyPayChannelSettings<T extends { code: string }>(offers: readonly T[], settings: readonly PayChannelSetting[] | null): T[] {
  if (!settings?.length) return [...offers];
  const rank = new Map(settings.map((item, index) => [item.channel, index]));
  const on = new Set(settings.filter((item) => item.enabled).map((item) => item.channel));
  const rankOf = (code: string) => {
    const channel = payChannelOfMethod(code);
    return channel === null ? settings.length : (rank.get(channel) ?? settings.length);
  };
  return offers
    .filter((offer) => {
      const channel = payChannelOfMethod(offer.code);
      return channel === null || on.has(channel);
    })
    .map((offer, index) => ({ offer, index }))
    .sort((a, b) => rankOf(a.offer.code) - rankOf(b.offer.code) || a.index - b.index)
    .map(({ offer }) => offer);
}
