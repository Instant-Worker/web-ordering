"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { MenuHeader } from "@/components/ordering/BrandHeader";
import { ItemSheet } from "@/components/ordering/ItemSheet";
import { DishRow } from "@/components/ordering/MenuExperience";
import { OrderPreviewProvider, useOrder } from "@/components/ordering/OrderProvider";
import { formatIdr } from "@/lib/ordering/cart";
import { applyDishForm, guestItem, sameDishDraft, type DishDraft } from "@/lib/menu/dish-preview";
import { defaultLocale, type Locale } from "@/lib/ordering/copy";
import type { GuestLook } from "@/server/brand/guest-look";
import type { MenuSnapshot, OrderingAvailability, TenantConfig } from "@/types/ordering";
import { PreviewShell, Segments, formEntries, guestStyle } from "./PreviewShell";

export type DishScreen = "sheet" | "list";
/** "card" is the menu row alone, small, for quick add. */
type PhoneScreen = DishScreen | "card";

export interface DishPreviewSetup {
  merchantSlug: string;
  look: GuestLook;
  /** The dish as saved, as the forms start. */
  draft: DishDraft;
}

const SCREENS: { value: DishScreen; label: string }[] = [
  { value: "sheet", label: "Saat dibuka" },
  { value: "list", label: "Di daftar menu" },
];

const LOCALES: { value: Locale; label: string }[] = [
  { value: "id", label: "Indonesia" },
  { value: "en", label: "English" },
];

const OPEN: OrderingAvailability = { mode: "order", open: true };
const noop = () => {};

function Screen({ screen }: { screen: PhoneScreen }) {
  // The provider's menu is already in the chosen language, as on Servana Order.
  const { menu } = useOrder();
  const item = menu.menuItems[0];
  if (screen === "card") return <DishRow menu={menu} menuItem={item} onOpen={noop} />;
  if (screen === "list") {
    return (
      <>
        <MenuHeader />
        <div className="studio-guest-list">
          <DishRow menu={menu} menuItem={item} onOpen={noop} />
        </div>
      </>
    );
  }
  return <ItemSheet menu={menu} item={item} onClose={noop} inline />;
}

/** The dish on the guest phone, drawn by Servana Order's own row and dish sheet under the merchant's brand. */
export function DishPhone({
  merchantSlug,
  look,
  draft,
  screen,
  locale,
}: {
  merchantSlug: string;
  look: GuestLook;
  draft: DishDraft;
  screen: PhoneScreen;
  locale: Locale;
}) {
  const tenant = useMemo<TenantConfig>(
    () => ({
      id: draft.merchantId,
      slug: merchantSlug,
      name: look.name,
      shortName: look.name,
      locationName: "",
      currency: "IDR",
      theme: look.theme,
      serviceModes: [],
      paymentChannels: [],
      preview: false,
      brand: { ...look.brand, coverUrl: null },
      guestPayment: {},
    }),
    [draft.merchantId, merchantSlug, look],
  );
  const menu = useMemo<MenuSnapshot>(
    () => ({
      id: "studio-dish-preview",
      tenantId: draft.merchantId,
      source: "DATABASE",
      categories: [],
      menuItems: [guestItem(draft)],
      featuredMenuItemIds: [],
      pairingRules: [],
    }),
    [draft],
  );
  const entry = useMemo(() => ({ storeId: "", storeCode: "", table: null }), []);

  return (
    <div className={screen === "card" ? "studio-guest-phone studio-guest-card" : "studio-guest-phone"} style={guestStyle(look)} data-inactive={!draft.isActive || undefined}>
      <div className="studio-guest-screen studio-guest-screen--dish" lang={locale}>
        <OrderPreviewProvider
          tenant={tenant}
          menu={menu}
          entry={entry}
          ordering={OPEN}
          locale={locale}
          onLocaleChange={noop}
          serviceMode={null}
          onServiceModeChange={noop}
        >
          <Screen screen={screen} />
        </OrderPreviewProvider>
      </div>
      {!draft.isActive ? <p className="studio-guest-inactive">Tidak tampil di menu</p> : null}
    </div>
  );
}

/** Notes for staff about what the phone cannot say by itself. */
export function dishNotes(draft: DishDraft): string[] {
  const notes: string[] = [];
  if (draft.price === null) notes.push("Harga belum terbaca. Isi angka rupiah, misalnya 25000 atau 25.000.");
  if (!guestItem(draft).available) notes.push("Ada grup wajib yang pilihannya kurang, jadi tamu melihat menu ini habis.");
  if (draft.isActive && !draft.photoUrl) notes.push("Tanpa foto, tamu melihat nama dan harga saja.");
  for (const group of draft.groups) {
    // Hidden from guests as the guest menu hides it (#364): a required choice below it cannot be filled.
    for (const option of group.options.filter((o) => o.isActive && o.below?.complete === false)) {
      notes.push(`${option.name} di grup ${group.name} tidak tampil untuk tamu: ada pilihan wajib di bawahnya yang belum bisa dipilih.`);
    }
    const other = group.options.filter((option) => option.storePriceMax !== undefined && option.isActive);
    if (other.length > 0) {
      const highest = Math.max(...other.map((option) => option.storePriceMax!));
      notes.push(
        `Di grup ${group.name}, harga ${other.map((option) => option.name).join(", ")} berbeda di cabang atau cara pesan tertentu (sampai +${formatIdr(highest)}). Pratinjau memakai harga dasar; harga per cabang ikut tersalin.`,
      );
    }
  }
  return notes;
}

/**
 * The full dish editor with the guest phone beside it. It reads the info, group and option forms
 * on every edit, so the phone shows unsaved changes; photos and new options show once saved.
 */
export function DishPreviewLayout({ setup, children }: { setup: DishPreviewSetup; children: ReactNode }) {
  const [draft, setDraft] = useState(setup.draft);
  const [screen, setScreen] = useState<DishScreen>("sheet");
  const [locale, setLocale] = useState<Locale>(defaultLocale);
  const readForms = useCallback(
    (forms: HTMLFormElement[]) => {
      const next = forms.reduce((current, form) => applyDishForm(current, formEntries(form)), setup.draft);
      setDraft((current) => (sameDishDraft(current, next) ? current : next));
    },
    [setup.draft],
  );

  return (
    <PreviewShell
      onRead={readForms}
      lead="Berubah saat Anda mengisi. Foto dan pilihan baru tampil setelah tersimpan."
      tabs={{ edit: "Ubah item", guest: "Lihat seperti tamu" }}
      notes={dishNotes(draft)}
      controls={
        <>
          <Segments label="Layar" name="preview-dish-screen" options={SCREENS} value={screen} onChange={setScreen} />
          <Segments label="Bahasa tamu" name="preview-dish-locale" options={LOCALES} value={locale} onChange={setLocale} />
        </>
      }
      phone={<DishPhone merchantSlug={setup.merchantSlug} look={setup.look} draft={draft} screen={screen} locale={locale} />}
    >
      {children}
    </PreviewShell>
  );
}
