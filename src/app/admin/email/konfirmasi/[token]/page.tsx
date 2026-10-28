import { emailOrderUrl, loadSenderNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { emailOptInLink } from "@/server/crm/email-optin";
import { getDb } from "@/server/db/client";
import { ConfirmEmailForm } from "./ConfirmEmailForm";

export const dynamic = "force-dynamic";
// No referrer: the token is in the path and must not leave in a header.
export const metadata = { title: "Konfirmasi email · Servana", robots: { index: false }, referrer: "no-referrer" as const };

/**
 * The page the confirmation email from Poin saya links to (#630, ADR-080). Opening it changes nothing:
 * the guest confirms with the button. Anyone holding the link may answer, so the page shows only the
 * merchant's name, never the address or the number.
 */
export default async function EmailConfirmPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = getDb();
  const link = await emailOptInLink(crmDb(db), token, new Date());
  const merchantName = link.merchantId ? (await loadSenderNames(db, link.merchantId)).fallback || "toko ini" : null;
  // The way out (#660): the merchant's ordering page, where Poin saya is, only from ORDER_BASE_URL: Studio may
  // be served on another host, where a relative /order/ path would be dead. A broken token names no merchant.
  const slug = link.merchantId ? (await db.selectFrom("merchants").select("slug").where("id", "=", link.merchantId).executeTakeFirst())?.slug : null;
  const orderHref = emailOrderUrl(slug);
  return (
    <main className="admin-auth">
      <section className="admin-card studio-auth-card" aria-labelledby="confirm-email-title">
        {link.state === "invalid" || !merchantName ? (
          <>
            <h1 id="confirm-email-title">Tautan tidak berlaku</h1>
            <p className="admin-muted">Tautan ini rusak atau datanya sudah dihapus. Buka Poin saya dan isi email lagi untuk mendapat tautan baru.</p>
          </>
        ) : (
          <>
            <p className="studio-eyebrow">Email di Poin saya</p>
            <h1 id="confirm-email-title">Konfirmasi email untuk {merchantName}</h1>
            <ConfirmEmailForm token={token} merchantName={merchantName} orderHref={orderHref} initial={{ state: link.state, wantsPromo: link.wantsPromo, blocked: link.blocked }} />
          </>
        )}
      </section>
    </main>
  );
}
