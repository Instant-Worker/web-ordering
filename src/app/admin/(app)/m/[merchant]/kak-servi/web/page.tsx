import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { listStoreWeb } from "@/server/robot/settings";
import { requireWaOrderAccess } from "../access";
import { saveWebAction } from "../robot-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Web · Servana Studio" };

export default async function KakServiWebPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, wholeMerchant, reach } = await requireWaOrderAccess(slug);
  const all = await listStoreWeb(getDb(), access.merchantId);
  const stores = reach ? all.filter((s) => reach.has(s.storeId)) : all;

  return (
    <>
      {!wholeMerchant && <PermissionNotice label="Ubah pengaturan Kak Servi (perlu akses ke semua cabang)" />}
      <section className="crm-card crm-section crm-rise" aria-labelledby="robot-web">
        <h2 id="robot-web">Chat di halaman pesan</h2>
        <p className="admin-muted">Cabang yang dinyalakan menampilkan tombol Kak Servi di halaman pesan tamu. Mati sampai Anda menyalakannya.</p>
        <p className="admin-muted">«Panggil staf» ada di kepala chat supaya tamu yang bingung selalu punya jalan ke staf. Tombol hanya tampil bila tamu memesan dari meja bernomor dan «Panggil pelayan» menyala di Cabang. Menyala sampai Anda mematikannya.</p>
        {stores.length === 0 ? (
          <p className="admin-muted">Belum ada cabang aktif.</p>
        ) : (
          <ActionForm action={saveWebAction.bind(null, slug)} className="summary-form" aria-label="Cabang yang memakai Kak Servi di web">
            {stores.map((store) => (
              <fieldset key={store.storeId} className="summary-form">
                <legend>{store.storeName}</legend>
                <label className="summary-switch">
                  <input type="checkbox" name="store" value={store.storeId} defaultChecked={store.webEnabled} disabled={!wholeMerchant} />
                  <span>Kak Servi di halaman pesan</span>
                </label>
                <label className="summary-switch">
                  <input type="checkbox" name="staff" value={store.storeId} defaultChecked={store.callStaffEnabled} disabled={!wholeMerchant} />
                  <span>Tombol «Panggil staf»</span>
                </label>
                {store.callStaffEnabled && store.tableCall !== "ready" && (
                  <p className="admin-muted" role="note">
                    Tombol belum tampil di meja: {store.tableCall === "service" ? "nyalakan «Panggil pelayan»" : store.tableCall === "mode" ? "pilih «QR di meja» untuk Makan di tempat dan nyalakan «Panggil pelayan»" : "nyalakan Makan di tempat dengan «QR di meja» dan «Panggil pelayan»"} di{" "}
                    <Link href={`/admin/m/${slug}/stores/${store.storeId}#channel`}>Cabang {store.storeName} &gt; Cara pesan</Link>.
                  </p>
                )}
              </fieldset>
            ))}
            {wholeMerchant && (
              <div className="reports-actions">
                <SubmitButton>Simpan</SubmitButton>
              </div>
            )}
          </ActionForm>
        )}
      </section>
    </>
  );
}
