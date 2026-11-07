import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { getQuotaStatus, quotaState, wholePercent, type QuotaStatus } from "@/server/order/wa/quota-status";
import { listStoreQuotas, openQuotaRequest, type QuotaChannel } from "@/server/robot/quota";
import { getWebQuotaStatus } from "@/server/robot/web-quota";
import { requireWaOrderAccess } from "../access";
import { QuotaCard } from "../QuotaCard";
import { requestMoreQuotaAction, saveStoreQuotasAction } from "../robot-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Kuota · Servana Studio" };

const number = (n: number) => n.toLocaleString("id-ID");
const STATE_LABEL = { ok: "Aman", near: "Hampir habis", out: "Habis" } as const;

const COPY = {
  wa: { stores: "Kuota per cabang: WhatsApp", what: "Balasan WhatsApp bulan ini." },
  web: { stores: "Kuota per cabang: web", what: "Balasan chat web bulan ini." },
} as const;

/** One channel of the tab: the merchant's quota, the cap of each branch, and the request for more. */
async function ChannelQuota({ slug, channel, merchantId, total, reach, wholeMerchant }: { slug: string; channel: QuotaChannel; merchantId: string; total: QuotaStatus; reach: ReadonlySet<string> | null; wholeMerchant: boolean }) {
  const db = getDb();
  const [all, request] = await Promise.all([listStoreQuotas(db, merchantId, channel), openQuotaRequest(db, merchantId, channel)]);
  const stores = reach ? all.filter((s) => reach.has(s.storeId)) : all;
  const copy = COPY[channel];
  const label = channel === "wa" ? "WhatsApp" : "web";

  return (
    <>
      <QuotaCard status={total} channel={channel} />

      <section className="crm-card crm-section crm-rise" aria-labelledby={`robot-quota-stores-${channel}`}>
        <h2 id={`robot-quota-stores-${channel}`}>{copy.stores}</h2>
        <p className="admin-muted">
          {copy.what} Isi batas untuk membagi kuota merchant; cabang tanpa batas memakai sisa kuota yang belum dibagi. Cabang yang mencapai batasnya berhenti memakai model tanpa
          menghentikan cabang lain.
        </p>
        {stores.length === 0 ? (
          <p className="admin-muted">Belum ada cabang aktif.</p>
        ) : (
          <ActionForm action={saveStoreQuotasAction.bind(null, slug, channel)} className="summary-form" aria-label={`Batas kuota per cabang (${label})`}>
            <ul className="order-wa-numbers">
              {stores.map((s) => (
                <li key={s.storeId}>
                  <label>
                    {s.storeName}
                    <input type="text" inputMode="numeric" autoComplete="off" name={`cap-${s.storeId}`} defaultValue={s.cap ?? ""} placeholder="Tanpa batas" disabled={!wholeMerchant} />
                  </label>
                  <span className="admin-muted">
                    Terpakai {number(s.used)}
                    {s.cap !== null && (
                      <>
                        {" "}
                        dari {number(s.cap)} ({s.cap > 0 ? Math.min(wholePercent(s.used, s.cap), 100) : 100}%) · {STATE_LABEL[quotaState(s.used, s.cap)]}
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {wholeMerchant && (
              <div className="reports-actions">
                <SubmitButton>Simpan</SubmitButton>
              </div>
            )}
          </ActionForm>
        )}
      </section>

      {wholeMerchant && (
        <section className="crm-card crm-section crm-rise" aria-labelledby={`robot-quota-more-${channel}`}>
          <h2 id={`robot-quota-more-${channel}`}>Butuh lebih banyak kuota {label}?</h2>
          {request ? (
            <p role="status">Permintaan sudah dikirim ke tim Servana. Kami menambah kuota setelah memeriksanya.</p>
          ) : (
            <ActionForm action={requestMoreQuotaAction.bind(null, slug, channel)} aria-label={`Minta tambah kuota ${label}`}>
              <p className="admin-muted">Tim Servana yang menambah kuota merchant. Tombol ini memberi tahu mereka.</p>
              <SubmitButton aria-label={`Minta tambah kuota ${label}`}>Minta tambah kuota</SubmitButton>
            </ActionForm>
          )}
        </section>
      )}
    </>
  );
}

export default async function KakServiQuotaPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, wholeMerchant, reach } = await requireWaOrderAccess(slug);
  const db = getDb();
  const [wa, web] = await Promise.all([getQuotaStatus(db, access.merchantId), getWebQuotaStatus(db, access.merchantId)]);
  const shared = { slug, merchantId: access.merchantId, reach, wholeMerchant };

  return (
    <>
      {!wholeMerchant && <PermissionNotice label="Ubah kuota Kak Servi (perlu akses ke semua cabang)" />}
      <ChannelQuota {...shared} channel="wa" total={wa} />
      <ChannelQuota {...shared} channel="web" total={web} />
    </>
  );
}
