import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { listStoreWeb } from "@/server/robot/settings";
import { trialsLeft, TRIALS_PER_DAY } from "@/server/robot/trial";
import { requireWaOrderAccess } from "../access";
import { runTrialAction } from "../robot-actions";
import { TrialForm } from "./TrialForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Uji coba · Servana Studio" };

export default async function KakServiTrialPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, wholeMerchant, reach } = await requireWaOrderAccess(slug);
  const db = getDb();
  const [all, left] = await Promise.all([listStoreWeb(db, access.merchantId), trialsLeft(db, access.merchantId)]);
  const stores = (reach ? all.filter((s) => reach.has(s.storeId)) : all).map((s) => ({ id: s.storeId, name: s.storeName }));

  return (
    <>
      {!wholeMerchant && <PermissionNotice label="Coba Kak Servi (perlu akses ke semua cabang)" />}
      <section className="crm-card crm-section crm-rise" aria-labelledby="robot-trial">
        <h2 id="robot-trial">Uji coba</h2>
        <p className="admin-muted">
          Tulis pesan seperti tamu. Pembaca yang sama dengan chat tamu membacanya terhadap menu cabang yang dipilih, dan hasilnya tampil di sini. Tidak ada pesanan yang dibuat, tidak ada pesan
          yang dikirim ke tamu, dan kuota tamu tidak terpakai. Batas {TRIALS_PER_DAY} pesan per hari.
        </p>
        {!wholeMerchant ? null : stores.length === 0 ? (
          <p className="admin-muted">Belum ada cabang aktif.</p>
        ) : (
          <TrialForm action={runTrialAction.bind(null, slug)} stores={stores} left={left} />
        )}
      </section>
    </>
  );
}
