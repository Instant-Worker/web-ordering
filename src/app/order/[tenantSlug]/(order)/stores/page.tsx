import { notFound, redirect } from "next/navigation";
import { BrandBackLink, BrandPicker, BrandScope } from "@/components/ordering/BrandPicker";
import { StaleTableQr } from "@/components/ordering/StaleTableQr";
import { StorePicker } from "@/components/ordering/StorePicker";
import { getDb } from "@/server/db/client";
import { brandKey, guestBrandChoice, guestBrandStyle, loadGuestBrands } from "@/server/order/brand-choice";
import { getOrderPage } from "@/server/order/page-data";
import { listGuestStores } from "@/server/order/stores";

export default async function StoresPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>;
  searchParams: Promise<{ brand?: string | string[]; chat?: string | string[] }>;
}) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  if (!page) notFound();
  // Picking a store here would turn a dead table QR into a walk-in order (#647).
  if (page.staleTable) return <StaleTableQr />;
  // Only a merchant with more than one store open to guests has a store to pick (the demo menu has one);
  // with one left, say after a store closed while the guest had the menu open, the menu is the answer.
  if (!page.entry.canSwitchStore) redirect(`/order/${encodeURIComponent(tenantSlug)}/menu`);
  const db = getDb();
  const [stores, { brands, baseTheme }] = await Promise.all([listGuestStores(db, page.tenant.id), loadGuestBrands(db, page.tenant.id, page.look)]);
  const currentCode = page.needsStoreChoice || page.staleChoice ? null : page.entry.storeCode;
  const choice = guestBrandChoice(brands, stores, baseTheme);
  // One brand taking orders, as every merchant before ADR-049: the store picker as it always was.
  const query = await searchParams;
  const chat = query.chat === "1";
  if (!choice.length) return <StorePicker stores={stores} currentCode={currentCode} chat={chat} />;

  const requested = query.brand;
  const picked = typeof requested === "string" ? choice.find((option) => option.key === requested) : undefined;
  if (!picked) {
    const main = brands[0];
    const current = stores.find((store) => store.code === currentCode);
    return (
      <BrandScope look={{ style: guestBrandStyle(main, baseTheme) }}>
        <BrandPicker
          brands={choice}
          merchant={{ name: main.name, markUrl: main.markUrl ?? main.logoUrl }}
          currentKey={current ? brandKey(current.brandId) : null}
          unknownBrand={requested !== undefined}
        />
      </BrandScope>
    );
  }
  return (
    <BrandScope look={picked}>
      <BrandBackLink />
      <StorePicker
        stores={stores.filter((store) => store.brandId === picked.brandId)}
        currentCode={currentCode}
        chat={chat}
        look={{ name: picked.name, markUrl: picked.markUrl }}
      />
    </BrandScope>
  );
}
