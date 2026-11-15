import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyText } from "@/components/admin/CopyText";
import { PayGatewayTest } from "@/components/admin/PayGatewayTest";
import { PayMethodSwitch } from "@/components/admin/PayMethodSwitch";
import { PayStoreMethodSelect } from "@/components/admin/PayStoreMethodSelect";
import { PayTabs } from "@/components/admin/PayTabs";
import { isMethodNotOffered } from "@/lib/payments/pay-channels";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { listStores } from "@/server/stores/config";
import { checkPayTestAction, setPayMethodAction, setPayStoreMethodAction, startPayTestAction } from "../actions";
import { loadPaySetup, NOT_READY_TEXT, NOT_READY_TITLE, PAY_PROVIDER } from "../setup";

export const metadata = { title: "Servana Pay · Servana Studio" };

const BANKS: Record<string, string> = { bca: "BCA", bni: "BNI", bri: "BRI", mandiri: "Mandiri", permata: "Permata", maybank: "Maybank", cimb: "CIMB Niaga", bsi: "BSI", muamalat: "Muamalat", bnc: "BNC", ocbc: "OCBC", danamon: "Danamon" };

/** What Studio calls a Pay method: QRIS, a virtual account per bank, three e-wallets and a card. */
function methodText(method: string): { name: string; hint: string } {
  if (method === "qris") return { name: "QRIS", hint: "Tamu pindai dengan aplikasi bank atau e-wallet" };
  if (method === "card") return { name: "Kartu debit atau kredit", hint: "Tamu mengisi data kartu; Servana tidak menyimpannya (lihat docs/security/card-payments.md)" };
  if (method.startsWith("va_")) return { name: `Virtual account ${BANKS[method.slice(3)] ?? method.slice(3).toUpperCase()}`, hint: "Tamu transfer ke nomor virtual dari aplikasi bank" };
  const wallets: Record<string, string> = { ewallet_ovo: "OVO", ewallet_shopeepay: "ShopeePay", ewallet_dana: "DANA" };
  if (wallets[method]) return { name: wallets[method], hint: "Tamu menyetujui pembayaran di aplikasi e-wallet" };
  return { name: method, hint: "" };
}

export default async function PayStorePage({ params }: { params: Promise<{ merchant: string; store: string }> }) {
  const { merchant: slug, store: storeId } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur pembayaran {access.merchantName}.</p>;
  }
  if (!isUuid(storeId)) notFound();
  const store = (await listStores(getDb(), access.merchantId, access.membershipId)).find((s) => s.id === storeId && s.isActive);
  if (!store) notFound();
  const canManage = hasPermission(access, "integration.manage");
  const data = await loadPaySetup(access.merchantId);
  const gateway = data.ok ? data.setup.gateways.find((g) => g.provider === PAY_PROVIDER) : undefined;
  const connected = data.ok && gateway?.status != null && data.setup.stores.some((s) => s.store_id === storeId);
  const passed = gateway?.status === "sandbox_ok" || gateway?.status === "active";

  return (
    <>
      <header className="studio-page-head">
        <h1>Pembayaran</h1>
        <p>Terima pembayaran online lewat Servana Pay.</p>
      </header>
      <PayTabs slug={slug} current="pay" />
      <p>
        <Link href={`/admin/m/${slug}/payments/pay`}>← Semua toko</Link>
      </p>
      <h2>{store.name}</h2>

      {!data.ok || !gateway || !connected ? (
        <section className="studio-pay-card">
          <h3>{data.ok ? "Toko ini belum disambungkan" : NOT_READY_TITLE[data.kind]}</h3>
          <p className="admin-muted">{data.ok ? "Sambungkan toko dari daftar toko dulu." : NOT_READY_TEXT[data.kind]}</p>
        </section>
      ) : (
        <section className="studio-pay-card" aria-label="Singapay">
          <div className="studio-pay-card-head">
            <h3>
              Singapay <span className="admin-muted">mode sandbox</span>
            </h3>
            <span className="studio-chip" data-tone={passed ? "success" : undefined}>{passed ? "Uji berhasil" : "Draft"}</span>
          </div>

          {!passed ? <p className="admin-muted">Uji bayar belum lulus, jadi tamu belum bisa membayar online di toko mana pun. Mengubah ID akun Singapay juga mengulang uji.</p> : null}

          <div>
            <h4>URL webhook</h4>
            <CopyText value={`${data.config.baseUrl}/webhooks/${gateway.provider}`} label="URL webhook Singapay" />
            <p className="admin-muted">Tempel URL ini di dasbor Singapay. Kunci gateway diisi operator Servana, tidak lewat Studio.</p>
          </div>

          <div>
            <h4>Metode pembayaran tamu</h4>
            <ul className="studio-pay-methods">
              {gateway.supported_methods.map((m) => {
                const current = gateway.methods.find((x) => x.method === m.method && x.store_id === null);
                const own = gateway.methods.find((x) => x.method === m.method && x.store_id === storeId);
                const text = methodText(m.method);
                if (isMethodNotOffered(m.method)) {
                  return (
                    <li key={m.method} data-unavailable>
                      <span>
                        <strong>{text.name} <span className="studio-chip">Belum tersedia</span></strong>
                        <small className="admin-muted"><br />Belum bisa dipakai tamu. Belum ada yang perlu diatur.</small>
                      </span>
                    </li>
                  );
                }
                return (
                  <li key={m.method}>
                    <span>
                      <strong>{text.name}</strong>
                      {text.hint ? <small className="admin-muted"><br />{text.hint}</small> : null}
                    </span>
                    <PayMethodSwitch
                      label={`Aktifkan ${text.name} lewat Singapay`}
                      initial={current?.enabled ?? false}
                      disabled={!canManage}
                      save={setPayMethodAction.bind(null, slug, PAY_PROVIDER, m.method, { min: current?.min_amount ?? null, max: current?.max_amount ?? null })}
                    />
                    <PayStoreMethodSelect
                      label={`${text.name} di ${store.name}`}
                      initial={own ? (own.enabled ? "on" : "off") : "inherit"}
                      merchantWide={current?.enabled ?? false}
                      disabled={!canManage}
                      save={setPayStoreMethodAction.bind(null, slug, storeId, PAY_PROVIDER, m.method, { min: own?.min_amount ?? current?.min_amount ?? null, max: own?.max_amount ?? current?.max_amount ?? null })}
                    />
                  </li>
                );
              })}
            </ul>
            <p className="admin-muted">Daftar metode mengikuti yang tersedia di Singapay. Sakelar ini berlaku untuk semua toko; pilihan di bawahnya hanya untuk {store.name}. Bayar di kasir selalu aktif.</p>
          </div>

          <PayGatewayTest passedAt={passed ? gateway.verified_at : null} disabled={!canManage} start={startPayTestAction.bind(null, slug, PAY_PROVIDER)} check={checkPayTestAction.bind(null, slug, PAY_PROVIDER)} />
        </section>
      )}
    </>
  );
}
