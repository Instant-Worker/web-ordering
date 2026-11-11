import { KeyRound, Store, TestTube2, Wallet } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PayGatewayTest } from "@/components/admin/PayGatewayTest";
import { PayMethodSwitch } from "@/components/admin/PayMethodSwitch";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getPayClient, payConfigFromEnv, PayError, type PayGateway, type PaySetup } from "@/server/payments/pay-client";
import { listStores } from "@/server/stores/config";
import { checkPayTestAction, connectPayGatewayAction, setPayMethodAction, startPayTestAction, syncPayStoresAction } from "./actions";

export const metadata = { title: "Servana Pay · Servana Studio" };

const GATEWAY_NAMES: Record<string, string> = { singapay: "Singapay", fake: "Gateway uji" };
const METHOD_NAMES: Record<string, string> = { qris: "QRIS", va_bca: "Virtual account BCA" };
const STATUS_TEXT = {
  draft: "Tersambung, belum diuji",
  sandbox_ok: "Lulus uji sandbox",
  active: "Aktif",
  degraded: "Bermasalah",
  disabled: "Dimatikan",
} as const;

const rupiah = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

export default async function PayPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur pembayaran {access.merchantName}.</p>;
  }
  const canManage = hasPermission(access, "integration.manage");
  const client = getPayClient();
  const config = payConfigFromEnv();

  let setup: PaySetup | null = null;
  let problem: string | null = null;
  if (!client || !config) problem = "Servana Pay belum disambungkan di server ini. Isi PAY_URL, PAY_CLIENT_ID, dan PAY_CLIENT_SECRET.";
  else {
    try {
      setup = await client.getSetup(access.merchantId);
    } catch (error) {
      if (!(error instanceof PayError)) throw error;
      problem = error.code === "merchant_not_granted" || error.code === "merchant_not_found" ? `${access.merchantName} belum didaftarkan di Servana Pay. Hubungi tim Servana.` : "Servana Pay tidak bisa dihubungi sekarang. Muat ulang sebentar lagi.";
    }
  }

  const stores = (await listStores(getDb(), access.merchantId, access.membershipId)).filter((s) => s.isActive);
  const registered = new Map((setup?.stores ?? []).map((s) => [s.store_id, s.name]));
  const missing = stores.filter((s) => registered.get(s.id) !== s.name);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Pembayaran</p>
        <h1>Servana Pay</h1>
        <p>Daftarkan toko, sambungkan gateway, pilih metode, lalu uji dengan pembayaran sandbox. Kunci gateway disimpan di server Servana Pay, tidak lewat Studio.</p>
        <p>
          <Link href={`/admin/m/${slug}/payments`}>Kembali ke Pembayaran</Link>
        </p>
      </header>

      {problem || !setup ? (
        <p className="studio-callout" role="note">
          {problem}
        </p>
      ) : (
        <>
          <section className="studio-section" aria-labelledby="judul-pay-toko">
            <header>
              <span className="studio-icon-tile" aria-hidden="true"><Store size={20} /></span>
              <div>
                <h2 id="judul-pay-toko">Toko di Servana Pay</h2>
                <p>Pay hanya menerima pembayaran dari toko yang sudah didaftarkan.</p>
              </div>
            </header>
            <ul className="studio-list">
              {stores.map((s) => (
                <li key={s.id}>
                  {s.name} <span className="admin-muted">{registered.has(s.id) ? "· terdaftar" : "· belum terdaftar"}</span>
                </li>
              ))}
            </ul>
            {missing.length > 0 ? (
              <ActionForm action={syncPayStoresAction.bind(null, slug)} aria-label="Daftarkan toko ke Servana Pay">
                <SubmitButton disabled={!canManage}>{registered.size === 0 ? "Daftarkan semua toko" : "Perbarui daftar toko"}</SubmitButton>
              </ActionForm>
            ) : (
              <p className="admin-muted">Semua toko aktif sudah terdaftar.</p>
            )}
            {!canManage ? <p className="admin-muted">Mendaftarkan toko butuh izin &ldquo;Atur koneksi POS dan payment gateway&rdquo;.</p> : null}
          </section>

          {setup.gateways.map((gateway) => (
            <GatewaySection key={gateway.provider} slug={slug} gateway={gateway} webhookUrl={`${config!.baseUrl}/v1/webhooks/${gateway.provider}`} canManage={canManage} />
          ))}
        </>
      )}
    </>
  );
}

function GatewaySection({ slug, gateway, webhookUrl, canManage }: { slug: string; gateway: PayGateway; webhookUrl: string; canManage: boolean }) {
  const name = GATEWAY_NAMES[gateway.provider] ?? gateway.provider;
  const heading = `judul-pay-${gateway.provider}`;
  const connected = gateway.status !== null;
  const onFor = new Map(gateway.methods.filter((m) => m.store_id === null).map((m) => [m.method, m]));
  return (
    <section className="studio-section" aria-labelledby={heading}>
      <header>
        <span className="studio-icon-tile" aria-hidden="true"><KeyRound size={20} /></span>
        <div>
          <h2 id={heading}>{name} <span className="admin-muted">(sandbox)</span></h2>
          <p>{connected ? STATUS_TEXT[gateway.status!] : "Belum disambungkan"}. Baru sandbox: gateway belum disetujui untuk uang sungguhan.</p>
        </div>
      </header>

      {connected ? null : (
        <ActionForm action={connectPayGatewayAction.bind(null, slug, gateway.provider)} aria-label={`Sambungkan ${name}`}>
          <SubmitButton disabled={!canManage}>Sambungkan {name}</SubmitButton>
        </ActionForm>
      )}

      {connected ? (
        <>
          <p>
            Alamat notifikasi untuk dashboard {name} (Transaction / Money In):
            <br />
            <code>{webhookUrl}</code>
          </p>

          <h3>
            <Wallet size={16} aria-hidden="true" /> Metode
          </h3>
          <ul className="studio-list">
            {gateway.supported_methods.map((m) => {
              const current = onFor.get(m.method);
              const label = METHOD_NAMES[m.method] ?? m.method;
              return (
                <li key={m.method}>
                  <PayMethodSwitch
                    label={`Aktifkan ${label} lewat ${name}`}
                    initial={current?.enabled ?? false}
                    disabled={false}
                    save={setPayMethodAction.bind(null, slug, gateway.provider, m.method, { min: current?.min_amount ?? null, max: current?.max_amount ?? null })}
                  />
                  <span>{label}</span>
                  {current && (current.min_amount || current.max_amount) ? <span className="admin-muted"> · {current.min_amount ? `min ${rupiah(current.min_amount)}` : ""}{current.max_amount ? ` maks ${rupiah(current.max_amount)}` : ""}</span> : null}
                </li>
              );
            })}
          </ul>

          <h3>
            <TestTube2 size={16} aria-hidden="true" /> Uji bayar sandbox
          </h3>
          <p className="admin-muted">Membuat tagihan Rp10.000 di gateway. Bayar dengan akun sandbox; setelah lunas gateway bisa dipakai untuk pembayaran tamu.</p>
          <PayGatewayTest disabled={!canManage} start={startPayTestAction.bind(null, slug, gateway.provider)} check={checkPayTestAction.bind(null, slug, gateway.provider)} />
        </>
      ) : null}
    </section>
  );
}
