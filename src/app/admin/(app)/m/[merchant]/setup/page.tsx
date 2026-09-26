import Link from "next/link";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getSetupProgress } from "@/server/onboarding/service";

export const metadata = { title: "Mulai · Servana Studio" };

const CHANNEL_LABELS: Record<string, string> = {
  dine_in: "makan di tempat (QR meja)",
  takeaway: "bawa pulang",
  delivery: "antar",
};

export default async function SetupPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const progress = await getSetupProgress(getDb(), access.merchantId);
  const menuDone = progress.dishCount > 0;
  const canWriteMenu = hasPermission(access, "menu.write");

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> / <span>{access.merchantName}</span>
      </nav>
      <h1>Siapkan {access.merchantName}</h1>
      <p className="admin-muted">Tiga langkah sampai tamu bisa memesan. Pengaturan lain bisa diubah kapan saja.</p>

      <ol className="admin-steps">
        <li className="admin-step" data-done="true">
          <h2>Akun dan toko</h2>
          {progress.stores.map((store) => (
            <p key={store.name} className="admin-muted">
              {store.name}: {store.channels.map((c) => CHANNEL_LABELS[c] ?? c).join(", ") || "belum ada channel"}. Pembayaran
              QRIS aktif setelah payment gateway tersambung.
            </p>
          ))}
          <p className="admin-step-state">Selesai</p>
        </li>

        <li className="admin-step" data-done={menuDone}>
          <h2>Menu</h2>
          <p className="admin-muted">
            {menuDone ? `${progress.dishCount} dish sudah masuk.` : "Tambahkan dish yang dijual, lengkap dengan harga."}
          </p>
          {canWriteMenu && (
            <Link href={`/admin/m/${slug}/menu`} className={menuDone ? "admin-link" : "admin-button admin-button-link"}>
              {menuDone ? "Lihat menu" : "Masukkan menu"}
            </Link>
          )}
          {menuDone && <p className="admin-step-state">Selesai</p>}
        </li>

        <li className="admin-step" data-done="false">
          <h2>QR untuk meja dan bawa pulang</h2>
          <p className="admin-muted">Cetak QR dan tempel di meja atau kasir. Halaman cetak QR sedang dibuat.</p>
        </li>
      </ol>
    </>
  );
}
