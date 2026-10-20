import Link from "next/link";
import { PROMO_SENTENCE_MAX, PROMO_SENTENCE_PARAM, promoHref } from "../_lib/promo-links";

/**
 * "Mau kirim apa?" and "Kirim promo" where the owner starts (#544 points 1 and 2): Hari ini and the CRM
 * Ringkasan. A plain form that opens the promo screen with the sentence, which the screen reads on load,
 * so a promo from one sentence is "Siapkan" then "Kirim". Only for staff who may send a promo.
 */
export function PromoAsk({ crmBase, id }: { crmBase: string; id: string }) {
  return (
    <form className="crm-card crm-promo-ask crm-ask-entry" action={promoHref(crmBase)} method="get" role="search" aria-label="Kirim promo">
      <label htmlFor={id}>Mau kirim apa?</label>
      <div>
        <input
          id={id}
          name={PROMO_SENTENCE_PARAM}
          maxLength={PROMO_SENTENCE_MAX}
          placeholder="Contoh: voucher 10 ribu buat yang sebulan nggak datang"
          required
        />
        <button type="submit" className="admin-button">
          Siapkan
        </button>
      </div>
      <p className="crm-ask-or">
        <span className="admin-muted">Atau pilih penerima dan hadiahnya sendiri:</span>
        <Link href={promoHref(crmBase)} className="admin-button admin-button-quiet admin-button-link">
          Kirim promo
        </Link>
      </p>
    </form>
  );
}
