import { ShieldAlert } from "lucide-react";

/**
 * #415: Studio menonaktifkan isian dan menyembunyikan tombol tanpa sepatah kata pun, padahal server
 * tetap menolak. Yang hilang hanya alasannya. Tanpa tombol "Minta akses": permintaan akses belum punya
 * tempat menyimpan, dan tombol yang menjawab "Tersimpan." tanpa menyimpan apa pun lebih buruk daripada
 * jalan buntu yang digantikannya.
 */
export function PermissionNotice({ label }: { label: string }) {
  return (
    <div className="studio-notice" data-tone="info" role="note">
      <ShieldAlert size={16} aria-hidden="true" />
      <span>Hanya bisa dilihat. Perlu izin &ldquo;{label}&rdquo; untuk mengubahnya. Minta pemilik toko memberi izin itu.</span>
    </div>
  );
}
