/*
 * The words of "Pelanggan" on Counter's pay sheet (#403) in the programme's unit: poin, or stempel for
 * a stamp card (QA M2 on #607). The same pattern as the guest sheet's `loyaltyText` (#557, #604): the
 * points sentences, with the stamp ones laid over them in stamp mode.
 */

export type LoyaltyMode = "points" | "stamps";

const points = {
  unit: "poin",
  off: "Program poin sedang tidak aktif.",
  newNumber: "Belum ada poin di nomor ini. Poin pesanan ini masuk ke nomor ini.",
  member: (name: string) => `${name}. Poin pesanan ini masuk ke nomor ini.`,
  proveHint: "Untuk melihat poin dan memakai voucher, minta tamu membuktikan nomornya.",
  verifiedNoMember: (phone: string) => `Nomor ${phone} terverifikasi. Belum ada poin atau voucher; poin pesanan ini masuk ke nomor ini.`,
  offline: "Perlu internet untuk memakai poin dan voucher.",
  rewardsLabel: "Tukar poin",
  rewardCost: (cost: number) => `${cost.toLocaleString("id-ID")} poin`,
  rewardShort: "Poin kurang",
  /** The accessible name carries the visible text first (WCAG 2.5.3, QA M6 on #607). */
  rewardAria: (name: string, cost: number, affordable: boolean) =>
    affordable ? `Tukar ${cost.toLocaleString("id-ID")} poin untuk ${name}` : `Poin kurang untuk ${name}: perlu ${cost.toLocaleString("id-ID")} poin`,
  heldNumber: (phone: string) => `Nomor di pesanan: ${phone}.`,
  orderPhone: (phone: string) => `Nomor di pesanan: ${phone}. Minta tamu membuktikan nomornya untuk melihat poin dan memakai voucher.`,
  /**
   * The typed number in full, before "Cari" keeps it on the order (PM on #610, R-CTR-3-26): the cashier
   * typed it, so reading it back leaks nothing. The guest's name stays masked (#607's privacy guard).
   */
  readBack: (phone: string) => `Cocokkan dengan tamu: ${phone}`,
  /** An unproven number is on the order already (QA M1 on #610): one tap to replace it, never silently. */
  replaceAsk: (current: string) => `Ganti nomor di pesanan ini? Sekarang ${current}.`,
  /** The guest proved the order's number (QA M1 on #610): only a proof of the new number replaces it. */
  provenHeld: "Nomor di pesanan ini sudah dibuktikan tamu, jadi belum diganti. Untuk menggantinya, minta pemilik nomor baru membuktikan nomornya dengan kode WA atau QR member.",
};

export type MemberPanelText = typeof points;

const stamps: Partial<MemberPanelText> = {
  unit: "stempel",
  off: "Program stempel sedang tidak aktif.",
  newNumber: "Belum ada stempel di nomor ini. Stempel pesanan ini masuk ke nomor ini.",
  member: (name: string) => `${name}. Stempel pesanan ini masuk ke nomor ini.`,
  proveHint: "Untuk melihat stempel dan memakai voucher, minta tamu membuktikan nomornya.",
  verifiedNoMember: (phone: string) => `Nomor ${phone} terverifikasi. Belum ada stempel atau voucher; stempel pesanan ini masuk ke nomor ini.`,
  offline: "Perlu internet untuk memakai stempel dan voucher.",
  orderPhone: (phone: string) => `Nomor di pesanan: ${phone}. Minta tamu membuktikan nomornya untuk melihat stempel dan memakai voucher.`,
};

export function memberPanelText(mode: LoyaltyMode | undefined): MemberPanelText {
  return mode === "stamps" ? { ...points, ...stamps } : points;
}

/**
 * On a shift or day close (Hermes on #607): orders left open whose member voucher went back to the
 * guest. Empty when there were none.
 */
export function releasedHoldsNote(count: number | undefined): string {
  return count ? ` ${count} pesanan masih terbuka, vouchernya dikembalikan ke pelanggan.` : "";
}
