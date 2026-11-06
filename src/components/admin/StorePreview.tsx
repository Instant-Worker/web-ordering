"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { MenuHeader } from "@/components/ordering/BrandHeader";
import { LanguageToggle, PaymentIntro, StoreNotice } from "@/components/ordering/OrderControls";
import { OrderPreviewProvider, useOrder } from "@/components/ordering/OrderProvider";
import { formatIdr } from "@/lib/ordering/cart";
import { defaultLocale, type Locale } from "@/lib/ordering/copy";
import { noPaymentFix } from "@/lib/stores/owner-words";
import {
  applyFormToDraft,
  guestPreview,
  sameDraft,
  type GuestPreviewModel,
  type PreviewChannel,
  type PreviewEntry,
  type PreviewStatus,
  type StoreDraft,
} from "@/lib/stores/guest-preview";
import type { GuestLook } from "@/server/brand/guest-look";
import type { MenuSnapshot, ServiceMode, TenantConfig } from "@/types/ordering";
import { PreviewShell, Segments, formEntries, guestStyle } from "./PreviewShell";

export type PreviewScreen = "menu" | "checkout";

export interface StorePreviewSetup {
  merchantId: string;
  merchantSlug: string;
  look: GuestLook;
  storeId: string;
  storeCode: string;
  coverUrl: string | null;
  /** The saved store, as the forms start. */
  draft: StoreDraft;
  /** What the store follows when its settings row inherits from the merchant. */
  inherited: { web_ordering_mode: unknown };
  /** The store's state now: open, paused or closed and why. */
  status: PreviewStatus;
  /** Whether the gateway takes payments and the store's till takes money, as the guest page reads them (#201). */
  gatewayOn: boolean;
  tillOn: boolean;
}

const ENTRIES: { value: PreviewEntry; label: string }[] = [
  { value: "link", label: "Link toko" },
  { value: "table", label: "QR meja" },
  { value: "takeaway", label: "Link bawa pulang" },
];

const STATUSES: { value: PreviewStatus; label: string }[] = [
  { value: "open", label: "Buka" },
  { value: "paused", label: "Dijeda" },
  { value: "closed_day", label: "Libur" },
  { value: "outside_hours", label: "Di luar jam" },
];

const SCREENS: { value: PreviewScreen; label: string }[] = [
  { value: "menu", label: "Menu" },
  { value: "checkout", label: "Pembayaran" },
];

const ENTRY_NAMES: Record<PreviewEntry, string> = { link: "link toko", table: "QR meja", takeaway: "link bawa pulang" };
const CHANNEL_LABELS: Record<PreviewChannel, string> = { dine_in: "Makan di tempat", takeaway: "Bawa pulang" };
const MODE_NAMES: Record<ServiceMode, string> = { DINE_IN: "makan di tempat", TAKEAWAY: "bawa pulang" };

/** Sentences for staff about what the phone cannot show by itself. */
export function previewNotes(model: GuestPreviewModel): string[] {
  const notes: string[] = [];
  if (!model.storeActive) notes.push("Toko nonaktif: tamu tidak bisa membuka toko ini dari link mana pun.");
  for (const problem of model.problems) {
    notes.push(`${CHANNEL_LABELS[problem.channel]} tidak bisa disimpan seperti ini: ${problem.message} Preview tidak menampilkan cara bayarnya.`);
  }
  if (model.fallback === "no_table_qr") {
    notes.push("Toko ini menerima makan di tempat lewat QR di kasir, jadi tidak ada QR meja. Tamu dibawa ke link toko.");
  } else if (model.fallback === "channel_off") {
    notes.push(`${ENTRY_NAMES[model.entry][0].toUpperCase()}${ENTRY_NAMES[model.entry].slice(1)} tidak bisa dipakai karena cara pesannya mati. Tamu dibawa ke link toko.`);
  }
  if (model.block === "no_payment") {
    notes.push(`Tamu belum bisa memesan: belum ada cara bayar yang aktif. ${noPaymentFix(model.gatewayHelps)}`);
  }
  if (model.serviceModes.length === 0) notes.push("Tidak ada cara pesan yang bisa dipakai lewat link ini, jadi tamu hanya melihat menu.");
  else if (model.serviceModes.length > 1) notes.push(`Tamu bisa memilih ${model.serviceModes.map((mode) => MODE_NAMES[mode]).join(" atau ")} lewat tombol di bawah nama toko.`);
  if (model.minOrderAmount === null) notes.push("Minimal pesanan belum terbaca. Isi angka rupiah tanpa koma.");
  else if (model.minOrderAmount > 0 && model.payment && model.ordering.mode === "order") {
    notes.push(`Pesanan di bawah ${formatIdr(model.minOrderAmount)} ditolak saat dikirim dengan pesan “Belum mencapai minimal pesanan.”`);
  }
  return notes;
}

