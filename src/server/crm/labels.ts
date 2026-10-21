/** What each point transaction kind is called on Studio screens and in exports. No imports: client code reads it too. */
export const LEDGER_LABELS: Record<string, string> = {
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
    : { unit: "poin", title: "Poin", history: "Riwayat poin", earn: LEDGER_LABELS.earn, none: "Belum ada poin." };
}

/** "Stempel 4 dari 9": the stamps on the card now. A card that is full waits for its voucher. */
export function stampProgress(balance: number, perCard: number): string {
  return `Stempel ${Math.min(Math.max(balance, 0), perCard)} dari ${perCard}`;
}
