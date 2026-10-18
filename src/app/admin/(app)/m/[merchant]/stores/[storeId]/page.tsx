import Link from "next/link";
import { notFound } from "next/navigation";
import { BedDouble, CalendarClock, CalendarX, ChevronRight, Clock, CopyPlus, PauseCircle, Printer, Send, Settings2, ShoppingBag, Store, Table2, UtensilsCrossed } from "lucide-react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { GuestMessageInput } from "@/components/admin/GuestMessageInput";
import { PayPerOrderFallbackNote } from "@/components/admin/PaymentFallbackBanner";
import { HoursEditor } from "@/components/admin/HoursEditor";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { StoreCopyDialog } from "@/components/admin/StoreCopyDialog";
import { formatIdr } from "@/lib/ordering/cart";
import { parseCopyRevisions } from "@/lib/stores/store-copy";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getPublicGateway } from "@/server/payments/gateway";
import { isUuid } from "@/server/menu/validation";
import { storePosPanel, type MenuPushStatus } from "@/server/pos/menu-jobs";
import {
  getStore,
  getStoreChannels,
  getStoreClosures,
  getStoreHours,
  getStoreSettings,
  isPausedNow,
  type ChannelConfig,
} from "@/server/stores/config";
import { PREORDER_KITCHEN_MAX, PREORDER_LEAD_MAX, PREORDER_MAX_DAYS, PREORDER_SLOT_MINUTES } from "@/server/order/preorder";
import { localClock, openState } from "@/server/stores/hours";
import { countStoreHardware } from "@/server/stores/devices";
import { storeTakesReservations } from "@/server/reservations/book";
import { getBranchCopyRecord } from "@/server/stores/create-branch";
import { COPY_GROUPS, COPY_GROUP_INFO, NEVER_COPIED, copyGroupBlocked, listCopySources } from "@/server/stores/duplicate";
import { listFormTemplates, listOrderModes, type OrderMode } from "@/server/stores/forms";
import { orderModeUrl } from "@/server/stores/qr";
import { listStoreQr } from "@/server/stores/tables";
import { orderBaseUrl } from "../../order-base-url";
import {
  addClosureAction,
  copyStoreAction,
  deleteOrderModeAction,
  pauseAction,
  previewStoreCopyAction,
  pushMenuToPosAction,
  removeClosureAction,
  saveChannelAction,
  saveHoursAction,
  saveOrderModeAction,
  saveStoreSettingsAction,
  updateStoreAction,
  updateTableAction,
} from "../actions";
import { CHANNEL_NAMES, PAYMENT_TIMING_NAMES } from "../labels";
import { StorePreviewLayout } from "@/components/admin/StorePreview";
import { initialStatus, savedDraft } from "@/lib/stores/guest-preview";
import { getGuestLook } from "@/server/brand/guest-look";

export const metadata = { title: "Toko · Servana Studio" };

function formatDate(date: string): string {
  return new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

/** How long a new store's page says what its creation copied (the setup is checked in the first days). */
const BRANCH_COPY_NOTICE_DAYS = 14;

/** "18 Okt 2026", in the store's time zone. */
function formatDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone }).format(date);
}

function formatTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("id-ID", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone }).format(date);
}

/** The latest menu push as a short status and a sentence, in the store's time zone. */
function menuPushSummary(
  push: MenuPushStatus | null,
  timeZone: string,
): { label: string; text: string; tone?: "success" | "warning" } {
  if (!push) return { label: "Belum dikirim", text: "Menu toko ini belum pernah dikirim ke POS." };
  switch (push.status) {
    case "queued":
      return { label: "Menunggu", text: "Menu menunggu giliran dikirim." };
    case "running":
      return { label: "Sedang dikirim", text: "Menu sedang dikirim." };
    case "failed":
      return { label: "Gagal", text: `Menu gagal terkirim. Dicoba lagi ${formatTime(push.nextRunAt, timeZone)}.`, tone: "warning" };
    case "dead":
      return { label: "Gagal", text: "Menu gagal terkirim dan tidak dicoba lagi. Perbaiki penyebabnya, lalu kirim ulang.", tone: "warning" };
    default:
      return {
        label: "Terkirim",
        text: `Menu terkirim ${formatTime(push.pushedAt ?? push.createdAt, timeZone)}${push.itemCount === null ? "" : `, ${push.itemCount} menu`}.`,
        tone: "success",
      };
  }
}

const CLOSED_REASON: Record<string, string> = {
  closed_day: "Tutup hari ini",
  outside_hours: "Di luar jam buka",
  paused: "Pesanan dijeda",
};

type TemplateOption = { id: string; name: string };

