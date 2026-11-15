import { PasswordInput } from "@/components/ui/PasswordInput";
import { KeyRound } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { APPROVAL_PERMISSION, getPinStatus, PIN_LENGTH } from "@/server/staff/pin";
import { setPinAction } from "./actions";

export const metadata = { title: "PIN persetujuan · Servana Studio" };

const WHAT: Record<keyof typeof APPROVAL_PERMISSION, string> = {
  void: "membatalkan item yang sudah dikirim ke dapur",
  cancel: "membatalkan pesanan yang sudah dikirim ke dapur",
  discount: "memberi diskon manual",
};

/** "a", "a dan b", "a, b, dan c". */
function listJoin(parts: string[]): string {
  if (parts.length < 3) return parts.join(" dan ");
  return `${parts.slice(0, -1).join(", ")}, dan ${parts.at(-1)}`;
}

function time(date: Date): string {
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }).format(date);
}

export default async function PinPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const actions = (Object.keys(APPROVAL_PERMISSION) as (keyof typeof APPROVAL_PERMISSION)[]).filter((action) =>
    hasPermission(access, APPROVAL_PERMISSION[action]),
  );
  if (!access.membershipId || actions.length === 0) {
    return (
      <p className="admin-error">
        Peran Anda tidak menyetujui pembatalan atau diskon di kasir, jadi Anda tidak perlu PIN persetujuan.
      </p>
    );
  }
  const status = await getPinStatus(getDb(), access.merchantId, access.membershipId);

  return (
    <>
      <header className="studio-page-head">
        <div>
          <p className="studio-eyebrow">Akun Anda di {access.merchantName}</p>
          <h1>PIN persetujuan</h1>
          <p>
            Kasir yang tidak punya izin akan meminta Anda memasukkan PIN ini di Servana Counter untuk{" "}
            {listJoin(actions.map((action) => WHAT[action]))}. Setiap persetujuan dicatat atas nama Anda.
          </p>
        </div>
      </header>

      <section className="studio-section" aria-labelledby="judul-pin">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <KeyRound size={20} />
          </span>
          <div>
            <h2 id="judul-pin">{status.set ? "Ganti PIN" : "Atur PIN"}</h2>
            <p>
              {status.set && status.setAt ? `PIN Anda diatur ${time(status.setAt)}.` : "Anda belum punya PIN."}{" "}
              {status.lockedUntil
                ? `PIN terkunci sampai ${time(status.lockedUntil)} karena 5 kali salah. PIN baru langsung membukanya.`
                : ""}
            </p>
          </div>
        </header>
        <ActionForm action={setPinAction.bind(null, slug)} className="admin-form studio-invite-form" resetOnSave aria-label="PIN persetujuan">
          <div className="studio-form-grid">
            <label>
              <span id="pin-baru-label">PIN baru</span>
              <PasswordInput
                what="PIN"
                aria-labelledby="pin-baru-label"
                name="pin"
                inputMode="numeric"
                pattern={`\\d{${PIN_LENGTH}}`}
                minLength={PIN_LENGTH}
                maxLength={PIN_LENGTH}
                autoComplete="off"
                required
                aria-describedby="pin-aturan"
              />
            </label>
            <label>
              <span id="pin-ulang-label">Ulangi PIN</span>
              <PasswordInput
                what="PIN"
                aria-labelledby="pin-ulang-label"
                name="confirm"
                inputMode="numeric"
                pattern={`\\d{${PIN_LENGTH}}`}
                minLength={PIN_LENGTH}
                maxLength={PIN_LENGTH}
                autoComplete="off"
                required
              />
            </label>
          </div>
          <p id="pin-aturan" className="studio-muted">
            {PIN_LENGTH} angka. Jangan pakai angka yang sama semua atau berurutan, dan jangan beri tahu kasir.
          </p>
          <div className="studio-form-actions">
            <SubmitButton>{status.set ? "Ganti PIN" : "Simpan PIN"}</SubmitButton>
          </div>
        </ActionForm>
      </section>
    </>
  );
}
