import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { TestList } from "@/server/crm/contracts";
import { onTestList, testReachText, type TestCustomerRow } from "@/server/crm/test-customers";
import { addTestCustomerAction } from "../actions";

/**
 * "Tambah pelanggan uji" on Daftar pelanggan, for the Owner only (ADR-079): one form, and the test
 * customers already added, each address marked with whether messages reach it.
 */
export function TestCustomers({ slug, customers, list }: { slug: string; customers: TestCustomerRow[]; list: TestList }) {
  const reach = (channel: "whatsapp" | "email", address: string, consent: boolean) => testReachText(channel, consent, onTestList(list, channel, address));
  return (
    <section className="crm-card crm-rise" style={{ "--i": 1 } as CSSProperties} aria-labelledby="crm-test-customers">
      <header>
        <h2 id="crm-test-customers">Pelanggan uji</h2>
        <span className="crm-chip" style={{ "--chip": "var(--crm-warm)" } as CSSProperties}>
          Uji
        </span>
      </header>
      <p className="admin-muted">
        Untuk mencoba promo, email, dan berhenti langganan tanpa data tamu. Pelanggan uji tidak masuk laporan, angka pelanggan, unduhan, dan kelompok
        pelanggan. Pesan hanya dikirim ke nomor WhatsApp penerima ringkasan harian yang sudah setuju, dan ke email akun owner.
      </p>
      <details className="crm-details">
        <summary>Tambah pelanggan uji</summary>
        <div className="crm-details-body">
          <ActionForm action={addTestCustomerAction.bind(null, slug)} className="admin-form" resetOnSave aria-label="Tambah pelanggan uji">
            <div className="crm-fields">
              <label>
                <span>Nama</span>
                <input name="name" required maxLength={80} autoComplete="off" />
              </label>
              <label>
                <span>Nomor HP</span>
                <input name="phone" type="tel" inputMode="tel" autoComplete="off" placeholder="0812 3456 7890" />
              </label>
              <label>
                <span>Email</span>
                <input name="email" type="email" autoComplete="off" />
              </label>
            </div>
            <fieldset className="crm-choices">
              <legend>Mau terima promo lewat</legend>
              <label>
                <input type="checkbox" name="whatsappConsent" /> WhatsApp
              </label>
              <label>
                <input type="checkbox" name="emailConsent" /> Email
              </label>
            </fieldset>
            <SubmitButton>Simpan pelanggan uji</SubmitButton>
          </ActionForm>
        </div>
      </details>
      {customers.length > 0 && (
        <ul className="crm-side-contact">
          {customers.map((c) => (
            <li key={c.id} className="crm-test-row">
              <Link href={`/admin/m/${slug}/crm/customers/${c.id}`}>{c.name ?? "Tanpa nama"}</Link>
              {c.phone && (
                <small>
                  {c.phone}: {reach("whatsapp", c.phone, c.whatsappConsent)}
                </small>
              )}
              {c.email && (
                <small>
                  {c.email}: {reach("email", c.email, c.emailConsent)}
                </small>
              )}
              {/* The erase form is on the customer's page (UU PDP): it frees the number and email too. */}
              <Link
                href={`/admin/m/${slug}/crm/customers/${c.id}?hapus=1#hapus-data`}
                className="crm-test-erase"
                aria-label={`Hapus data pelanggan uji ${c.name ?? "tanpa nama"}`}
              >
                Hapus data
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
