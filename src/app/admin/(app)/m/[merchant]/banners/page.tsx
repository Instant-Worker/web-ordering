import Link from "next/link";
import { CalendarRange, GalleryHorizontal, Link2, Pencil, Plus, Search, Store, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { formatLocalMinute, zoneLabel } from "@/lib/banners/schedule";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { listBanners, type BannerStatus, type BannerSummary } from "@/server/banners/service";
import { getDb } from "@/server/db/client";
import { getMenuOverview } from "@/server/menu/service";
import { listStores } from "@/server/stores/config";
import { deleteBannerAction } from "./actions";

export const metadata = { title: "Banner promo · Servana Studio" };

const FILTERS = [
  { value: "semua", label: "Semua" },
  { value: "aktif", label: "Aktif" },
  { value: "terjadwal", label: "Terjadwal" },
  { value: "selesai", label: "Selesai" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];
const FILTER_STATUS: Record<Exclude<Filter, "semua">, BannerStatus> = { aktif: "active", terjadwal: "scheduled", selesai: "ended" };

const STATUS_LABEL: Record<BannerStatus, { label: string; tone: string }> = {
  active: { label: "Aktif", tone: "success" },
  scheduled: { label: "Terjadwal", tone: "primary" },
  ended: { label: "Selesai", tone: "neutral" },
  off: { label: "Nonaktif", tone: "warning" },
};

function scheduleText(banner: BannerSummary) {
  const zone = banner.timeZone ? ` ${zoneLabel(banner.timeZone)}` : " (waktu tiap toko)";
  return `${formatLocalMinute(banner.startsAt)} – ${banner.endsAt ? formatLocalMinute(banner.endsAt) : "tanpa batas"}${zone}`;
}

export default async function BannersPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "menu.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat banner {access.merchantName}.</p>;
  }
  const canWrite = hasPermission(access, "menu.write");
  const db = getDb();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const [banners, stores, menu] = await Promise.all([
    listBanners(db, actor),
    listStores(db, access.merchantId, access.membershipId),
    getMenuOverview(db, access.merchantId),
  ]);
  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const categoryName = new Map(menu.categories.map((c) => [c.id, c.name]));
  const dishName = new Map(menu.categories.flatMap((c) => c.dishes).map((d) => [d.id, d.name]));

  const filter: Filter = FILTERS.some((f) => f.value === query.status) ? (query.status as Filter) : "semua";
  const q = (query.q ?? "").trim().slice(0, 80);
  const counts = Object.fromEntries(
    FILTERS.map((f) => [f.value, f.value === "semua" ? banners.length : banners.filter((b) => b.status === FILTER_STATUS[f.value]).length]),
  ) as Record<Filter, number>;
  const shown = banners
    .filter((b) => filter === "semua" || b.status === FILTER_STATUS[filter])
    .filter((b) => !q || b.name.toLocaleLowerCase("id").includes(q.toLocaleLowerCase("id")));
  const base = `/admin/m/${slug}/banners`;
  const href = (status: Filter) => {
    const search = new URLSearchParams();
    if (status !== "semua") search.set("status", status);
    if (q) search.set("q", q);
    const text = search.toString();
    return text ? `${base}?${text}` : base;
  };

  return (
    <>
      <header className="studio-page-head studio-banner-head">
        <div>
          <p className="studio-eyebrow">Promo</p>
          <h1>Banner promo</h1>
          <p>Gambar yang bergantian di atas menu tamu. Tamu hanya melihat banner yang aktif, sedang dalam jadwal, dan dipasang di toko mereka.</p>
        </div>
        {canWrite && (
          <Link href={`${base}/baru`} className="admin-button">
            <Plus size={16} aria-hidden="true" /> Buat banner
          </Link>
        )}
      </header>

      <div className="studio-banner-toolbar">
        <nav className="studio-segments studio-scope" aria-label="Saring status banner">
          {FILTERS.map((f) => (
            <Link key={f.value} href={href(f.value)} aria-current={filter === f.value ? "page" : undefined}>
              <span>
                {f.label} <small className="studio-banner-count">{counts[f.value]}</small>
              </span>
            </Link>
          ))}
        </nav>
        <form className="studio-banner-search" role="search" aria-label="Cari banner">
          {filter !== "semua" && <input type="hidden" name="status" value={filter} />}
          <label>
            <Search size={16} aria-hidden="true" />
            <span className="admin-visually-hidden">Cari nama banner</span>
            <input type="search" name="q" defaultValue={q} placeholder="Cari nama banner" maxLength={80} />
          </label>
          <button type="submit" className="admin-button admin-button-quiet">
            Cari
          </button>
        </form>
      </div>

      {shown.length === 0 ? (
        <div className="studio-empty">
          <GalleryHorizontal size={24} aria-hidden="true" />
          <p>
            {banners.length === 0
              ? "Belum ada banner. Banner pertama tampil di atas menu tamu begitu jadwalnya mulai."
              : q
                ? `Tidak ada banner bernama "${q}" di daftar ini.`
                : "Tidak ada banner dengan status ini."}
          </p>
          {banners.length === 0 && canWrite && (
            <Link href={`${base}/baru`} className="admin-button">
              <Plus size={16} aria-hidden="true" /> Buat banner
            </Link>
          )}
        </div>
      ) : (
        <ul className="studio-banner-list" aria-label={`${shown.length} banner`}>
          {shown.map((banner) => {
            const status = STATUS_LABEL[banner.status];
            const target = banner.link
              ? banner.link.kind === "dish"
                ? `Dish: ${dishName.get(banner.link.id) ?? "dish yang dihapus"}`
                : `Kategori: ${categoryName.get(banner.link.id) ?? "kategori yang dihapus"}`
              : null;
            return (
              <li key={banner.id} className="studio-card studio-banner-row" data-status={banner.status}>
                {/* eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image. */}
                <img src={banner.imageUrl} alt="" className="studio-banner-thumb" loading="lazy" />
                <div className="studio-banner-body">
                  <div className="studio-banner-title">
                    <h2>{banner.name}</h2>
                    <span className="studio-chip" data-tone={status.tone}>
                      {status.label}
                    </span>
                  </div>
                  <ul className="studio-banner-facts">
                    <li>
                      <CalendarRange size={15} aria-hidden="true" />
                      {scheduleText(banner)}
                    </li>
                    <li>
                      <Store size={15} aria-hidden="true" />
                      {banner.allStores ? "Semua toko" : banner.storeIds.map((id) => storeName.get(id) ?? "Toko lain").join(", ")}
                    </li>
                    {target && (
                      <li>
                        <Link2 size={15} aria-hidden="true" />
                        {target}
                      </li>
                    )}
                  </ul>
                </div>
                {canWrite && banner.editable && (
                  <div className="studio-banner-actions">
                    <Link href={`${base}/${banner.id}`} className="admin-button admin-button-quiet" aria-label={`Ubah ${banner.name}`}>
                      <Pencil size={16} aria-hidden="true" /> Ubah
                    </Link>
                    <ActionForm
                      action={deleteBannerAction.bind(null, slug)}
                      confirm={`Hapus banner "${banner.name}"? Gambarnya ikut dihapus.`}
                      announceSaved={false}
                      aria-label={`Hapus ${banner.name}`}
                    >
                      <input type="hidden" name="id" value={banner.id} />
                      <SubmitButton variant="danger" aria-label={`Hapus ${banner.name}`}>
                        <Trash2 size={16} aria-hidden="true" /> Hapus
                      </SubmitButton>
                    </ActionForm>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
