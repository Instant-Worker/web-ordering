import { emailOrderUrl, loadSenderNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { unsubscribeState } from "@/server/crm/unsubscribe";
import { getDb } from "@/server/db/client";
import { UnsubscribeForm } from "./UnsubscribeForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Email promo · Servana", robots: { index: false } };

/**
 * The unsubscribe page a promo email's footer links to (#535). Opening it changes nothing: the guest
 * confirms with the button, and can undo right after unless the address complained or bounced. Anyone holding the link may answer, so the page
 * shows only the merchant's name.
 */
export default async function EmailUnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = getDb();
  const state = await unsubscribeState(crmDb(db), token);
  const merchantName = state ? (await loadSenderNames(db, state.merchantId)).fallback || "toko ini" : null;
  // The way back (#916): the merchant's ordering page, where Poin saya is, only from ORDER_BASE_URL (as the confirm page, #660).
  const slug = state ? (await db.selectFrom("merchants").select("slug").where("id", "=", state.merchantId).executeTakeFirst())?.slug : null;
  return (
    <main className="admin-auth">
      <section className="admin-card studio-auth-card" aria-labelledby="unsubscribe-title">
        {!state || !merchantName ? (
          <>
            <h1 id="unsubscribe-title">Tautan tidak berlaku</h1>
            <p className="admin-muted">Tautan ini rusak atau datanya sudah dihapus. Buka lagi tautan berhenti langganan dari email terbaru.</p>
          </>
        ) : (
          <>
            <p className="studio-eyebrow">Email promo</p>
            <h1 id="unsubscribe-title">Berhenti terima email promo dari {merchantName}</h1>
            <UnsubscribeForm token={token} merchantName={merchantName} orderHref={emailOrderUrl(slug)} initial={{ subscribed: state.subscribed, canUndo: state.canUndo, blocked: state.blocked }} />
          </>
        )}
      </section>
    </main>
  );
}
