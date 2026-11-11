import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { revokeErasedPhoneAction } from "../actions";

/**
 * "Cabut penanda hapus" on Daftar pelanggan, for the Owner only (#748). After "Hapus data pribadi" only a
 * hash of the number is kept, so the owner types the number again: a recycled number, or an erasure by mistake.
 */
export function RevokeErased({ slug }: { slug: string }) {
  return (
    <section className="crm-card crm-rise" style={{ "--i": 2 } as CSSProperties} aria-labelledby="crm-revoke-erased">
      <header>
        <h2 id="crm-revoke-erased">Penanda hapus</h2>
      </header>
      <p className="admin-muted">
        Nomor yang datanya sudah dihapus tidak bisa membuat profil lagi. Cabut penanda bila nomornya kini milik orang lain, atau penghapusan
        keliru. Nomor itu baru jadi profil setelah pemiliknya memesan lagi dan memberi persetujuan baru. Data yang sudah dihapus tidak kembali.
      </p>
      <details className="crm-details">
        <summary>Cabut penanda hapus</summary>
        <div className="crm-details-body">
          <ActionForm action={revokeErasedPhoneAction.bind(null, slug)} className="admin-form" resetOnSave aria-label="Cabut penanda hapus">
            <label>
              <span>Nomor HP</span>
              <input name="phone" type="tel" inputMode="tel" autoComplete="off" required />
            </label>
            <SubmitButton>Cabut penanda</SubmitButton>
          </ActionForm>
        </div>
      </details>
    </section>
  );
}
