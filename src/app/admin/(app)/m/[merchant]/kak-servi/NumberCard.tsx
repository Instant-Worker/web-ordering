import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { formatPhone } from "@/server/crm/contact";
import type { MerchantNumber } from "@/server/whatsapp/merchant-number";
import { BLOCKED_TITLE, FELL_BACK_LABEL, STATUS_TEXT } from "@/server/whatsapp/number-status";
import { QrPanel } from "./QrPanel";
import { cancelWaNumberAction, requestWaNumberAction, startWaSessionAction } from "./actions";

/**
 * Pengaturan > WhatsApp, the sender number: the shared Servana number by default, or the merchant's own with the
 * sentence and next step of its status (ADR-090 part e1). Shows the number and the status only, never the session.
 */
export function NumberCard({
  slug,
  number,
  sharedPhone,
  fellBack,
  canEdit,
}: {
  slug: string;
  number: MerchantNumber;
  sharedPhone: string | null;
  fellBack: boolean;
  canEdit: boolean;
}) {
  const text = STATUS_TEXT[number.status];
  const own = number.mode === "own";
  return (
    <section className="crm-card crm-section crm-rise" aria-labelledby="wa-number" data-number-status={number.status}>
      <h2 id="wa-number">Nomor pengirim</h2>
      {number.status === "blocked" && (
        <p className="summary-banner" role="alert">
          <strong>{BLOCKED_TITLE}.</strong> {text.sentence}
        </p>
      )}
      {fellBack && number.status !== "blocked" && (
        <p className="summary-banner" role="alert">
          <strong>{FELL_BACK_LABEL}.</strong> Struk, balasan, promo, dan ajakan ulasan datang dari nomor Servana sampai nomor toko Anda terhubung lagi.
        </p>
      )}
      <div className="order-wa-number">
        <span className="order-wa-number-phone">{own && number.phone ? formatPhone(number.phone) : sharedPhone ? `${formatPhone(sharedPhone)} (Servana)` : "Nomor Servana"}</span>
        <span className={`order-wa-status order-wa-status-${text.tone}`}>{text.label}</span>
      </div>
      {number.status !== "blocked" && <p>{text.sentence}</p>}
      <p className="admin-muted">
        <strong>Langkah berikutnya:</strong> {text.next}
      </p>
      {number.status === "not_requested" && <p className="admin-muted">Tamu memilih toko dari kode di teks awal, misalnya PESAN KOPI-BSD. Satu nomor hanya untuk satu merchant.</p>}
      {canEdit && (number.status === "not_requested" || number.status === "requested") && (
        <ActionForm action={requestWaNumberAction.bind(null, slug)} className="order-wa-number-form" aria-label="Minta nomor WhatsApp toko">
          <ActionField
            name="phone"
            label="Nomor WhatsApp toko"
            hint="Nomor di HP yang akan memindai kode, contoh 0812 3456 7890."
            type="tel"
            inputMode="tel"
            autoComplete="off"
            defaultValue={number.phone ? formatPhone(number.phone) : ""}
          />
          <SubmitButton>{number.status === "requested" ? "Simpan nomor" : "Minta nomor ini"}</SubmitButton>
        </ActionForm>
      )}
      {canEdit && (number.status === "requested" || number.status === "disconnected" || number.status === "session_created") && (
        <ActionForm action={startWaSessionAction.bind(null, slug)} className="order-wa-number-form" aria-label="Buat kode QR untuk nomor toko">
          <SubmitButton>{number.status === "disconnected" ? "Pindai kode QR lagi" : "Buat kode QR"}</SubmitButton>
        </ActionForm>
      )}
      {canEdit && number.status === "awaiting_scan" && <QrPanel slug={slug} status={number.status} />}
      {canEdit && own && number.status !== "not_requested" && number.status !== "active" && (
        <ActionForm action={cancelWaNumberAction.bind(null, slug)} className="order-wa-number-form" aria-label="Pakai nomor Servana lagi" confirm="Kembali memakai nomor Servana bersama?">
          <SubmitButton variant="quiet">Pakai nomor Servana lagi</SubmitButton>
        </ActionForm>
      )}
    </section>
  );
}
