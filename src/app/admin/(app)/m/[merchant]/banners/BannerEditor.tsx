import type { CSSProperties } from "react";
import Link from "next/link";
import { BannerForm, type BannerFormValues } from "@/components/admin/BannerForm";
import { DEFAULT_BRAND_COLORS, DISPLAY_FONTS, brandCssVars, brandPalette } from "@/lib/brand/palette";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getBanner, listZoneProblems } from "@/server/banners/service";
import { resolveTimeZone } from "@/lib/banners/schedule";
import { getBrand } from "@/server/brand/brand";
import { getDb } from "@/server/db/client";
import { getMenuOverview } from "@/server/menu/service";
import { readTheme } from "@/server/order/menu";
import { getObjectStorage } from "@/server/storage/object-storage";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { saveBannerAction } from "./actions";

/** The create and edit screens: one form, loaded with the merchant's stores, menu and brand for the preview. */
export async function BannerEditor({ slug, bannerId }: { slug: string; bannerId: string | null }) {
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "menu.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat banner {access.merchantName}.</p>;
  }
  const db = getDb();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const [banner, zoneProblems, stores, reach, menu, brand, settings] = await Promise.all([
    bannerId ? getBanner(db, actor, bannerId) : Promise.resolve(null),
    listZoneProblems(db, actor),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
    getMenuOverview(db, access.merchantId),
    getBrand(db, access.merchantId),
    db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", access.merchantId).executeTakeFirst(),
  ]);
  const base = `/admin/m/${slug}/banners`;
  if (bannerId && !banner) {
    return (
      <p className="admin-error">
        Banner tidak ditemukan. <Link href={base}>Kembali ke daftar banner</Link>
      </p>
    );
  }
  const canWrite = hasPermission(access, "menu.write") && (banner ? banner.editable : true);
  const restricted = reach !== null;
  const activeStores = stores.filter((s) => s.isActive || banner?.storeIds.includes(s.id));
  const seen = new Set<string>();
  const categories = menu.categories.map((c) => ({
    id: c.id,
    name: c.name,
    dishes: c.dishes.filter((d) => d.kind === "item" && d.isActive && !seen.has(d.id) && (seen.add(d.id), true)).map((d) => ({ id: d.id, name: d.name })),
  }));
  const initial: BannerFormValues = banner
    ? {
        id: banner.id,
        name: banner.name,
        startsAt: banner.startsAt,
        endsAt: banner.endsAt ?? "",
        storeScope: banner.allStores ? "all" : "selected",
        storeIds: banner.storeIds,
        // A link whose target was deleted opens as "none", with the notice below saying so.
        link: banner.link?.id ? `${banner.link.kind}:${banner.link.id}` : "none",
        sortOrder: String(banner.sortOrder),
        isActive: banner.isActive,
        imageUrl: banner.imageUrl,
      }
    : {
        id: null,
        name: "",
        startsAt: "",
        endsAt: "",
        // Staff limited to some stores can only aim a banner at their own.
        storeScope: restricted ? "selected" : "all",
        storeIds: restricted && activeStores.length === 1 ? [activeStores[0].id] : [],
        link: "none",
        sortOrder: "0",
        isActive: true,
        imageUrl: null,
      };
  // The same colours as the guest menu: a merchant that never saved a brand keeps its older theme colours.
  const theme = readTheme(settings?.extra);
  const palette = brand?.stored ? brand.palette : brandPalette({ primary: theme.primary, secondary: DEFAULT_BRAND_COLORS.secondary, accent: theme.accent });
  const previewStyle = {
    ...brandCssVars(palette),
    "--preview-font": `var(${DISPLAY_FONTS[brand?.displayFont ?? "classic"].cssVar})`,
  } as CSSProperties;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={base}>Banner promo</Link> / <span>{banner ? banner.name : "Banner baru"}</span>
      </nav>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Promo</p>
        <h1>{banner ? `Ubah ${banner.name}` : "Buat banner"}</h1>
        <p>Banner tampil bergantian di atas menu tamu selama jadwalnya, hanya di toko yang dipilih.</p>
      </header>
      {banner?.link && !banner.link.id && (
        <p className="studio-notice" data-tone="warning">
          {banner.link.kind === "dish" ? "Item" : "Kategori"} tujuan banner ini sudah dihapus, jadi tamu melihat gambarnya tanpa tautan. Pilih
          tujuan baru di bawah, atau simpan dengan &ldquo;Tidak membuka apa pun&rdquo;.
        </p>
      )}
      {zoneProblems.map((problem) => (
        <p key={problem.storeId} className="studio-notice" data-tone="warning" role="alert">
          Zona waktu {problem.storeName} tersimpan sebagai &ldquo;{problem.timezone}&rdquo;, yang tidak dikenal. Jadwal banner di toko ini memakai
          Asia/Jakarta (WIB) sampai zona waktunya diperbaiki di <Link href={`/admin/m/${slug}/stores/${problem.storeId}`}>pengaturan toko</Link>.
        </p>
      ))}
      {banner && !banner.editable && (
        <p className="studio-notice" data-tone="warning">
          Banner ini juga tampil di toko lain, jadi hanya bisa diubah oleh akun yang mengelola semua toko.
        </p>
      )}
      <BannerForm
        action={saveBannerAction.bind(null, slug)}
        cancelHref={base}
        initial={initial}
        stores={activeStores.map((s) => ({ id: s.id, name: s.name, timeZone: resolveTimeZone(s.timezone).timeZone, coverUrl: s.coverUrl }))}
        categories={categories}
        restricted={restricted}
        uploads={getObjectStorage() !== null}
        disabled={!canWrite}
        preview={{ name: brand?.name ?? access.merchantName, markUrl: brand?.markUrl ?? brand?.logoUrl ?? null, tagline: brand?.tagline ?? null, style: previewStyle }}
      />
    </>
  );
}
