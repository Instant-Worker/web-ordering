import { Banknote, Building2, CreditCard, QrCode, Store, Wallet } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { StorePaymentEditor } from "@/components/admin/StorePaymentEditor";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getMerchantMethods, getStoreMethods, listCatalog, type MerchantMethod } from "@/server/payments/methods";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { saveMerchantMethodsAction, saveStoreMethodsAction } from "./actions";

export const metadata = { title: "Pembayaran · Servana Studio" };

const GROUPS = [
  { type: "qris", title: "QRIS", icon: QrCode },
  { type: "ewallet", title: "E-wallet", icon: Wallet },
  { type: "va", title: "Transfer virtual account", icon: Building2 },
  { type: "card", title: "Kartu", icon: CreditCard },
  { type: "cash", title: "Di kasir", icon: Banknote },
] as const;

function feeSummary(method: MerchantMethod | undefined): string {
  if (!method || (method.feePercent === "0" && method.feeFixed === 0)) return "belum diisi";
  const parts = [];
  if (method.feePercent !== "0") parts.push(`${method.feePercent.replace(".", ",")}%`);
  if (method.feeFixed) parts.push(`Rp${method.feeFixed.toLocaleString("id-ID")}`);
  return parts.join(" + ") + (method.feeChargedToCustomer ? " · ditanggung tamu" : "");
}

export default async function PaymentsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur pembayaran {access.merchantName}.</p>;
  }
  const db = getDb();
  const [catalog, merchantMethods, stores, restricted] = await Promise.all([
    listCatalog(db),
    getMerchantMethods(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  const byCode = new Map(merchantMethods.map((m) => [m.code, m]));
  const canEditAll = !restricted;
  const enabledMethods = catalog.filter((m) => byCode.get(m.code)?.isEnabled).map((m) => ({ code: m.code, name: m.name }));
  const storeLists = await Promise.all(stores.filter((s) => s.isActive).map(async (s) => ({ store: s, own: await getStoreMethods(db, access.merchantId, s.id) })));
  const gatewayConnected = merchantMethods.some((m) => m.hasGateway);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Pembayaran</p>
        <h1>Cara tamu membayar</h1>
        <p>Pilih metode yang tampil saat checkout, biayanya, dan metode mana yang dipakai tiap toko.</p>
      </header>

      {!gatewayConnected && (
        <p className="studio-callout" role="note">
          Akun payment gateway {access.merchantName} belum tersambung. Pilihan di sini tersimpan dan langsung dipakai begitu akun
          Midtrans tersambung. Sampai itu, checkout memakai pembayaran demo.
        </p>
      )}

      <section className="studio-section" aria-labelledby="judul-metode">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Wallet size={20} /></span>
          <div>
            <h2 id="judul-metode">Metode untuk semua toko</h2>
            <p>Biaya payment gateway dipakai untuk laporan; kalau dibebankan ke tamu, biaya tampil di checkout.</p>
          </div>
        </header>
        <ActionForm action={saveMerchantMethodsAction.bind(null, slug)} className="admin-form studio-pay-merchant" aria-label="Metode untuk semua toko">
          {GROUPS.map((group) => {
            const inGroup = catalog.filter((m) => m.type === group.type);
            if (!inGroup.length) return null;
            const Icon = group.icon;
            return (
              <fieldset key={group.type} className="studio-pay-group">
                <legend>
                  <Icon size={18} aria-hidden="true" /> {group.title}
                </legend>
                {inGroup.map((method) => {
                  const current = byCode.get(method.code);
                  const cash = method.type === "cash";
                  return (
                    <div key={method.code} className="studio-pay-method">
                      <input type="hidden" name="code" value={method.code} />
                      <label className="studio-switch">
                        <input type="checkbox" name={`enabled:${method.code}`} defaultChecked={current?.isEnabled ?? false} disabled={!canEditAll} />
                        <span className="studio-switch-track" aria-hidden="true" />
                        {method.name}
                      </label>
                      {cash ? (
                        <span className="admin-muted">Tanpa biaya gateway</span>
                      ) : (
                        <details className="studio-fee">
                          <summary>
                            Biaya{" "}
                            {feeSummary(current)}
                          </summary>
                          <div className="studio-fee-fields">
                            <label>
                              Persen
                              <span className="studio-input-unit">
                                <input name={`feePercent:${method.code}`} inputMode="decimal" defaultValue={current?.feePercent.replace(".", ",") ?? "0"} disabled={!canEditAll} />
                                <span aria-hidden="true">%</span>
                              </span>
                            </label>
                            <label>
                              Tetap (Rp)
                              <input name={`feeFixed:${method.code}`} inputMode="numeric" defaultValue={current?.feeFixed || ""} placeholder="0" disabled={!canEditAll} />
                            </label>
                            <label className="studio-switch">
                              <input type="checkbox" name={`feeCustomer:${method.code}`} defaultChecked={current?.feeChargedToCustomer ?? false} disabled={!canEditAll} />
                              <span className="studio-switch-track" aria-hidden="true" />
                              Dibebankan ke tamu
                            </label>
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })}
              </fieldset>
            );
          })}
          {canEditAll ? (
            <div className="studio-form-actions">
              <SubmitButton>Simpan metode</SubmitButton>
            </div>
          ) : (
            <p className="admin-muted">Akun Anda hanya mengelola toko tertentu, jadi metode untuk semua toko hanya bisa dilihat.</p>
          )}
        </ActionForm>
      </section>

      <section className="studio-section" aria-labelledby="judul-per-toko">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Store size={20} /></span>
          <div>
            <h2 id="judul-per-toko">Per toko</h2>
            <p>Toko bisa menampilkan sebagian metode saja, hanya di channel tertentu, atau mulai dari nominal tertentu.</p>
          </div>
        </header>
        <div className="studio-pay-stores">
          {storeLists.map(({ store, own }) => (
            <article key={store.id} className="studio-pay-store-card" aria-labelledby={`toko-${store.id}`}>
              <h3 id={`toko-${store.id}`}>{store.name}</h3>
              <StorePaymentEditor
                // A method switched on or off for every store changes the list, so the editor starts over.
                key={enabledMethods.map((m) => m.code).join()}
                action={saveStoreMethodsAction.bind(null, slug)}
                storeId={store.id}
                storeName={store.name}
                methods={enabledMethods}
                own={own}
              />
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
