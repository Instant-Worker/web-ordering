import { PasswordInput } from "@/components/ui/PasswordInput";
import { Banknote, Building2, CreditCard, KeyRound, QrCode, RotateCcw, Store, Wallet } from "lucide-react";
import type { EdcTerminal } from "@/server/payments/edc-terminals";
import { headers } from "next/headers";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { MethodOrderEditor } from "@/components/admin/MethodOrderEditor";
import { PayTabs } from "@/components/admin/PayTabs";
import { PaymentFallbackBanner } from "@/components/admin/PaymentFallbackBanner";
import { StorePaymentEditor } from "@/components/admin/StorePaymentEditor";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { publicOrigin } from "@/server/http/public-origin";
import { EDC_BANK_MAX, EDC_NAME_MAX, listEdcTerminals } from "@/server/payments/edc-terminals";
import { onlinePaymentFallback } from "@/server/payments/fallback";
import { getGatewayAccount } from "@/server/payments/gateway";
import { secretsConfigured } from "@/server/payments/secrets";
import { getMerchantMethods, getStoreMethods, listCatalog, type MerchantMethod } from "@/server/payments/methods";
import { listPendingRefunds } from "@/server/payments/refunds";
import { accessibleStoreIds } from "@/server/stores/access";
import { paymentChannelOf } from "@/server/order/menu";
import { listStores } from "@/server/stores/config";
import { listCheckoutOrders } from "@/server/stores/payment-order";
import {
  markRefundedAction,
  saveEdcTerminalAction,
  saveMerchantMethodsAction,
  saveMethodOrderAction,
  saveMidtransAccountAction,
  saveStoreMethodsAction,
} from "./actions";

export const metadata = { title: "Pembayaran · Servana Studio" };

const GROUPS = [
  { type: "qris", title: "QRIS", icon: QrCode },
  { type: "ewallet", title: "E-wallet", icon: Wallet },
  { type: "va", title: "Transfer virtual account", icon: Building2 },
  { type: "card", title: "Kartu", icon: CreditCard },
  { type: "cash", title: "Tunai di kasir", icon: Banknote },
  { type: "card_present", title: "Kartu di mesin EDC kasir", icon: CreditCard },
] as const;

