import Link from "next/link";

/*
 * The page for an address that does not exist, in any service (#164: Next's own was in English). A guest
 * from a QR code is the usual visitor here, so it points to asking staff for a new code.
 */
export default function NotFound() {
  return (
    <main lang="id" style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: 24, background: "#faf7f2", color: "#1f1a17" }}>
      <div style={{ maxWidth: 360, textAlign: "center" }}>
        <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>Halaman tidak ditemukan</h1>
        <p style={{ margin: "0 0 20px", lineHeight: 1.5, color: "#5b524b" }}>
          Alamatnya mungkin salah ketik atau sudah tidak dipakai. Kalau Anda datang dari QR di meja atau kasir, minta QR terbaru ke staf.
        </p>
        <Link
          href="/"
          style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 20px", borderRadius: 999, background: "#1f1a17", color: "#fff", textDecoration: "none" }}
        >
          Ke beranda Servana
        </Link>
      </div>
    </main>
  );
}
