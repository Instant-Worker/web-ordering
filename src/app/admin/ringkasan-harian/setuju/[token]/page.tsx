import { ServanaLogo } from "@/components/brand/ServanaLogo";
import { getDb } from "@/server/db/client";
import { findConsent } from "@/server/owner-summary/settings";
import { ConsentButtons } from "./ConsentButtons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ringkasan harian WhatsApp · Servana", robots: { index: false } };

/**
 * The link in a daily summary's confirmation message (ADR-054). Anyone holding the link may answer,
 * so the page shows only the business and the recipient's name, never a figure.
 */
export default async function SummaryConsentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const request = await findConsent(getDb(), token);
  return (
    <main className="admin-auth">
      <section className="admin-card studio-auth-card" aria-labelledby="consent-title">
        <div className="studio-auth-mark">
          <ServanaLogo kind="lambang" height={48} />
        </div>
        {!request ? (
          <>
            <h1 id="consent-title">Link tidak berlaku</h1>
            <p className="admin-muted">Link ini sudah dipakai, sudah lewat 7 hari, atau nomornya sudah dihapus. Minta pengirim mengirim ulang konfirmasi dari Servana Studio.</p>
          </>
        ) : (
          <>
            <p className="studio-eyebrow">Ringkasan harian WhatsApp</p>
            <h1 id="consent-title">Terima ringkasan dari {request.merchantName}?</h1>
            <p className="admin-muted">
              Halo {request.recipientName}. Setiap malam {request.merchantName} akan mengirim satu pesan WhatsApp berisi penjualan hari itu ke nomor ini. Tautan di pesan
              membuka Servana Studio dan tetap meminta Anda masuk.
            </p>
            <ConsentButtons token={token} />
          </>
        )}
      </section>
    </main>
  );
}
