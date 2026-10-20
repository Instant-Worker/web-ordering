import { NO_AUDIENCE } from "@/lib/crm/promo-copy";

/**
 * Why "Kirim" on the promo screen is off, or null when it is on. The count on the screen is taken
 * when the page loads, for a send now. With a date picked the server counts at that date instead
 * (`createQuickPromo`), when a weekly cap may have passed, so a 0 here does not block a schedule
 * (review 5588323952); the server still refuses one that reaches nobody.
 */
export function promoSendBlock(state: {
  whatsAppReady: boolean;
  styleReady: boolean;
  audience: number;
  scheduled: boolean;
  freeDishMissing: boolean;
}): string | null {
  if (!state.whatsAppReady) return "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.";
  if (!state.styleReady) return "Gaya ini belum disetujui WhatsApp. Pilih gaya lain.";
  if (state.audience === 0 && !state.scheduled) return NO_AUDIENCE;
  if (state.freeDishMissing) return "Pilih item menu yang digratiskan.";
  return null;
}
