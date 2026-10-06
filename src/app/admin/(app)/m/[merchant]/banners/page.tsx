import Link from "next/link";
import { CalendarRange, Clock, GalleryHorizontal, Link2, Pencil, Plus, Search, Store, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { describeBannerLink } from "@/lib/banners/link";
import { formatLocalMinute, zoneLabel, type BannerFilter } from "@/lib/banners/schedule";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { listBanners, listZoneProblems, type BannerSummary } from "@/server/banners/service";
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
  { value: "nonaktif", label: "Nonaktif" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];

/** Each row shows a chip for every filter it matches, so the chips and the counts never disagree. */
const FILTER_CHIP: Record<BannerFilter, { label: string; tone?: string }> = {
  aktif: { label: "Aktif", tone: "success" },
  terjadwal: { label: "Terjadwal", tone: "primary" },
  selesai: { label: "Selesai" },
  nonaktif: { label: "Nonaktif", tone: "warning" },
};

const matches = (banner: BannerSummary, filter: Filter) => filter === "semua" || banner.filters.includes(filter);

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
  const [banners, zoneProblems, stores, menu] = await Promise.all([
    listBanners(db, actor),
    listZoneProblems(db, actor),
    listStores(db, access.merchantId, access.membershipId),
    getMenuOverview(db, access.merchantId),
  ]);
  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const linkIndex = {
    categories: new Map(menu.categories.map((c) => [c.id, c.name])),
    dishes: new Map([...menu.categories.flatMap((c) => c.dishes), ...menu.uncategorized].map((d) => [d.id, { name: d.name, isActive: d.isActive }])),
  };

  const filter: Filter = FILTERS.some((f) => f.value === query.status) ? (query.status as Filter) : "semua";
  const q = (query.q ?? "").trim().slice(0, 80);
  const counts = Object.fromEntries(
    FILTERS.map((f) => [f.value, banners.filter((b) => matches(b, f.value)).length]),
  ) as Record<Filter, number>;
  const shown = banners
    .filter((b) => matches(b, filter))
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

      {zoneProblems.map((problem) => (
        <p key={problem.storeId} className="studio-notice" data-tone="warning" role="alert">
          <Clock size={18} aria-hidden="true" />
          <span>
            Zona waktu {problem.storeName} tersimpan sebagai &ldquo;{problem.timezone}&rdquo;, yang tidak dikenal. Jadwal banner di toko ini
            memakai Asia/Jakarta (WIB) sampai zona waktunya diperbaiki di <Link href={`/admin/m/${slug}/stores/${problem.storeId}`}>pengaturan toko</Link>.
          </span>
        </p>
      ))}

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
            const target = describeBannerLink(banner.link, linkIndex);
            return (
              <li key={banner.id} className="studio-card studio-banner-row" data-phase={banner.phase} data-active={banner.isActive}>
                {/* eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image. */}
                <img src={banner.imageUrl} alt="" className="studio-banner-thumb" loading="lazy" />
                <div className="studio-banner-body">
                  <div className="studio-banner-title">
                    <h2>{banner.name}</h2>
                    {banner.filters.map((f) => (
                      <span key={f} className="studio-chip" data-tone={FILTER_CHIP[f].tone}>
                        {FILTER_CHIP[f].label}
                      </span>
                    ))}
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
                      <li data-problem={Boolean(target.problem)}>
                        <Link2 size={15} aria-hidden="true" />
                        <span>
                          {target.text}
                          {target.problem && <strong className="studio-banner-problem">{target.problem}</strong>}
                        </span>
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
