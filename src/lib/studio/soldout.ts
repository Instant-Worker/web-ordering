/**
 * Why the Habis list is empty (review of #264). The list is empty both when the store sells no active
 * item and when every way to order there is switched off; the second needs a different person (who
 * sets up the store's channels), so it gets its own sentence.
 */
export function soldOutEmptyText(storeName: string, enabledChannels: number): string {
  return enabledChannels === 0
    ? `Semua cara pesan di ${storeName} sedang nonaktif, jadi belum ada menu yang bisa ditandai habis.`
    : `Belum ada menu aktif di ${storeName}.`;
}
