import Link from "next/link";
import { CalendarClock, Link2, Star } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { FeaturedPicker } from "@/components/admin/FeaturedPicker";
import { HoursEditor } from "@/components/admin/HoursEditor";
import { formatIdr } from "@/lib/ordering/cart";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  FEATURED_MAX,
  PAIRING_SUGGEST_MAX,
  getFeatured,
  getSchedule,
  listPairingRules,
} from "@/server/menu/highlights";
import { crmDb } from "@/server/crm/db";
import { topSellingDishIds } from "@/server/crm/recommendations";
import { getMenuOverview } from "@/server/menu/service";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { DAY_NAMES, type HoursRange } from "@/server/stores/hours";
import {
  saveFeaturedAction,
  savePairingAction,
  saveScheduleAction,
} from "./actions";

export const metadata = { title: "Unggulan & jadwal · Servana Studio" };

function scheduleText(ranges: HoursRange[]): string {
  if (!ranges.length) return "Selalu ada";
  const byTime = new Map<string, number[]>();
  for (const r of ranges) {
    const key = `${r.open}–${r.close}`;
    byTime.set(key, [...(byTime.get(key) ?? []), r.day]);
  }
  return [...byTime.entries()]
    .map(([time, days]) =>
      days.length === 7
        ? `Setiap hari ${time}`
        : `${days.map((d) => DAY_NAMES[d - 1].slice(0, 3)).join(", ")} ${time}`,
    )
    .join(" · ");
}

