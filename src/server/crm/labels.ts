/** What each point transaction kind is called, in points mode. Read through `ledgerLabels(mode)`. No imports: client code reads it too. */
const POINTS_LEDGER_LABELS: Record<string, string> = {
  earn: "Dapat dari pesanan",
  bonus: "Bonus",
  restore: "Dikembalikan",
  redeem: "Ditukar",
  expire: "Hangus",
  adjust: "Penyesuaian staf",
  reverse: "Ditarik (batal/refund)",
};

/** The words a CRM screen uses for the programme's unit (#405): stempel in stamp mode, poin otherwise. */
export function loyaltyWords(mode: string) {
  return mode === "stamps"
    ? { unit: "stempel", title: "Stempel", history: "Riwayat stempel", earn: "Dapat stempel dari pesanan", none: "Belum ada stempel." }
    : { unit: "poin", title: "Poin", history: "Riwayat poin", earn: POINTS_LEDGER_LABELS.earn, none: "Belum ada poin." };
}

/**
 * What each transaction kind is called on Studio screens and in exports, in the programme's words: a
 * stamp card earns stamps, not points (Hermes on #604). The other kinds name no unit.
 */
export function ledgerLabels(mode: string): Record<string, string> {
  return { ...POINTS_LEDGER_LABELS, earn: loyaltyWords(mode).earn };
}

/** "Stempel 4 dari 9": the stamps on the card now. A card that is full waits for its voucher. */
export function stampProgress(balance: number, perCard: number): string {
  return `Stempel ${Math.min(Math.max(balance, 0), perCard)} dari ${perCard}`;
}