/** Grey rows where the store's dishes go, so the preview never shows a dish or price the merchant did not set. */
function MenuPlaceholder() {
  return (
    <div className="studio-guest-dishes" aria-hidden="true">
      {[0, 1, 2].map((row) => (
        <span key={row} className="studio-guest-dish">
          <span />
          <span />
          <span />
        </span>
      ))}
    </div>
  );
}

function PreviewCheckout() {
  const { tenant, cart, copy, orderingBlock } = useOrder();
  const mode = cart.serviceMode ?? tenant.serviceModes[0];
  const payment = mode ? tenant.guestPayment?.[mode] : undefined;
  return (
    <div className="studio-guest-checkout">
      <header className="page-header">
        <span className="icon-button icon-button--plain" aria-hidden="true">
          <ArrowLeft size={22} />
        </span>
        <h1>{copy.checkoutTitle}</h1>
        <LanguageToggle />
      </header>
      {payment ? (
        <section className="checkout-section" aria-labelledby="payment-method-heading">
          <PaymentIntro payment={payment} />
        </section>
      ) : null}
      <StoreNotice compact />
      <div className="payment-dock">
        <div>
          <span>{copy.total}</span>
          <strong>…</strong>
        </div>
        <span className="primary-button" data-disabled={Boolean(orderingBlock) || undefined}>
          {payment === "online" ? copy.payWithTotal("…") : copy.sendOrder}
        </span>
      </div>
    </div>
  );
}

/**
 * The Servana Order screen for the previewed store, built from the real guest components (header,
 * store notice, language toggle, service chip, pay-mode intro) under a read-only Order context.
 */
export function GuestPhone({
  model,
  setup,
  screen,
  locale,
  onLocaleChange,
  onServiceModeChange,
}: {
  model: GuestPreviewModel;
  setup: Pick<StorePreviewSetup, "merchantId" | "merchantSlug" | "look" | "storeId" | "storeCode" | "coverUrl">;
  screen: PreviewScreen;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onServiceModeChange: (mode: ServiceMode) => void;
}) {
  const { look } = setup;
  const tenant = useMemo<TenantConfig>(
    () => ({
      id: setup.merchantId,
      slug: setup.merchantSlug,
      name: look.name,
      shortName: look.name,
      locationName: model.storeName,
      currency: "IDR",
      theme: look.theme,
      serviceModes: model.serviceModes,
      paymentChannels: [],
      preview: false,
      brand: { ...look.brand, coverUrl: setup.coverUrl },
      guestPayment: model.serviceMode && model.payment ? { [model.serviceMode]: model.payment } : {},
    }),
    [setup.merchantId, setup.merchantSlug, setup.coverUrl, look, model.storeName, model.serviceModes, model.serviceMode, model.payment],
  );
  const menu = useMemo<MenuSnapshot>(
    () => ({ id: "studio-preview", tenantId: setup.merchantId, source: "DATABASE", categories: [], menuItems: [], featuredMenuItemIds: [], pairingRules: [] }),
    [setup.merchantId],
  );
  const entry = useMemo(() => ({ storeId: setup.storeId, storeCode: setup.storeCode, table: null }), [setup.storeId, setup.storeCode]);
  const style = guestStyle(look);
  const showCheckout = screen === "checkout" && model.payment !== null;

  return (
    <div className="studio-guest-phone" style={style} data-inactive={!model.storeActive || undefined}>
      <div className="studio-guest-screen" lang={locale}>
        <OrderPreviewProvider
          tenant={tenant}
          menu={menu}
          entry={entry}
          ordering={model.ordering}
          locale={locale}
          onLocaleChange={onLocaleChange}
          serviceMode={model.serviceMode}
          onServiceModeChange={onServiceModeChange}
        >
          {showCheckout ? (
            <PreviewCheckout />
          ) : (
            <>
              <MenuHeader />
              <StoreNotice />
              <MenuPlaceholder />
            </>
          )}
        </OrderPreviewProvider>
      </div>
      {!model.storeActive ? <p className="studio-guest-inactive">Toko nonaktif</p> : null}
    </div>
  );
}

