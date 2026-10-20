"use client";

import Link from "next/link";
import { useParams } from "next/navigation";

/**
 * An item editor address whose item does not exist or belongs to another merchant: said in Studio's
 * words with the way back to the menu, not the guest's "ask staff for a new QR" page (#422).
 */
export default function DishNotFound() {
  const { merchant } = useParams<{ merchant: string }>();
  return (
    <section className="admin-panel" aria-labelledby="dish-not-found">
      <h1 id="dish-not-found">Item menu tidak ditemukan.</h1>
      <p className="admin-muted">Item ini mungkin sudah dihapus, atau alamatnya salah ketik.</p>
      <Link href={`/admin/m/${merchant}/menu`} className="admin-button">
        Kembali ke Menu
      </Link>
    </section>
  );
}
