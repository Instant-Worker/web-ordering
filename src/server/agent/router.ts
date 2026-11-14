import type { PersonaId } from "./personas";

/*
 * Picks the persona for a question asked to "Otomatis" (ADR-120, the persona router). It reads the words of the question
 * against a short list and costs no model call, so a wrong guess costs one unit of the wrong pool, never a hidden extra
 * call. A question that matches nothing goes to Owner, the broadest persona. The first match the member may ask wins;
 * a persona the member may not ask is skipped, so the router never sends a question where the run would refuse it.
 */
const RULES: readonly { persona: PersonaId; words: RegExp }[] = [
  { persona: "pajak", words: /\b(pajak|pb1|ppn|tax)/i },
  { persona: "crm", words: /\b(pelanggan|anggota|member|loyalti|poin|langganan)/i },
  { persona: "onboarding", words: /\b(menu|foto|kategori|hidangan|siap|lengkapi|impor)/i },
  { persona: "operasional", words: /\b(pesanan|status|batal|dibatalkan|menunggu|diproses|antre|antrean|siap saji)/i },
  { persona: "kasir", words: /\b(tunai|qris|kartu|metode|bayar|pembayaran|dibayar|refund|pengembalian|dikembalikan|kembalikan)/i },
  { persona: "keuangan", words: /\b(penjualan|omzet|pendapatan|laporan|laba|untung|rugi|transaksi)/i },
];

export function routePersona(question: string, may: (persona: PersonaId) => boolean): PersonaId {
  for (const rule of RULES) if (rule.words.test(question) && may(rule.persona)) return rule.persona;
  // Nothing matched, or only personas the member may not ask: the broadest one they may, then the one everyone has.
  return may("owner") ? "owner" : "keuangan";
}
