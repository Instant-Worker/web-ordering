import Link from "next/link";
import { redirect } from "next/navigation";
import { CalendarClock, ChevronRight } from "lucide-react";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listStores } from "@/server/stores/config";

export const metadata = { title: "Reservasi · Servana Studio" };

/**
 * "Reservasi" in the Hari ini group (#188). Reservations are set and listed per store, so one store
 * opens its own page and several are listed to pick from.
 */
export default async function ReservationsIndexPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat cabang {access.merchantName}.</p>;
  }
  const stores = (await listStores(getDb(), access.merchantId, access.membershipId)).filter((s) => s.isActive);
  const base = `/admin/m/${slug}/stores`;
  if (stores.length === 1) redirect(`${base}/${stores[0].id}/reservations`);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Hari ini</p>
        <h1>Reservasi</h1>
        <p>Reservasi diatur dan dilihat per cabang. Pilih cabangnya.</p>
      </header>
      {stores.length === 0 ? (
        <p className="studio-empty">Belum ada cabang aktif yang bisa Anda kelola.</p>
      ) : (
        <ul className="studio-list" aria-label="Cabang">
          {stores.map((store) => (
            <li key={store.id}>
              <Link href={`${base}/${store.id}/reservations`} className="studio-reservation-store">
                <span className="studio-icon-tile" aria-hidden="true">
                  <CalendarClock size={20} />
                </span>
                <span>
                  <strong>{store.name}</strong>
                  {store.address && <span className="admin-muted">{store.address}</span>}
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