const CHANNEL_LABELS = { dine_in: "Makan di tempat", takeaway: "Bawa pulang" } as const;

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
  const [catalog, merchantMethods, stores, restricted, account, requestHeaders, refunds, fallback] = await Promise.all([
    listCatalog(db),
    getMerchantMethods(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
    getGatewayAccount(db, access.merchantId),
    headers(),
    listPendingRefunds(db, { merchantId: access.merchantId, membershipId: access.membershipId, permissions: access.permissions }),
    onlinePaymentFallback(db, access.merchantId),
  ]);
  const byCode = new Map(merchantMethods.map((m) => [m.code, m]));
  const canEditAll = !restricted;
  // The gateway account also needs "Atur koneksi POS dan payment gateway".
  const canManageGateway = hasPermission(access, "integration.manage");
  const canEditGateway = canEditAll && canManageGateway;
  const enabledMethods = catalog.filter((m) => byCode.get(m.code)?.isEnabled).map((m) => ({ code: m.code, name: m.name }));
  const activeStores = stores.filter((s) => s.isActive);
  const [storeLists, checkoutOrders] = await Promise.all([
    Promise.all(
      activeStores.map(async (s) => ({
        store: s,
        own: await getStoreMethods(db, access.merchantId, s.id),
        terminals: await listEdcTerminals(db, access.merchantId, s.id),
      })),
    ),
    listCheckoutOrders(db, access.merchantId, activeStores.map((s) => s.id)),
  ]);
  const catalogName = new Map(catalog.map((m) => [m.code, m.name]));
  // Only methods with a place on the guest checkout can be ordered there; cash and EDC are Counter's.
  const orderChannels = (storeId: string) =>
    (checkoutOrders.get(storeId) ?? []).map((c) => ({
      channel: c.channel,
      label: CHANNEL_LABELS[c.channel],
      custom: c.custom,
      methods: c.codes.filter((code) => paymentChannelOf[code]).map((code) => ({ code, name: catalogName.get(code) ?? code })),
    }));
  const gatewayConnected = Boolean(account?.enabled && account.serverKeyHint);
  const origin = publicOrigin((name) => requestHeaders.get(name), new URL("https://localhost"));
  const notificationUrl = `${origin ?? ""}/api/payments/midtrans/notification`;

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Pembayaran</p>
        <h1>Cara tamu membayar</h1>
        <p>Pilih metode yang tampil saat checkout, biayanya, dan metode mana yang dipakai tiap toko.</p>
      </header>

      <PayTabs slug={slug} current="cashier" />

      {fallback ? (
        <PaymentFallbackBanner slug={slug} fallback={fallback} />
      ) : !gatewayConnected ? (
        <p className="studio-callout" role="note">
          Pembayaran online {access.merchantName} belum tersambung atau sedang dimatikan. Tamu membayar di kasir sampai tersambung lewat
          tab Servana Pay atau akun penyedia di bawah. Pilihan metode tetap tersimpan.
        </p>
      ) : null}

      <section className="studio-section" aria-labelledby="judul-refund">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><RotateCcw size={20} /></span>
          <div>
            <h2 id="judul-refund">Refund menunggu</h2>
            <p>
              Uang yang dikembalikan dengan tangan. Kembalikan lewat dashboard Midtrans (cari dengan Order ID) atau di mesin EDC (cari
              dengan kode approval), lalu tandai di sini. Refund tunai di kasir langsung keluar dari laci dan tidak muncul di sini.
            </p>
          </div>
        </header>
        {refunds.length === 0 ? (
          <p className="admin-muted">Tidak ada refund yang menunggu.</p>
        ) : (
          <div className="studio-stock-history-wrap" tabIndex={0} role="region" aria-labelledby="judul-refund">
            <table className="studio-stock-history studio-refund-table">
              <thead>
                <tr>
                  <th scope="col">Pesanan</th>
                  <th scope="col" className="studio-stock-num">Jumlah</th>
                  <th scope="col">Alasan</th>
                  <th scope="col">Dibayar dengan</th>
                  <th scope="col">Cari dengan</th>
                  <th scope="col">Dicatat</th>
                  <th scope="col"><span className="sr-only">Tindakan</span></th>
                </tr>
              </thead>
              <tbody>
                {refunds.map((refund) => (
                  <tr key={refund.id}>
                    <td data-label="Pesanan">
                      {refund.orderNo}
                      <br />
                      <small className="admin-muted">{refund.storeName}</small>
                    </td>
                    <td className="studio-stock-num" data-label="Jumlah">Rp{refund.amount.toLocaleString("id-ID")}</td>
                    <td data-label="Alasan">{refund.reason}</td>
                    <td data-label="Dibayar dengan">{refund.method}</td>
                    <td data-label="Cari dengan">
                      {refund.viaGateway ? (
                        <>
                          <small className="admin-muted">Order ID Midtrans</small>
                          <br />
                          <code>{refund.paymentRef ?? "-"}</code>
                        </>
                      ) : (
                        <>
                          <small className="admin-muted">Kode approval EDC</small>
                          <br />
                          <code>{refund.referenceNo ?? "-"}</code>
                        </>
                      )}
                    </td>
                    <td data-label="Dicatat">{refund.createdAt.toLocaleString("id-ID", { timeZone: refund.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                    <td data-label="Tindakan">
                      <ActionForm
                        action={markRefundedAction.bind(null, slug)}
                        className="admin-form"
                        aria-label={`Tandai refund pesanan ${refund.orderNo}`}
                        confirm={`Uang Rp${refund.amount.toLocaleString("id-ID")} untuk pesanan ${refund.orderNo} sudah dikembalikan lewat ${refund.viaGateway ? "Midtrans" : "mesin EDC"}?`}
                      >
                        <input type="hidden" name="refundId" value={refund.id} />
                        <input type="hidden" name="storeId" value={refund.storeId} />
                        <label>
                          {refund.viaGateway ? "Nomor refund Midtrans (opsional)" : "Nomor refund EDC (opsional)"}
                          <input name="providerRef" maxLength={100} autoComplete="off" spellCheck={false} />
                        </label>
                        <SubmitButton>Tandai sudah direfund</SubmitButton>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="studio-section" aria-labelledby="judul-midtrans">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><KeyRound size={20} /></span>
          <div>
            <h2 id="judul-midtrans">Akun Midtrans</h2>
            <p>
              Pembayaran online masuk ke akun Midtrans milik {access.merchantName}. Salin kunci dari dashboard Midtrans, menu
              Settings, Access Keys.
            </p>
          </div>
        </header>
        {/* Folded until the merchant connects it: a shop paid in cash at the till needs none of this (#154). */}
        <details className="studio-gateway-details" open={Boolean(account)}>
          <summary>{account ? "Akun Midtrans" : "Sambungkan Midtrans (opsional, untuk QRIS dan pembayaran online)"}</summary>
        <ActionForm action={saveMidtransAccountAction.bind(null, slug)} className="admin-form studio-gateway-form" aria-label="Akun Midtrans">
          <fieldset disabled={!canEditGateway}>
            <legend>Mode</legend>
            <div className="studio-segments">
              <label>
                <input type="radio" name="environment" value="sandbox" defaultChecked={(account?.environment ?? "sandbox") === "sandbox"} />
                <span>Sandbox (uji coba)</span>
              </label>
              <label>
                <input type="radio" name="environment" value="production" defaultChecked={account?.environment === "production"} />
                <span>Production</span>
              </label>
            </div>
          </fieldset>
          <label>
            Client key
            <input name="clientKey" defaultValue={account?.clientKey ?? ""} autoComplete="off" spellCheck={false} placeholder="SB-Mid-client-…" disabled={!canEditGateway} />
          </label>
          <label>
            <span id="server-key-label">Server key</span>
            <PasswordInput
              what="server key"
              aria-labelledby="server-key-label"
              name="serverKey"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={account?.serverKeyHint ? `Tersimpan: ••••${account.serverKeyHint}. Kosongkan untuk tetap memakai.` : "SB-Mid-server-…"}
              aria-describedby="server-key-hint"
              disabled={!canEditGateway}
            />
            <small id="server-key-hint" className="admin-muted">
              Disimpan terenkripsi dan tidak pernah ditampilkan lagi atau dikirim ke browser tamu.
            </small>
          </label>
          <label>
            Merchant ID (opsional)
            <input name="merchantCode" defaultValue={account?.merchantCode ?? ""} autoComplete="off" spellCheck={false} placeholder="G123456789" disabled={!canEditGateway} />
          </label>
          <label className="studio-switch">
            <input type="checkbox" name="enabled" defaultChecked={account ? account.enabled : true} disabled={!canEditGateway} />
            <span className="studio-switch-track" aria-hidden="true" />
            Terima pembayaran online lewat akun ini
          </label>
          <p className="admin-muted">
            Di dashboard Midtrans, isi Payment Notification URL dengan <code>{notificationUrl}</code>. Tanpa itu, status bayar
            tetap dicek saat tamu membuka halaman pesanannya, tetapi lebih lambat.
          </p>
          {!secretsConfigured() && (
            <p className="admin-error" role="note">Server ini belum bisa menyimpan kunci pembayaran (PAYMENT_SECRETS_KEY belum diatur). Hubungi tim Servana.</p>
          )}
          {canEditGateway ? (
            <div className="studio-form-actions">
              <SubmitButton>Simpan akun Midtrans</SubmitButton>
            </div>
          ) : (
            <p className="admin-muted">
              {canManageGateway
                ? "Akun Anda hanya mengelola toko tertentu, jadi akun Midtrans hanya bisa dilihat."
                : "Akun Anda tidak punya izin mengubah akun Midtrans, jadi akun ini hanya bisa dilihat."}
            </p>
          )}
        </ActionForm>
        </details>
      </section>

      <section className="studio-section" aria-labelledby="judul-metode">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Wallet size={20} /></span>
          <div>
            <h2 id="judul-metode">Metode untuk semua toko</h2>
            <p>Biaya tiap metode pembayaran dipakai untuk laporan; kalau dibebankan ke tamu, biaya tampil di checkout.</p>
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
                        <span className="admin-muted">Tanpa biaya</span>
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
                            {/* EDC fees are the bank's and only reported; Counter never adds them to the bill. */}
                            {method.type === "card_present" ? null : (
                              <label className="studio-switch">
                                <input type="checkbox" name={`feeCustomer:${method.code}`} defaultChecked={current?.feeChargedToCustomer ?? false} disabled={!canEditAll} />
                                <span className="studio-switch-track" aria-hidden="true" />
                                Dibebankan ke tamu
                              </label>
                            )}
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
            <p>Toko bisa menampilkan sebagian metode saja, hanya untuk cara pesan tertentu, atau mulai dari nominal tertentu.</p>
          </div>
        </header>
        <div className="studio-pay-stores">
          {storeLists.map(({ store, own, terminals }) => (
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
              <section className="studio-method-order-section" aria-labelledby={`urutan-${store.id}`}>
                <h4 id={`urutan-${store.id}`}>Urutan di checkout Servana Order</h4>
                <p className="admin-muted">
                  Atur per cara pesan. Daftar ini memuat metode yang aktif di toko dan cara pesan ini. Semua virtual account tampil
                  sebagai satu pilihan, di posisi VA paling atas. Saat checkout, tamu tidak melihat metode yang tidak bisa diproses
                  Midtrans atau yang batas nominalnya tidak cocok dengan total pesanannya.
                </p>
                <MethodOrderEditor action={saveMethodOrderAction.bind(null, slug)} storeId={store.id} storeName={store.name} channels={orderChannels(store.id)} />
              </section>
              <EdcTerminals slug={slug} storeId={store.id} storeName={store.name} terminals={terminals} />
            </article>
          ))}
        </div>
      </section>
    </>
  );
}

/** The store's standalone EDC machines; the cashier picks one when taking a card (ADR-055). */
function EdcTerminals({ slug, storeId, storeName, terminals }: { slug: string; storeId: string; storeName: string; terminals: EdcTerminal[] }) {
  const action = saveEdcTerminalAction.bind(null, slug);
  return (
    <section className="studio-method-order-section" aria-labelledby={`edc-${storeId}`}>
      <h4 id={`edc-${storeId}`}>Mesin EDC</h4>
      <p className="admin-muted">
        Kasir memilih mesin saat menerima kartu, lalu laporan shift dan tutup hari menampilkan total per mesin untuk dicocokkan
        dengan struk settlement. Tanpa mesin di daftar ini, kasir cukup mengisi kode approval.
      </p>
      {terminals.map((terminal) => (
        <ActionForm key={terminal.id} action={action} className="admin-form studio-edc-form" aria-label={`Mesin EDC ${terminal.bank} ${terminal.name}, ${storeName}`}>
          <input type="hidden" name="storeId" value={storeId} />
          <input type="hidden" name="terminalId" value={terminal.id} />
          <label>
            Bank
            <input name="bank" defaultValue={terminal.bank} maxLength={EDC_BANK_MAX} required autoComplete="off" />
          </label>
          <label>
            Nama mesin
            <input name="name" defaultValue={terminal.name} maxLength={EDC_NAME_MAX} required autoComplete="off" />
          </label>
          <label className="studio-switch">
            <input type="checkbox" name="isActive" defaultChecked={terminal.isActive} />
            <span className="studio-switch-track" aria-hidden="true" />
            Aktif
          </label>
          <SubmitButton>Simpan</SubmitButton>
        </ActionForm>
      ))}
      <ActionForm action={action} className="admin-form studio-edc-form" resetOnSave aria-label={`Tambah mesin EDC, ${storeName}`}>
        <input type="hidden" name="storeId" value={storeId} />
        <label>
          Bank
          <input name="bank" maxLength={EDC_BANK_MAX} required autoComplete="off" placeholder="BCA" />
        </label>
        <label>
          Nama mesin
          <input name="name" maxLength={EDC_NAME_MAX} required autoComplete="off" placeholder="EDC 1" />
        </label>
        <SubmitButton>Tambah mesin</SubmitButton>
      </ActionForm>
    </section>
  );
}
