"use client";

export function PrintButton() {
  return (
    <button type="button" className="admin-button" onClick={() => window.print()}>
      Cetak semua QR
    </button>
  );
}
