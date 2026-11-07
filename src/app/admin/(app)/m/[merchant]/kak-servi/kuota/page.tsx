import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { getQuotaStatus, quotaState, wholePercent } from "@/server/order/wa/quota-status";
import { listStoreQuotas, openQuotaRequest } from "@/server/robot/quota";
import { requireWaOrderAccess } from "../access";
import { QuotaCard } from "../QuotaCard";
import { requestMoreQuotaAction, saveStoreQuotasAction } from "../robot-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Kuota · Servana Studio" };

const number = (n: number) => n.toLocaleString("id-ID");
const STATE_LABEL = { ok: "Aman", near: "Hampir habis", out: "Habis" } as const;

export default async function KakServiQuotaPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, wholeMerchant, reach } = await requireWaOrderAccess(slug);
  const db = getDb();
  const [total, all, request] = await Promise.all([getQuotaStatus(db, access.merchantId), listStoreQuotas(db, access.merchantId), openQuotaRequest(db, access.merchantId)]);
  const stores = reach ? all.filter((s) => reach.has(s.storeId)) : all;

  return (
    <>
      {!wholeMerchant && <PermissionNotice label="Ubah kuota Kak Servi (perlu akses ke semua cabang)" />}
      <QuotaCard status={total} />

      <section className="crm-card crm-section crm-rise" aria-labelledby="robot-quota-stores">
        <h2 id="robot-quota-stores">Kuota per cabang</h2>
        <p className="admin-muted">
          Balasan WhatsApp bulan ini. Isi batas untuk membagi kuota merchant; cabang tanpa batas memakai sisa kuota yang belum dibagi. Cabang yang mencapai batasnya berhenti memakai
          model tanpa menghentikan cabang lain. Kuota web menyusul bersama chat web.
        </p>
        {stores.length === 0 ? (
          <p className="admin-muted">Belum ada cabang aktif.</p>
        ) : (
          <ActionForm action={saveStoreQuotasAction.bind(null, slug)} className="summary-form" aria-label="Batas kuota per cabang">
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
        <section className="crm-card crm-section crm-rise" aria-labelledby="robot-quota-more">
          <h2 id="robot-quota-more">Butuh lebih banyak?</h2>
          {request ? (
            <p role="status">Permintaan sudah dikirim ke tim Servana. Kami menambah kuota setelah memeriksanya.</p>
          ) : (
            <ActionForm action={requestMoreQuotaAction.bind(null, slug)} aria-label="Minta tambah kuota">
              <p className="admin-muted">Tim Servana yang menambah kuota merchant. Tombol ini memberi tahu mereka.</p>
              <SubmitButton>Minta tambah kuota</SubmitButton>
            </ActionForm>
          )}
        </section>
      )}
    </>
  );
}