/**
 * The store page with a live preview of Servana Order beside it. It reads the page's forms on every
 * edit, so the preview follows what staff type before they save. On a desktop the preview is a sticky
 * column; on a phone "Lihat preview" opens it as a sheet.
 */
export function StorePreviewLayout({ setup, children }: { setup: StorePreviewSetup | null; children: ReactNode }) {
  return setup ? <PreviewLayout setup={setup}>{children}</PreviewLayout> : <>{children}</>;
}

function PreviewLayout({ setup, children }: { setup: StorePreviewSetup; children: ReactNode }) {
  const [draft, setDraft] = useState(setup.draft);
  // Start where most guests come in: the table QR when dine in runs on table QRs, else the store link.
  const [entry, setEntry] = useState<PreviewEntry>(() =>
    setup.draft.channels.dine_in.isEnabled && setup.draft.channels.dine_in.dineInMode === "table_qr" ? "table" : "link",
  );
  const [status, setStatus] = useState<PreviewStatus>(setup.status);
  // The saved status changes after a save (e.g. "Hapus semua jam" makes the branch always open): follow it,
  // but leave the staff's own pick alone while the saved status stays the same.
  const [savedStatus, setSavedStatus] = useState(setup.status);
  if (savedStatus !== setup.status) {
    setSavedStatus(setup.status);
    setStatus(setup.status);
  }
  const [serviceMode, setServiceMode] = useState<ServiceMode | null>(null);
  const [screen, setScreen] = useState<PreviewScreen>("menu");
  const [locale, setLocale] = useState<Locale>(defaultLocale);

  const readForms = useCallback(
    (forms: HTMLFormElement[]) => {
      let next = setup.draft;
      for (const form of forms) next = applyFormToDraft(next, new Map(formEntries(form)), setup.inherited);
      setDraft((current) => (sameDraft(current, next) ? current : next));
    },
    [setup.draft, setup.inherited],
  );

  const model = guestPreview(draft, { entry, status, serviceMode, gatewayOn: setup.gatewayOn, tillOn: setup.tillOn });

  return (
    <PreviewShell
      onRead={readForms}
      lead="Berubah saat Anda mengisi, sebelum disimpan. Kotak abu-abu menggantikan item toko."
      notes={previewNotes(model)}
      controls={
        <>
          <Segments
            label="Tamu datang lewat"
            name="preview-entry"
            options={ENTRIES}
            value={entry === "table" && !model.tableQrOffered ? "link" : entry}
            onChange={setEntry}
            disabled={(value) => value === "table" && !model.tableQrOffered}
          />
          <Segments label="Status toko" name="preview-status" options={STATUSES} value={status} onChange={setStatus} />
          <Segments
            label="Layar"
            name="preview-screen"
            options={SCREENS}
            value={model.payment ? screen : "menu"}
            onChange={setScreen}
            disabled={(value) => value === "checkout" && !model.payment}
          />
        </>
      }
      phone={
        <GuestPhone
          model={model}
          setup={setup}
          screen={screen}
          locale={locale}
          onLocaleChange={setLocale}
          onServiceModeChange={setServiceMode}
        />
      }
    >
      {children}
    </PreviewShell>
  );
}
