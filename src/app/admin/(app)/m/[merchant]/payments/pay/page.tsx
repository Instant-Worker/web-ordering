import { PayTabs } from "@/components/admin/PayTabs";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listStores } from "@/server/stores/config";
import Link from "next/link";
import { connectPayStoreAction, savePayAccountAction } from "./actions";
import { loadPaySetup, PAY_PROVIDER, NOT_READY_TEXT, NOT_READY_TITLE } from "./setup";

export const metadata = { title: "Servana Pay · Servana Studio" };

export default async function PayPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur pembayaran {access.merchantName}.</p>;
  }
  const canManage = hasPermission(access, "integration.manage");
  const [data, stores] = await Promise.all([loadPaySetup(access.merchantId), listStores(getDb(), access.merchantId, access.membershipId)]);
  const gateway = data.ok ? data.setup.gateways.find((g) => g.provider === PAY_PROVIDER) : undefined;
  const registered = new Set(data.ok ? data.setup.stores.map((s) => s.store_id) : []);

  return (
    <>
      <header className="studio-page-head">
        <h1>Pembayaran</h1>
        <p>Terima pembayaran online lewat Servana Pay.</p>
      </header>
      <PayTabs slug={slug} current="pay" />

      {!data.ok ? (
        <section className="studio-pay-card">
          <h2>{NOT_READY_TITLE[data.kind]}</h2>
          <p className="admin-muted">{NOT_READY_TEXT[data.kind]}</p>
        </section>
      ) : (
        <>
          {gateway?.status != null ? (
            <section className="studio-pay-card">
              <h2>Akun Singapay</h2>
              <p className="admin-muted">ID akun Singapay tempat uang masuk. Kosongkan untuk memakai akun bawaan Servana. Mengubahnya mengembalikan status ke draft sampai uji bayar berhasil lagi.</p>
              <ActionForm action={savePayAccountAction.bind(null, slug)} aria-label="Akun Singapay">
                <label>
                  ID akun Singapay
                  <input name="account_id" defaultValue={gateway.account_id ?? ""} maxLength={64} autoComplete="off" disabled={!canManage} />
                </label>
                <SubmitButton disabled={!canManage}>Simpan</SubmitButton>
              </ActionForm>
            </section>
          ) : null}
        <ul className="studio-pay-stores">
          {stores
            .filter((s) => s.isActive)
            .map((s) => {
              const connected = registered.has(s.id) && gateway?.status != null;
              const passed = connected && (gateway?.status === "sandbox_ok" || gateway?.status === "active");
              return (
                <li key={s.id}>
                  <strong>{s.name}</strong>
                  <span className="studio-chip" data-tone={passed ? "success" : undefined}>{passed ? "Uji berhasil" : "Draft"}</span>
                  <span className="admin-muted">
                    {connected ? `Singapay sandbox${passed && gateway?.verified_at ? ` · uji ${new Date(gateway.verified_at).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" })}` : ""}` : "Belum tersambung ke gateway"}
                  </span>
                  {connected ? (
                    <Link className="admin-button admin-button-quiet" href={`/admin/m/${slug}/payments/pay/${s.id}`} aria-label={`Kelola ${s.name}`}>
                      Kelola
                    </Link>
                  ) : (
                    <ActionForm action={connectPayStoreAction.bind(null, slug, s.id)} aria-label={`Sambungkan ${s.name}`}>
                      <SubmitButton disabled={!canManage}>Sambungkan</SubmitButton>
                    </ActionForm>
                  )}
                </li>
              );
            })}
        </ul>
        </>
      )}
    </>
  );
}