/** Picks the order form guests fill in (ADR-038); empty means none. */
function FormSelect({ templates, value, canWrite, label }: { templates: TemplateOption[]; value: string | null; canWrite: boolean; label: string }) {
  return (
    <label className="studio-channel-form">
      {label}
      <select name="formTemplateId" defaultValue={value ?? ""} disabled={!canWrite}>
        <option value="">Tanpa form</option>
        {templates.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Scheduled pickup on the takeaway card (ADR-043). A checkbox, not a switch: the card's switch dims the whole card. */
function PreorderFields({ preorder, canWrite }: { preorder: NonNullable<ChannelConfig["preorder"]>; canWrite: boolean }) {
  return (
    <fieldset className="studio-preorder">
      <legend>Pesan untuk nanti</legend>
      <label className="admin-check">
        <input type="checkbox" name="preorderEnabled" defaultChecked={preorder.enabled} disabled={!canWrite} aria-describedby="preorder-help" />
        <span>Tamu bisa memilih jam ambil</span>
      </label>
      <small id="preorder-help" className="admin-muted">
        Slot mengikuti jam buka dan tanggal tutup toko. Tiket dapur dan POS dikirim menjelang jam ambil.
      </small>
      <div className="studio-preorder-grid">
        <ActionField
          name="preorderMaxDays"
          label="Maksimal hari ke depan"
          hint={`0 sampai ${PREORDER_MAX_DAYS} hari; 0 = hari ini saja`}
          type="number"
          inputMode="numeric"
          min={0}
          max={PREORDER_MAX_DAYS}
          defaultValue={preorder.maxDaysAhead}
          disabled={!canWrite}
        />
        <ActionField
          name="preorderLead"
          label="Waktu siap minimal (menit)"
          hint={`0 sampai ${PREORDER_LEAD_MAX} menit`}
          type="number"
          inputMode="numeric"
          min={0}
          max={PREORDER_LEAD_MAX}
          defaultValue={preorder.leadMinutes}
          disabled={!canWrite}
        />
        <ActionField
          name="preorderKitchen"
          label="Kirim ke dapur (menit sebelum ambil)"
          hint={`0 sampai ${PREORDER_KITCHEN_MAX} menit`}
          type="number"
          inputMode="numeric"
          min={0}
          max={PREORDER_KITCHEN_MAX}
          defaultValue={preorder.kitchenMinutes}
          disabled={!canWrite}
        />
      </div>
      <div className="studio-preorder-slot" role="radiogroup" aria-label="Jarak slot">
        <span aria-hidden="true">Jarak slot</span>
        <div className="studio-segments">
          {PREORDER_SLOT_MINUTES.map((minutes) => (
            <label key={minutes}>
              <input type="radio" name="preorderSlot" value={minutes} defaultChecked={preorder.slotMinutes === minutes} disabled={!canWrite} />
              <span>{minutes} menit</span>
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

function ChannelCard({
  slug,
  storeId,
  config,
  canWrite,
  templates,
  gatewayOn,
}: {
  slug: string;
  storeId: string;
  config: ChannelConfig;
  canWrite: boolean;
  templates: TemplateOption[];
  /** Whether online payment can be taken now; without it "Bayar tiap pesan" is paid at the counter (ADR-034). */
  gatewayOn: boolean;
}) {
  const Icon = config.channel === "dine_in" ? UtensilsCrossed : ShoppingBag;
  const timings = config.channel === "dine_in" ? ["pay_per_order", "pay_at_counter", "open_bill"] : ["pay_per_order", "pay_at_counter"];
  return (
    <ActionForm action={saveChannelAction.bind(null, slug)} className="admin-form studio-channel" aria-label={CHANNEL_NAMES[config.channel]}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="channel" value={config.channel} />
      <div className="studio-channel-head">
        <span className="studio-icon-tile" aria-hidden="true">
          <Icon size={20} />
        </span>
        <strong>{CHANNEL_NAMES[config.channel]}</strong>
        <label className="studio-switch">
          <input type="checkbox" name="isEnabled" defaultChecked={config.isEnabled} disabled={!canWrite} />
          <span className="studio-switch-track" aria-hidden="true" />
          <span className="admin-visually-hidden">Aktifkan {CHANNEL_NAMES[config.channel]}</span>
        </label>
      </div>
      <div className="studio-channel-body">
        {config.channel === "dine_in" && (
          <fieldset>
            <legend>Tamu memesan lewat</legend>
            <div className="studio-segments">
              <label>
                <input type="radio" name="dineInMode" value="table_qr" defaultChecked={config.dineInMode === "table_qr"} disabled={!canWrite} />
                <span>QR di meja</span>
              </label>
              <label>
                <input type="radio" name="dineInMode" value="counter" defaultChecked={config.dineInMode === "counter"} disabled={!canWrite} />
                <span>QR di kasir</span>
              </label>
            </div>
          </fieldset>
        )}
        <fieldset>
          <legend>Cara bayar</legend>
          <div className="studio-choice-list">
            {timings.map((timing) => {
              // Without a gateway "Bayar tiap pesan" can still be chosen; guests pay at the counter until it is on (ADR-034).
              const noteId = timing === "pay_per_order" && !gatewayOn ? `bayar-tiap-pesan-${config.channel}` : undefined;
              return (
                <div key={timing} className="studio-choice-item">
                  <label className="studio-choice">
                    <input
                      type="radio"
                      name="paymentTiming"
                      value={timing}
                      defaultChecked={config.paymentTiming === timing}
                      disabled={!canWrite}
                      aria-describedby={noteId}
                    />
                    <span>
                      <strong>{PAYMENT_TIMING_NAMES[timing].label}</strong>
                      <small>{PAYMENT_TIMING_NAMES[timing].help}</small>
                    </span>
                  </label>
                  {noteId ? <PayPerOrderFallbackNote slug={slug} id={noteId} /> : null}
                </div>
              );
            })}
          </div>
        </fieldset>
        {config.channel === "dine_in" && (
          <fieldset>
            <legend>Dari QR di meja, tamu bisa</legend>
            <div className="studio-choice-list">
              <label className="studio-switch studio-switch-row">
                <input type="checkbox" name="callWaiter" defaultChecked={config.callWaiter} disabled={!canWrite} />
                <span className="studio-switch-track" aria-hidden="true" />
                <span>
                  Panggil pelayan
                  <span className="studio-switch-help">Panggilan muncul dan berbunyi di Servana Counter.</span>
                </span>
              </label>
              <label className="studio-switch studio-switch-row">
                <input type="checkbox" name="requestBill" defaultChecked={config.requestBill} disabled={!canWrite} />
                <span className="studio-switch-track" aria-hidden="true" />
                <span>
                  Minta bill
                  <span className="studio-switch-help">Staf membawa bill ke meja. Dengan open bill, tamu juga bisa melihat tagihan mejanya.</span>
                </span>
              </label>
            </div>
          </fieldset>
        )}
        <label>
          Minimal pesanan (Rp)
          <input
            name="minOrderAmount"
            inputMode="numeric"
            pattern="[0-9.]*"
            defaultValue={config.minOrderAmount ? String(config.minOrderAmount) : ""}
            placeholder="Tanpa minimal"
            disabled={!canWrite}
          />
          {config.minOrderAmount > 0 && <small className="admin-muted">Sekarang {formatIdr(config.minOrderAmount)}</small>}
        </label>
        <FormSelect templates={templates} value={config.formTemplateId} canWrite={canWrite} label="Form yang diisi tamu" />
        {config.preorder && <PreorderFields preorder={config.preorder} canWrite={canWrite} />}
      </div>
      {canWrite && (
        <div className="studio-form-actions">
          <SubmitButton>Simpan {CHANNEL_NAMES[config.channel].toLowerCase()}</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}

/** One order mode: its name, base channel, form and switch, with the link guests open. */
function ModeCard({
  slug,
  storeId,
  mode,
  templates,
  canWrite,
  url,
  baseEnabled,
}: {
  slug: string;
  storeId: string;
  mode: OrderMode;
  templates: TemplateOption[];
  canWrite: boolean;
  url: string | null;
  baseEnabled: boolean;
}) {
  return (
    <li className="studio-mode" data-enabled={mode.isEnabled}>
      <ActionForm action={saveOrderModeAction.bind(null, slug)} className="admin-form studio-form-grid" aria-label={`Mode ${mode.name}`}>
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="modeId" value={mode.id} />
        <label>
          Nama mode
          <input name="name" defaultValue={mode.name} maxLength={40} required disabled={!canWrite} />
        </label>
        <label>
          Ikut harga dan cara bayar
          <select name="baseChannel" defaultValue={mode.baseChannel} disabled={!canWrite}>
            <option value="takeaway">{CHANNEL_NAMES.takeaway}</option>
            <option value="dine_in">{CHANNEL_NAMES.dine_in}</option>
          </select>
        </label>
        <label>
          Form yang diisi tamu
          <select name="formTemplateId" defaultValue={mode.formTemplateId} required disabled={!canWrite}>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="studio-switch studio-switch-row">
          <input type="checkbox" name="isEnabled" defaultChecked={mode.isEnabled} disabled={!canWrite} />
          <span className="studio-switch-track" aria-hidden="true" />
          Aktif
        </label>
        {canWrite && (
          <div className="studio-form-actions">
            <SubmitButton variant="quiet">Simpan mode</SubmitButton>
          </div>
        )}
      </ActionForm>
      {mode.isEnabled && !baseEnabled && (
        <p className="admin-error" role="note">
          {CHANNEL_NAMES[mode.baseChannel]} belum aktif di toko ini, jadi tamu belum bisa memesan lewat mode ini.
        </p>
      )}
      {url && (
        <p className="studio-mode-link">
          Link tamu: <code>{url}</code>
        </p>
      )}
      {canWrite && (
        <ActionForm
          action={deleteOrderModeAction.bind(null, slug)}
          className="studio-inline-form"
          confirm={`Hapus mode ${mode.name}? Link dan QR-nya berhenti bekerja.`}
          announceSaved={false}
          aria-label={`Hapus mode ${mode.name}`}
        >
          <input type="hidden" name="storeId" value={storeId} />
          <input type="hidden" name="modeId" value={mode.id} />
          <SubmitButton variant="danger">Hapus mode</SubmitButton>
        </ActionForm>
      )}
    </li>
  );
}

export default async function StorePage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string; storeId: string }>;
  searchParams: Promise<{ disalin?: string | string[] }>;
}) {
  const { merchant: slug, storeId } = await params;
  // Set after "Salin dari toko lain": the forms of the copied groups start again from the copied data;
  // the others keep what staff were typing.
  const query = await searchParams;
  const revisions = parseCopyRevisions(query.disalin);
  const copyRevision = (group: string) => revisions.get(group) ?? "";
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat toko {access.merchantName}.</p>;
  }
  if (!isUuid(storeId)) notFound();
  const db = getDb();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const store = await getStore(db, actor, storeId);
  if (!store) notFound();
  const canWrite = hasPermission(access, "store.write");
  const now = new Date();
  const today = localClock(now, store.timezone).date;
  const canPushMenu = hasPermission(access, "menu.write");
  const [settings, channels, hours, closures, qr, devices, pos, reservations, templateRows, modes, baseUrl, copySources, gateway, branchCopy] = await Promise.all([
    getStoreSettings(db, access.merchantId, storeId),
    getStoreChannels(db, storeId),
    getStoreHours(db, storeId),
    getStoreClosures(db, storeId, today),
    listStoreQr(db, access.merchantId, access.membershipId),
    countStoreHardware(db, storeId),
    storePosPanel(db, access.merchantId, storeId),
    storeTakesReservations(db, access.merchantId, storeId),
    listFormTemplates(db, access.merchantId),
    listOrderModes(db, access.merchantId, storeId),
    orderBaseUrl(),
    canWrite ? listCopySources(db, actor, storeId) : Promise.resolve([]),
    getPublicGateway(db, access.merchantId),
    getBranchCopyRecord(db, access.merchantId, storeId),
  ]);
  // What "Salin dari cabang X" brought when this store was made, as saved then (review of #202); shown
  // for the store's first two weeks, while its setup is being checked.
  const newCopy = branchCopy && now.getTime() - branchCopy.createdAt.getTime() < BRANCH_COPY_NOTICE_DAYS * 86_400_000 ? branchCopy : null;
  const templates = templateRows.map((t) => ({ id: t.id, name: t.name }));
  const can = (code: string) => hasPermission(access, code);
  const copyGroups = COPY_GROUPS.map((id) => ({ id, ...COPY_GROUP_INFO[id], blocked: copyGroupBlocked(id, can) }));
  const tables = qr.find((entry) => entry.id === storeId)?.tables ?? [];
  const paused = isPausedNow(settings.isPaused, settings.pausedUntil, now);
  const state = paused
    ? { open: false, reason: "paused" as const }
    : openState(hours, new Set(closures.map((c) => c.date)), store.timezone, now, Number(settings.effective.last_order_before_close_min ?? 0));
  const base = `/admin/m/${slug}/stores`;
  const menuPush = pos ? menuPushSummary(pos.latestMenuPush, store.timezone) : null;
  const priceChannelName = pos ? (CHANNEL_NAMES[pos.priceChannel] ?? pos.priceChannel).toLowerCase() : "";
  // The phone preview of Servana Order beside the forms; it follows the forms as staff edit them.
  const look = await getGuestLook(db, access.merchantId);
  const preview = look && {
    merchantId: access.merchantId,
    merchantSlug: slug,
    look,
    storeId,
    storeCode: store.code,
    coverUrl: store.cover_url,
    draft: savedDraft(store, channels, settings.effective.web_ordering_mode),
    inherited: { web_ordering_mode: settings.merchant.web_ordering_mode },
    status: initialStatus(state),
  };

  return (
    <>
      <StorePreviewLayout setup={preview}>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={base}>Toko</Link> / <span>{store.name}</span>
      </nav>
      <header className="studio-page-head studio-store-head">
        <div>
          <p className="studio-eyebrow">Kode {store.code}</p>
          <h1>{store.name}</h1>
          <p>{store.address ?? "Alamat belum diisi"}</p>
        </div>
        {!store.is_active ? (
          <span className="studio-chip">Nonaktif</span>
        ) : state.open ? (
          <span className="studio-chip studio-chip-lg" data-tone="success">
            <span className="studio-dot" data-live="true" aria-hidden="true" /> Menerima pesanan
          </span>
        ) : (
          <span className="studio-chip studio-chip-lg" data-tone="warning">
            <span className="studio-dot" aria-hidden="true" /> {CLOSED_REASON[state.reason ?? "outside_hours"]}
          </span>
        )}
      </header>

      {newCopy && (
        <div className="studio-notice studio-notice-stack" data-tone={newCopy.skipped.length ? "warning" : undefined} role="status">
          <p>
            Saat cabang ini dibuat ({formatDay(newCopy.createdAt, store.timezone)}{newCopy.by ? ` oleh ${newCopy.by}` : ""}),{" "}
            {newCopy.copied.length
              ? `disalin dari ${newCopy.sourceName ?? "cabang sumber"}: ${newCopy.copied.map((g) => COPY_GROUP_INFO[g].label.toLowerCase()).join(", ")}.`
              : `tidak ada bagian yang disalin dari ${newCopy.sourceName ?? "cabang sumber"}.`}
          </p>
          {newCopy.skipped.length > 0 && (
            <>
              <p>Tidak disalin, karena akun pembuatnya tidak punya izinnya:</p>
              <ul>
                {newCopy.skipped.map((s) => (
                  <li key={s.group}>
                    {COPY_GROUP_INFO[s.group].label}. {s.reason}
                  </li>
                ))}
              </ul>
              <p>Bagian ini mulai dari pengaturan bawaan merchant. Staf yang punya izin bisa menyalinnya lewat Salin di halaman ini.</p>
            </>
          )}
        </div>
      )}

      <ul className="studio-anchor-nav" aria-label="Bagian halaman">
        {copySources.length > 0 && <li><a href="#salin"><CopyPlus size={16} aria-hidden="true" /> Salin</a></li>}
        <li><a href="#jeda"><PauseCircle size={16} aria-hidden="true" /> Jeda</a></li>
        <li><a href="#channel"><ShoppingBag size={16} aria-hidden="true" /> Channel</a></li>
        <li><a href="#mode"><BedDouble size={16} aria-hidden="true" /> Mode pesanan</a></li>
        <li><a href="#jam"><Clock size={16} aria-hidden="true" /> Jam buka</a></li>
        <li><a href="#tutup"><CalendarX size={16} aria-hidden="true" /> Tanggal tutup</a></li>
        <li><a href="#pengaturan"><Settings2 size={16} aria-hidden="true" /> Pengaturan</a></li>
        <li><a href="#meja"><Table2 size={16} aria-hidden="true" /> Meja</a></li>
        <li><a href="#perangkat"><Printer size={16} aria-hidden="true" /> Perangkat</a></li>
        {pos && <li><a href="#pos"><Send size={16} aria-hidden="true" /> POS</a></li>}
        <li><a href="#detail"><Store size={16} aria-hidden="true" /> Detail</a></li>
      </ul>

      {copySources.length > 0 && (
        <section id="salin" className="studio-section studio-copy-section" aria-labelledby="judul-salin">
          <header>
            <span className="studio-icon-tile" aria-hidden="true"><CopyPlus size={20} /></span>
            <div>
              <h2 id="judul-salin">Salin dari toko lain</h2>
              <p>Pakai jam buka, channel, biaya, metode bayar dan harga toko lain sebagai awal, lalu ubah yang perlu berbeda.</p>
            </div>
          </header>
          <StoreCopyDialog
            storeId={storeId}
            storeName={store.name}
            sources={copySources}
            groups={copyGroups.map(({ id, label, help, money, blocked }) => ({ id, label, help, money, blocked }))}
            neverCopied={NEVER_COPIED}
            previewAction={previewStoreCopyAction.bind(null, slug)}
            copyAction={copyStoreAction.bind(null, slug)}
          />
        </section>
      )}

      <section id="jeda" className="studio-section" aria-labelledby="judul-jeda" data-tone={paused ? "warning" : undefined}>
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><PauseCircle size={20} /></span>
          <div>
            <h2 id="judul-jeda">Jeda pesanan</h2>
            <p>
              {paused
                ? settings.pausedUntil
                  ? `Pesanan tamu dijeda sampai ${formatTime(settings.pausedUntil, store.timezone)}.`
                  : "Pesanan tamu dijeda sampai dibuka lagi."
                : "Hentikan pesanan online sementara saat dapur penuh atau bahan habis. Menu tetap bisa dilihat."}
            </p>
            {paused && settings.pauseMessage && <p className="admin-muted">Pesan untuk tamu: {settings.pauseMessage}</p>}
          </div>
        </header>
        {canWrite && (
          <ActionForm action={pauseAction.bind(null, slug)} className="admin-form studio-inline-form" aria-label="Jeda pesanan">
            <input type="hidden" name="storeId" value={storeId} />
            {paused ? (
              <SubmitButton name="pause" value="resume">Buka pesanan lagi</SubmitButton>
            ) : (
              <>
                <div className="studio-segments" role="radiogroup" aria-label="Lama jeda">
                  {[
                    ["30", "30 menit"],
                    ["60", "1 jam"],
                    ["120", "2 jam"],
                    ["240", "4 jam"],
                    ["indefinite", "Sampai dibuka"],
                  ].map(([value, label], index) => (
                    <label key={value}>
                      <input type="radio" name="pause" value={value} defaultChecked={index === 0} />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <GuestMessageInput className="studio-pause-message" placeholder="Dapur sedang penuh, coba lagi 30 menit lagi" />
                <SubmitButton variant="quiet">Jeda sekarang</SubmitButton>
              </>
            )}
          </ActionForm>
        )}
      </section>

      <section key={`channel${copyRevision("channels")}`} id="channel" className="studio-section" aria-labelledby="judul-channel">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><ShoppingBag size={20} /></span>
          <div>
            <h2 id="judul-channel">Channel</h2>
            <p>Cara tamu memesan di toko ini dan kapan mereka membayar.</p>
          </div>
        </header>
        <div className="studio-channel-grid">
          {channels.map((config) => (
            <ChannelCard key={config.channel} slug={slug} storeId={storeId} config={config} canWrite={canWrite} templates={templates} gatewayOn={Boolean(gateway)} />
          ))}
        </div>
      </section>

      <section id="mode" className="studio-section" aria-labelledby="judul-mode">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><BedDouble size={20} /></span>
          <div>
            <h2 id="judul-mode">Mode pesanan</h2>
            <p>
              Cara pesan khusus toko ini dengan link dan QR sendiri, misalnya room service yang menanyakan nomor kamar. Mode ikut harga
              dan cara bayar channel dasarnya. <Link href={`/admin/m/${slug}/forms`}>Atur form pesanan</Link>
            </p>
          </div>
        </header>
        {modes.length > 0 && (
          <ul className="studio-mode-list" aria-label="Daftar mode pesanan">
            {modes.map((mode) => (
              <ModeCard
                key={mode.id}
                slug={slug}
                storeId={storeId}
                mode={mode}
                templates={templates}
                canWrite={canWrite}
                url={baseUrl ? orderModeUrl(baseUrl, slug, store.code, mode.id) : null}
                baseEnabled={channels.some((c) => c.channel === mode.baseChannel && c.isEnabled)}
              />
            ))}
          </ul>
        )}
        {templates.length === 0 ? (
          <p className="studio-empty">
            Buat form dulu di <Link href={`/admin/m/${slug}/forms`}>Form pesanan</Link>, lalu pasang di mode baru.
          </p>
        ) : (
          canWrite && (
            <ActionForm action={saveOrderModeAction.bind(null, slug)} className="admin-form studio-form-grid" resetOnSave aria-label="Tambah mode pesanan">
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="isEnabled" value="on" />
              <label>
                Nama mode
                <input name="name" maxLength={40} required placeholder="Room Service" />
              </label>
              <label>
                Ikut harga dan cara bayar
                <select name="baseChannel" defaultValue="takeaway">
                  <option value="takeaway">{CHANNEL_NAMES.takeaway}</option>
                  <option value="dine_in">{CHANNEL_NAMES.dine_in}</option>
                </select>
              </label>
              <label>
                Form yang diisi tamu
                <select name="formTemplateId" required defaultValue={templates[0].id}>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="studio-form-actions">
                <SubmitButton>Tambah mode</SubmitButton>
              </div>
            </ActionForm>
          )
        )}
      </section>

      <section key={`jam${copyRevision("hours")}`} id="jam" className="studio-section" aria-labelledby="judul-jam">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Clock size={20} /></span>
          <div>
            <h2 id="judul-jam">Jam buka</h2>
            <p>Di luar jam ini tamu tetap bisa melihat menu, tapi tidak bisa memesan. Zona waktu {store.timezone}.</p>
          </div>
        </header>
        <HoursEditor action={saveHoursAction.bind(null, slug)} fields={{ storeId }} initial={hours} disabled={!canWrite} />
      </section>

      <section id="tutup" className="studio-section" aria-labelledby="judul-tutup">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><CalendarX size={20} /></span>
          <div>
            <h2 id="judul-tutup">Tanggal tutup</h2>
            <p>Hari libur atau acara khusus. Toko tutup seharian di tanggal ini.</p>
          </div>
        </header>
        {closures.length === 0 ? (
          <p className="studio-empty">Tidak ada tanggal tutup yang akan datang.</p>
        ) : (
          <ul className="studio-list">
            {closures.map((closure) => (
              <li key={closure.date}>
                <span>
                  <strong>{formatDate(closure.date)}</strong>
                  {closure.reason && <span className="admin-muted"> · Catatan staf: {closure.reason}</span>}
                  {closure.guestMessage && <span className="admin-muted"> · Untuk tamu: {closure.guestMessage}</span>}
                </span>
                {canWrite && (
                  <ActionForm action={removeClosureAction.bind(null, slug)} className="studio-inline-form" announceSaved={false}>
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="date" value={closure.date} />
                    <SubmitButton variant="quiet" aria-label={`Hapus tanggal tutup ${formatDate(closure.date)}`}>
                      Hapus
                    </SubmitButton>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        )}
        {canWrite && (
          <ActionForm action={addClosureAction.bind(null, slug)} className="admin-form studio-form-grid" resetOnSave aria-label="Tambah tanggal tutup">
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="timezone" value={store.timezone} />
            <label>
              Tanggal
              <input type="date" name="date" min={today} required />
            </label>
            <label>
              Alasan (opsional, hanya untuk staf)
              <input name="reason" maxLength={120} placeholder="Idul Fitri" />
            </label>
            <GuestMessageInput placeholder="Selamat Idul Fitri, kami buka lagi besok" />
            <div className="studio-form-actions">
              <SubmitButton>Tandai tutup</SubmitButton>
            </div>
          </ActionForm>
        )}
      </section>

      <section key={`pengaturan${copyRevision("settings")}`} id="pengaturan" className="studio-section studio-section-plain" aria-labelledby="judul-pengaturan">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Settings2 size={20} /></span>
          <div>
            <h2 id="judul-pengaturan">Pengaturan pesanan</h2>
            <p>
              Toko ini mengikuti <Link href={`/admin/m/${slug}/settings`}>pengaturan semua toko</Link>. Ubah hanya yang perlu berbeda di sini.
            </p>
          </div>
        </header>
        <SettingsForm
          action={saveStoreSettingsAction.bind(null, slug)}
          merchant={settings.merchant}
          overrides={settings.overrides}
          storeId={storeId}
          version={settings.version}
          disabled={!canWrite}
        />
      </section>

      <section id="meja" className="studio-section" aria-labelledby="judul-meja">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Table2 size={20} /></span>
          <div>
            <h2 id="judul-meja">Meja</h2>
            <p>
              Ubah nomor, area dan kapasitas. Meja yang dimatikan QR-nya langsung berhenti.{" "}
              <Link href={`/admin/m/${slug}/qr`}>Tambah meja dan cetak QR</Link>
            </p>
          </div>
        </header>
        {tables.length === 0 ? (
          <p className="studio-empty">Belum ada meja. Tambahkan di halaman QR.</p>
        ) : (
          <ul className="studio-table-grid">
            {tables.map((table) => (
              <li key={table.id} className="studio-table" data-active={table.isActive}>
                <ActionForm action={updateTableAction.bind(null, slug)} className="admin-form" aria-label={`Meja ${table.code}`}>
                  <input type="hidden" name="tableId" value={table.id} />
                  <div className="studio-table-head">
                    <strong>Meja {table.code}</strong>
                    <label className="studio-switch">
                      <input type="checkbox" name="isActive" defaultChecked={table.isActive} disabled={!canWrite} />
                      <span className="studio-switch-track" aria-hidden="true" />
                      <span className="admin-visually-hidden">Meja {table.code} aktif</span>
                    </label>
                  </div>
                  <div className="studio-table-fields">
                    <label>
                      Nomor
                      <input name="code" defaultValue={table.code} maxLength={20} required disabled={!canWrite} />
                    </label>
                    <label>
                      Area
                      <input name="area" defaultValue={table.area ?? ""} maxLength={40} placeholder="Indoor" disabled={!canWrite} />
                    </label>
                    <label>
                      Kursi
                      <input name="capacity" inputMode="numeric" defaultValue={table.capacity ?? ""} maxLength={3} disabled={!canWrite} />
                    </label>
                  </div>
                  {canWrite && <SubmitButton variant="quiet">Simpan</SubmitButton>}
                </ActionForm>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="perangkat" className="studio-section studio-section-plain studio-store-links" aria-label="Perangkat, printer dan reservasi">
        <Link href={`${base}/${storeId}/devices`} className="studio-store-link">
          <span className="studio-icon-tile" aria-hidden="true"><Printer size={20} /></span>
          <span>
            <strong>Perangkat & printer</strong>
            <span className="studio-device-meta">
              {devices.total === 0 ? "Pasang tablet kasir dan printer" : `${devices.active} dari ${devices.total} perangkat aktif · ${devices.printers} printer`}
            </span>
          </span>
          <span aria-hidden="true"><ChevronRight size={20} /></span>
        </Link>
        <Link href={`${base}/${storeId}/reservations`} className="studio-store-link">
          <span className="studio-icon-tile" aria-hidden="true"><CalendarClock size={20} /></span>
          <span>
            <strong>Reservasi meja</strong>
            <span className="studio-device-meta">{reservations ? "Menerima reservasi online" : "Belum aktif"}</span>
          </span>
          <span aria-hidden="true"><ChevronRight size={20} /></span>
        </Link>
      </section>

      {pos && menuPush && (
        <section id="pos" className="studio-section" aria-labelledby="judul-pos">
          <header>
            <span className="studio-icon-tile" aria-hidden="true"><Send size={20} /></span>
            <div>
              <h2 id="judul-pos">{pos.providerName}</h2>
              <p>Pesanan dan menu toko ini dikirim ke {pos.providerName}. Kirim menu lagi setelah mengubah menu, harga atau kode POS.</p>
            </div>
          </header>
          <div className="studio-card-meta">
            {pos.configError ? (
              <span className="studio-chip" data-tone="warning">Pengaturan salah</span>
            ) : pos.mode === "fixture" ? (
              <span className="studio-chip" data-tone="warning">Mode uji</span>
            ) : (
              <span className="studio-chip" data-tone="success">Tersambung</span>
            )}
            <span className="studio-chip" data-tone={menuPush.tone}>{menuPush.label}</span>
          </div>
          {pos.configError && (
            <p>
              Pengaturan {pos.providerName} untuk toko ini salah, jadi pesanan dan menu ditahan dan belum dikirim. Minta admin Servana memperbaikinya.
              <span className="admin-muted"> Penyebab: {pos.configError}</span>
            </p>
          )}
          {!pos.configError && pos.ignoredConfigKeys.length > 0 && (
            <p className="admin-muted">Pengaturan {pos.providerName} berisi isian yang tidak dipakai dan diabaikan: {pos.ignoredConfigKeys.join(", ")}. Pesanan dan menu tetap dikirim.</p>
          )}
          {pos.mode === "fixture" && !pos.configError && (
            <p>Belum tersambung ke server {pos.providerName}. Pesanan dan menu dicatat terkirim, tapi belum benar-benar sampai ke POS.</p>
          )}
          {!pos.configError && !pos.priceChannelEnabled && (
            <p>
              Harga menu di POS memakai harga {priceChannelName}, tapi toko ini tidak membuka {priceChannelName}. Periksa harga di POS, atau minta admin Servana mengganti channel harga POS.
            </p>
          )}
          <p>{menuPush.text}</p>
          {pos.latestMenuPush?.lastError && (pos.latestMenuPush.status === "failed" || pos.latestMenuPush.status === "dead") && (
            <p className="admin-muted">Penyebab: {pos.latestMenuPush.lastError}</p>
          )}
          {pos.latestMenuPush?.status === "succeeded" && pos.latestMenuPush.warnings.length > 0 && (
            <>
              <p>Aturan yang tidak bisa disimpan di POS:</p>
              <ul className="studio-list">
                {pos.latestMenuPush.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </>
          )}
          {canPushMenu && (
            <ActionForm action={pushMenuToPosAction.bind(null, slug)} className="admin-form studio-inline-form" announceSaved={false} aria-label="Kirim menu ke POS">
              <input type="hidden" name="storeId" value={storeId} />
              <SubmitButton>Kirim menu ke POS</SubmitButton>
            </ActionForm>
          )}
        </section>
      )}

      <section id="detail" className="studio-section" aria-labelledby="judul-detail">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Store size={20} /></span>
          <div>
            <h2 id="judul-detail">Detail toko</h2>
            <p>Nama dan kode tampil di struk dan link bawa pulang.</p>
          </div>
        </header>
        <ActionForm action={updateStoreAction.bind(null, slug)} className="admin-form studio-form-grid" aria-label="Detail toko">
          <input type="hidden" name="storeId" value={storeId} />
          <label>
            Nama toko
            <input name="name" defaultValue={store.name} required maxLength={120} disabled={!canWrite} />
          </label>
          <label>
            Kode toko
            <input name="code" defaultValue={store.code} required maxLength={32} disabled={!canWrite} style={{ textTransform: "uppercase" }} />
            <small className="admin-muted">Mengubah kode membuat link bawa pulang lama berhenti bekerja.</small>
          </label>
          <label>
            Alamat
            <input name="address" defaultValue={store.address ?? ""} maxLength={300} disabled={!canWrite} />
          </label>
          <label>
            Telepon
            <input name="phone" type="tel" defaultValue={store.phone ?? ""} maxLength={20} disabled={!canWrite} />
          </label>
          <label>
            Zona waktu
            <select name="timezone" defaultValue={store.timezone} disabled={!canWrite}>
              <option value="Asia/Jakarta">WIB (Asia/Jakarta)</option>
              <option value="Asia/Makassar">WITA (Asia/Makassar)</option>
              <option value="Asia/Jayapura">WIT (Asia/Jayapura)</option>
              {!["Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura"].includes(store.timezone) && (
                <option value={store.timezone}>{store.timezone}</option>
              )}
            </select>
          </label>
          <label className="studio-switch studio-switch-row">
            <input type="checkbox" name="isActive" defaultChecked={store.is_active} disabled={!canWrite} />
            <span className="studio-switch-track" aria-hidden="true" />
            Toko aktif
          </label>
          {canWrite && (
            <div className="studio-form-actions">
              <SubmitButton>Simpan detail</SubmitButton>
            </div>
          )}
        </ActionForm>
      </section>
      </StorePreviewLayout>
    </>
  );
}
