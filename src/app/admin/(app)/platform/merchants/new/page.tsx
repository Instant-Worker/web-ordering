import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { InviteLinkForm } from "@/components/admin/InviteLink";
import { requirePlatformPermission } from "@/server/auth/session";
import { createMerchantAction } from "../../actions";

export const metadata = { title: "Tambah merchant · Konsol platform" };

export default async function NewMerchantPage() {
  await requirePlatformPermission("platform.merchants.manage");
  return (
    <>
      <Link href="/admin/platform/merchants" className="platform-back">
        <ArrowLeft size={16} aria-hidden="true" /> Semua merchant
      </Link>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Tambah merchant</h1>
        <p>
          Merchant baru mendapat pengaturan yang sama dengan pendaftaran mandiri: satu toko dengan makan di tempat (QR meja) dan bawa pulang,
          QRIS, peran Owner, Manajer toko, Kasir dan Dapur. Pemiliknya bergabung lewat link yang Anda kirim.
        </p>
      </header>

      <section className="studio-section">
        <InviteLinkForm action={createMerchantAction} submitLabel="Tambah merchant dan buat link pemilik" merchantName="merchant ini" kind="owner">
          <fieldset className="platform-fieldset">
            <legend>Merchant</legend>
            <div className="studio-form-grid">
              <label>
                Nama merchant
                <input name="name" required maxLength={120} autoComplete="organization" />
              </label>
              <label>
                Alamat link (opsional)
                <input name="slug" maxLength={48} pattern="[a-z0-9](?:[a-z0-9\-]{0,46}[a-z0-9])?" aria-describedby="slug-hint" />
                <small id="slug-hint" className="admin-muted">
                  Dipakai di link pesan dan QR, misalnya /order/kopi-senja. Kosongkan untuk dibuat dari nama. Tidak bisa diubah setelah QR dicetak.
                </small>
              </label>
            </div>
          </fieldset>
          <fieldset className="platform-fieldset">
            <legend>Toko pertama</legend>
            <div className="studio-form-grid">
              <label>
                Nama toko (opsional)
                <input name="storeName" maxLength={120} placeholder="Sama dengan nama merchant" />
              </label>
              <label>
                Kode toko
                <input name="storeCode" maxLength={32} pattern="[A-Za-z0-9_\-]{1,32}" defaultValue="UTAMA" style={{ textTransform: "uppercase" }} />
              </label>
            </div>
          </fieldset>
          <fieldset className="platform-fieldset">
            <legend>Pemilik</legend>
            <div className="studio-form-grid">
              <label>
                Email pemilik
                <input name="ownerEmail" type="email" required maxLength={320} autoComplete="off" />
              </label>
              <label>
                Nama pemilik (opsional)
                <input name="ownerName" maxLength={120} autoComplete="off" />
              </label>
            </div>
          </fieldset>
        </InviteLinkForm>
      </section>
    </>
  );
}
