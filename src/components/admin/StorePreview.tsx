"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, Eye, X } from "lucide-react";
import { MenuHeader } from "@/components/ordering/BrandHeader";
import { LanguageToggle, PaymentIntro, StoreNotice } from "@/components/ordering/OrderControls";
import { OrderPreviewProvider, useOrder } from "@/components/ordering/OrderProvider";
import { motionDuration, prefersReducedMotion } from "@/lib/motion";
import { formatIdr } from "@/lib/ordering/cart";
import { defaultLocale, type Locale } from "@/lib/ordering/copy";
import {
  applyFormToDraft,
  guestPreview,
  sameDraft,
  type FormValues,
  type GuestPreviewModel,
  type PreviewChannel,
  type PreviewEntry,
  type PreviewStatus,
  type StoreDraft,
} from "@/lib/stores/guest-preview";
import type { GuestLook } from "@/server/brand/guest-look";
import type { MenuSnapshot, ServiceMode, TenantConfig } from "@/types/ordering";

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

/** A form's values as it would submit them, disabled fields included so read-only staff still get a preview. */
function formValues(form: HTMLFormElement): FormValues {
  const values = new Map<string, string>();
  for (const element of Array.from(form.elements)) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) continue;
    if (!element.name) continue;
    if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio") && !element.checked) continue;
    if (element instanceof HTMLInputElement && (element.type === "submit" || element.type === "button")) continue;
    values.set(element.name, element.value);
  }
  return values;
}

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
    notes.push(`${ENTRY_NAMES[model.entry][0].toUpperCase()}${ENTRY_NAMES[model.entry].slice(1)} tidak bisa dipakai karena channel-nya mati. Tamu dibawa ke link toko.`);
  }
  if (model.serviceModes.length === 0) notes.push("Tidak ada channel yang bisa dipesan lewat link ini, jadi tamu hanya melihat menu.");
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
  const style = {
    "--tenant-primary": look.theme.primary,
    "--tenant-primary-strong": look.theme.primaryStrong,
    "--tenant-accent": look.theme.accent,
    "--tenant-canvas": look.theme.canvas,
    "--tenant-surface": look.theme.surface,
    "--tenant-ink": look.theme.ink,
    "--tenant-muted-ink": look.theme.mutedInk,
    ...look.brand.cssVars,
  } as CSSProperties;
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

function Segments<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  name: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: (value: T) => boolean;
}) {
  return (
    <fieldset className="studio-preview-control">
      <legend>{label}</legend>
      <div className="studio-segments">
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled?.(option.value)}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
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
  const mainRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState(setup.draft);
  // Start where most guests come in: the table QR when dine in runs on table QRs, else the store link.
  const [entry, setEntry] = useState<PreviewEntry>(() =>
    setup.draft.channels.dine_in.isEnabled && setup.draft.channels.dine_in.dineInMode === "table_qr" ? "table" : "link",
  );
  const [status, setStatus] = useState<PreviewStatus>(setup.status);
  const [serviceMode, setServiceMode] = useState<ServiceMode | null>(null);
  const [screen, setScreen] = useState<PreviewScreen>("menu");
  const [locale, setLocale] = useState<Locale>(defaultLocale);
  const [sheet, setSheet] = useState<"closed" | "open" | "closing">("closed");

  // One read per frame however many input, change and click events arrive in it.
  const frameRef = useRef<number | null>(null);
  const readForms = useCallback(() => {
    frameRef.current = null;
    let next = setup.draft;
    for (const form of Array.from(mainRef.current?.querySelectorAll("form") ?? [])) {
      next = applyFormToDraft(next, formValues(form), setup.inherited);
    }
    setDraft((current) => (sameDraft(current, next) ? current : next));
  }, [setup.draft, setup.inherited]);

  // A click can change a form without an input event (a setting switched back to the default).
  const scheduleRead = useCallback(() => {
    if (frameRef.current === null) frameRef.current = requestAnimationFrame(readForms);
  }, [readForms]);

  // After a save the server sends the saved store again; read the forms as they now stand.
  useEffect(() => {
    scheduleRead();
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [scheduleRead]);

  const model = guestPreview(draft, { entry, status, serviceMode });
  const notes = previewNotes(model);

  const close = useCallback(() => {
    if (prefersReducedMotion()) {
      setSheet("closed");
      return;
    }
    setSheet("closing");
    window.setTimeout(() => setSheet("closed"), motionDuration.base);
  }, []);

  // The sheet holds focus while open, closes on Escape wherever focus is, and gives focus back to the button.
  useEffect(() => {
    if (sheet !== "open") return;
    const node = sheetRef.current;
    const opener = openerRef.current;
    const focusables = () =>
      Array.from(node?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? []).filter(
        (element) => element.offsetParent !== null,
      );
    node?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Focus that lands outside the sheet (a click on the page behind, a script) is brought back.
    const onFocusIn = (event: FocusEvent) => {
      if (node && event.target instanceof Node && !node.contains(event.target)) focusables()[0]?.focus();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      } else if (event.key === "Tab") {
        const list = focusables();
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [sheet, close]);

  // Widening the window past the phone layout turns the sheet back into a column.
  useEffect(() => {
    if (sheet === "closed") return;
    const query = window.matchMedia("(min-width: 1280px)");
    const onChange = () => query.matches && setSheet("closed");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [sheet]);

  const modal = sheet !== "closed";

  return (
    <div className="studio-preview-layout">
      <div ref={mainRef} className="studio-preview-main" onInput={scheduleRead} onChange={scheduleRead} onClick={scheduleRead}>
        <button ref={openerRef} type="button" className="admin-button studio-preview-open" aria-haspopup="dialog" onClick={() => setSheet("open")}>
          <Eye size={18} aria-hidden="true" /> Lihat preview
        </button>
        {children}
      </div>
      {modal ? <div className="studio-preview-scrim" data-state={sheet} onClick={close} aria-hidden="true" /> : null}
      <aside
        ref={sheetRef}
        className="studio-preview"
        data-state={sheet}
        aria-labelledby="judul-preview"
        role={modal ? "dialog" : undefined}
        aria-modal={modal || undefined}
      >
        <header className="studio-preview-head">
          <div>
            <p className="studio-eyebrow">Pratinjau langsung</p>
            <h2 id="judul-preview">Yang dilihat tamu</h2>
          </div>
          <button type="button" className="admin-button admin-button-quiet studio-preview-close" onClick={close} aria-label="Tutup preview" data-autofocus>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <p className="admin-muted studio-preview-lead">Berubah saat Anda mengisi, sebelum disimpan. Kotak abu-abu menggantikan dish toko.</p>
        <div className="studio-preview-controls">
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
        </div>
        <GuestPhone
          model={model}
          setup={setup}
          screen={screen}
          locale={locale}
          onLocaleChange={setLocale}
          onServiceModeChange={setServiceMode}
        />
        {notes.length ? (
          <ul className="studio-preview-notes" aria-live="polite">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
      </aside>
    </div>
  );
}