export default async function HighlightsPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ toko?: string }>;
}) {
  const { merchant: slug } = await params;
  const { toko } = await searchParams;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "menu.read")) {
    return (
      <p className="admin-error">
        Akun Anda tidak punya izin melihat menu {access.merchantName}.
      </p>
    );
  }
  const canWrite = hasPermission(access, "menu.write");
  const db = getDb();
  const [menu, stores, restricted, pairings] = await Promise.all([
    getMenuOverview(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
    listPairingRules(db, access.merchantId),
  ]);
  // Staff limited to some stores work on one of their stores; everyone else starts with every store.
  const activeStores = stores.filter((s) => s.isActive);
  const store =
    activeStores.find((s) => s.id === toko) ??
    (restricted ? activeStores[0] : undefined);
  const storeId = store?.id ?? null;
  const canEditScope = canWrite && (storeId !== null || !restricted);
  const [featured, bestSellers] = await Promise.all([
    getFeatured(db, access.merchantId, storeId),
    topSellingDishIds(crmDb(db), access.merchantId, { storeId, limit: FEATURED_MAX }),
  ]);
  const schedules = await Promise.all(
    menu.categories.map((c) =>
      getSchedule(db, access.merchantId, { categoryId: c.id }, storeId),
    ),
  );
  const seen = new Set<string>();
  const dishes = menu.categories.flatMap((c) =>
    c.dishes
      .filter(
        (d) =>
          d.kind === "item" &&
          d.isActive &&
          !seen.has(d.id) &&
          (seen.add(d.id), true),
      )
      .map((d) => ({
        id: d.id,
        name: d.name,
        category: c.name,
        price: formatIdr(d.basePrice),
      })),
  );
  const base = `/admin/m/${slug}/menu/highlights`;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={`/admin/m/${slug}/menu`}>Menu</Link> /{" "}
        <span>Unggulan & jadwal</span>
      </nav>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Menu</p>
        <h1>Unggulan, pasangan dan jadwal</h1>
        <p>
          Atur item yang tampil paling depan, saran &ldquo;cocok dengan&rdquo;
          di keranjang, dan jam kategori tersedia.
        </p>
      </header>

      <nav className="studio-segments studio-scope" aria-label="Berlaku untuk">
        {!restricted && (
          <Link
            href={base}
            aria-current={storeId === null ? "page" : undefined}
          >
            <span>Semua toko</span>
          </Link>
        )}
        {activeStores.map((s) => (
          <Link
            key={s.id}
            href={`${base}?toko=${s.id}`}
            aria-current={storeId === s.id ? "page" : undefined}
          >
            <span>{s.name}</span>
          </Link>
        ))}
      </nav>

      <section className="studio-section" aria-labelledby="judul-unggulan">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Star size={20} />
          </span>
          <div>
            <h2 id="judul-unggulan">
              Rekomendasi (tampil di menu tamu) {store ? `di ${store.name}` : "semua toko"}
            </h2>
            <p>
              Tampil paling depan di Servana Order dan jadi saran pertama di
              keranjang. Paling banyak {FEATURED_MAX}. Tawaran saat keranjang
              berisi menu tertentu diatur di{" "}
              <Link href={`/admin/m/${slug}/saran-tambahan`}>Saran tambahan</Link>.
            </p>
          </div>
        </header>
        <FeaturedPicker
          key={`${storeId}:${featured.dishIds.join()}`}
          action={saveFeaturedAction.bind(null, slug)}
          storeId={storeId ?? ""}
          dishes={dishes}
          initial={featured.dishIds}
          inherited={featured.inherited}
          max={FEATURED_MAX}
          bestSellers={bestSellers}
          disabled={!canEditScope}
        />
      </section>

      <section className="studio-section" aria-labelledby="judul-pasangan">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Link2 size={20} />
          </span>
          <div>
            <h2 id="judul-pasangan">Cocok dengan</h2>
            <p>
              Buka satu kategori, lalu pilih sampai {PAIRING_SUGGEST_MAX}{" "}
              kategori yang ditawarkan saat item dari kategori itu ada di
              keranjang. Berlaku di semua toko.
            </p>
          </div>
        </header>
        {menu.categories.length < 2 ? (
          <p className="studio-empty">
            Butuh minimal dua kategori untuk memasangkan.
          </p>
        ) : (
          <ul className="studio-pairings">
            {menu.categories.map((category) => {
              const current =
                pairings.find((p) => p.whenCategoryId === category.id)
                  ?.suggestCategoryIds ?? [];
              const names = menu.categories
                .filter((c) => current.includes(c.id))
                .map((c) => c.name);
              return (
                <li key={category.id}>
                  <details className="studio-store-charges">
                    <summary>
                      <strong>{category.name}</strong>
                      <span
                        className={
                          names.length
                            ? "studio-pairing-summary"
                            : "admin-muted"
                        }
                      >
                        {names.length
                          ? `→ ${names.join(", ")}`
                          : "Belum dipasangkan"}
                      </span>
                    </summary>
                    <ActionForm
                      action={savePairingAction.bind(null, slug)}
                      className="admin-form studio-pairing"
                      aria-label={`Pasangan ${category.name}`}
                    >
                      <input
                        type="hidden"
                        name="whenCategoryId"
                        value={category.id}
                      />
                      <fieldset>
                        <legend className="admin-visually-hidden">
                          Tawarkan dari kategori (maksimal {PAIRING_SUGGEST_MAX}
                          )
                        </legend>
                        {menu.categories
                          .filter((other) => other.id !== category.id)
                          .map((other) => (
                            <label key={other.id} className="studio-check-chip">
                              <input
                                type="checkbox"
                                name="suggestCategoryIds"
                                value={other.id}
                                defaultChecked={current.includes(other.id)}
                                disabled={!canWrite || Boolean(restricted)}
                              />
                              <span>{other.name}</span>
                            </label>
                          ))}
                      </fieldset>
                      {canWrite && !restricted && (
                        <SubmitButton variant="quiet">Simpan</SubmitButton>
                      )}
                    </ActionForm>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="studio-section" aria-labelledby="judul-jadwal">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <CalendarClock size={20} />
          </span>
          <div>
            <h2 id="judul-jadwal">
              Jadwal kategori {store ? `di ${store.name}` : "semua toko"}
            </h2>
            <p>
              Kategori dengan jadwal hanya tampil di jam itu, misalnya sarapan
              sampai 11:00. Tanpa jadwal berarti selalu ada.
            </p>
          </div>
        </header>
        <div className="studio-schedule-list">
          {menu.categories.map((category, index) => {
            const schedule = schedules[index];
            return (
              <details
                key={category.id}
                className="studio-pay-store-card studio-store-charges"
              >
                <summary>
                  <strong>{category.name}</strong>
                  <span className="admin-muted">
                    {scheduleText(schedule.ranges)}
                    {schedule.inherited && schedule.ranges.length
                      ? " (semua toko)"
                      : ""}
                  </span>
                </summary>
                <HoursEditor
                  key={`${storeId}:${JSON.stringify(schedule.ranges)}`}
                  action={saveScheduleAction.bind(null, slug)}
                  fields={{ categoryId: category.id, storeId: storeId ?? "" }}
                  initial={schedule.ranges}
                  disabled={!canEditScope}
                  label={`Jadwal ${category.name}`}
                  emptyText="Tanpa jadwal: kategori ini selalu tampil."
                  saveLabel="Simpan jadwal"
                  resetLabel={
                    storeId && !schedule.inherited
                      ? "Pakai jadwal semua toko"
                      : undefined
                  }
                />
              </details>
            );
          })}
        </div>
      </section>
    </>
  );
}
