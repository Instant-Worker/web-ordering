import Link from "next/link";
import { getDb } from "@/server/db/client";
import { getKakServiChecks, type CheckItem } from "@/server/robot/check";
import { requireWaOrderAccess } from "../access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Periksa · Servana Studio" };

/** ROB-12: the setup list. It only reads; each row points to the page that changes the setting. */
export default async function KakServiCheckPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireWaOrderAccess(slug);
  let items: CheckItem[] | null = null;
  try {
    items = await getKakServiChecks(getDb(), access.merchantId, slug);
  } catch (error) {
    console.error("kak servi check failed", { merchantId: access.merchantId, error: error instanceof Error ? error.message : String(error) });
  }
  const required = items?.filter((i) => !i.optional) ?? [];
  const missing = required.filter((i) => !i.done);

  return (
    <section className="crm-card crm-section crm-rise kak-servi-check" aria-labelledby="robot-check" data-ready={items === null ? "error" : missing.length === 0 ? "all" : "some"}>
      <h2 id="robot-check">Periksa pengaturan</h2>
      <p className="admin-muted">
        Daftar ini hanya membaca dan tidak mengubah apa pun. Baris yang belum siap punya tautan ke halaman pengaturannya. Setelah memperbaiki, kembali ke sini untuk melihat hasilnya.
      </p>
      {items === null ? (
        <p role="alert">Daftar belum bisa dimuat. Muat ulang halaman ini. Bila masih gagal, hubungi tim Servana.</p>
      ) : (
        <>
          <p className="hasil-verdict" role="status">
            {missing.length === 0 ? "Semua siap. Tamu bisa memakai Kak Servi di cabang yang menyala." : `${required.length - missing.length} dari ${required.length} siap. Perbaiki dari atas ke bawah.`}
          </p>
          <ol className="order-wa-ready">
            {items.map((item) => (
              <li key={item.key} data-done={item.done}>
                <span className={`order-wa-status ${item.done ? "order-wa-status-ok" : "order-wa-status-wait"}`}>{item.done ? "Siap" : item.optional ? "Belum, opsional" : "Belum siap"}</span>
                <div>
                  <strong>{item.label}</strong>
                  <p className="admin-muted">{item.detail}</p>
                  <Link href={item.href}>{item.linkText}</Link>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
