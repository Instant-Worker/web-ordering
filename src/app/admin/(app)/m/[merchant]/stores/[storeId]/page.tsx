import { POS_MENU_NOTES_TITLE } from "@/server/pos/flatten";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BedDouble, CalendarX, Clock, CopyPlus, PauseCircle, Send, Settings2, ShoppingBag, Store } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { GuestMessageInput } from "@/components/admin/GuestMessageInput";
import { ChannelCard, type TemplateOption } from "@/components/admin/ChannelCard";
import { HoursEditor } from "@/components/admin/HoursEditor";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { StoreTabs, storePageTab } from "@/components/admin/StoreTabs";
import { hasPermission } from "@/server/auth/policy";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { lockedSettingKeys } from "@/server/settings/fields";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { publicGatewayState } from "@/server/payments/gateway";
import { storesTakingCounterMoney } from "@/server/payments/counter-cash";
import { isUuid } from "@/server/menu/validation";
import { storePosPanel, type MenuPushStatus } from "@/server/pos/menu-jobs";
import {
  getStore,
  getStoreChannels,
  getStoreClosures,
  getStoreHours,
  getStoreSettings,
  isPausedNow,
} from "@/server/stores/config";
import { localClock, openState } from "@/server/stores/hours";
import { getBranchCopyRecord } from "@/server/stores/create-branch";
import { COPY_GROUP_INFO, listCopySources } from "@/server/stores/duplicate";
import { listFormTemplates, listOrderModes, type OrderMode } from "@/server/stores/forms";
import { orderModeUrl } from "@/server/stores/qr";
import { orderBaseUrl } from "../../order-base-url";
import {
  addClosureAction,
  deleteOrderModeAction,
  pauseAction,
  pushMenuToPosAction,
  removeClosureAction,
  saveChannelAction,
  saveHoursAction,
  saveOrderModeAction,
  saveStoreSettingsAction,
  updateStoreAction,
} from "../actions";
import { CHANNEL_NAMES } from "../labels";
import { StorePreviewLayout } from "@/components/admin/StorePreview";
import { initialStatus, savedDraft } from "@/lib/stores/guest-preview";
import { getGuestLook } from "@/server/brand/guest-look";
import "@/app/admin/cabang.css";

export const metadata = { title: "Cabang · Servana Studio" };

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
  if (!push) return { label: "Belum dikirim", text: "Menu cabang ini belum pernah dikirim ke POS." };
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
          {CHANNEL_NAMES[mode.baseChannel]} belum aktif di cabang ini, jadi tamu belum bisa memesan lewat mode ini.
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
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { merchant: slug, storeId } = await params;
  // A copy now runs on "Salin ke cabang", so this page always renders from the database after one
  // (the old in-page dialog needed ?disalin= revisions to reset its forms; review of #214). That holds
  // only while the page renders dynamically (requireMerchant reads cookies): a cached or static shell
  // would show pre-copy values in these forms, with nothing left to reset them.
  const query = await searchParams;
  const tab = storePageTab(query.tab);
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat cabang {access.merchantName}.</p>;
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
  const [settings, channels, hours, closures, pos, templateRows, modes, baseUrl, copySources, gateway, branchCopy] = await Promise.all([
    getStoreSettings(db, access.merchantId, storeId),
    getStoreChannels(db, storeId),
    getStoreHours(db, storeId),
    getStoreClosures(db, storeId, today),
    storePosPanel(db, access.merchantId, storeId),
    listFormTemplates(db, access.merchantId),
    listOrderModes(db, access.merchantId, storeId),
    orderBaseUrl(),
    canWrite ? listCopySources(db, actor, storeId) : Promise.resolve([]),
    publicGatewayState(db, access.merchantId),
    getBranchCopyRecord(db, access.merchantId, storeId),
  ]);
  // Whether this store's till takes money (Tunai or EDC), for the preview's pay-first channels (#201).
  const tillOn = (await storesTakingCounterMoney(db, access.merchantId, [storeId])).has(storeId);
  // What "Salin dari cabang X" brought when this store was made, as saved then (review of #202); shown
  // for the store's first two weeks, while its setup is being checked.
  const newCopy = branchCopy && now.getTime() - branchCopy.createdAt.getTime() < BRANCH_COPY_NOTICE_DAYS * 86_400_000 ? branchCopy : null;
  const templates = templateRows.map((t) => ({ id: t.id, name: t.name }));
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
    gatewayOn: Boolean(gateway.gateway),
    tillOn,
  };

  return (
    <>
      <StorePreviewLayout setup={preview}>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={base}>Cabang</Link> / <span>{store.name}</span>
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

      <StoreTabs slug={slug} storeId={storeId} active={tab} />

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

      {tab === "info" && copySources.length > 0 && (
        <section id="salin" className="studio-section studio-copy-section" aria-labelledby="judul-salin">
          <header>
            <span className="studio-icon-tile" aria-hidden="true"><CopyPlus size={20} /></span>
            <div>
              <h2 id="judul-salin">Salin ke cabang lain</h2>
              <p>Pakai jam buka, cara pesan, biaya, metode bayar dan harga cabang ini di cabang lain sekaligus. Anda melihat perubahan per cabang dulu, dan bisa membatalkannya dari Riwayat.</p>
            </div>
          </header>
          <Link className="admin-button admin-button-quiet" href={`/admin/m/${slug}/stores/salin?dari=${storeId}`}>
            <CopyPlus size={18} aria-hidden="true" /> Salin ke cabang lain
          </Link>
        </section>
      )}

      {tab === "info" && (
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
      )}

      {tab === "cara-pesan" && (
      <section id="channel" className="studio-section" aria-labelledby="judul-channel">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><ShoppingBag size={20} /></span>
          <div>
            <h2 id="judul-channel">Cara pesan</h2>
            <p>Cara tamu memesan di cabang ini dan kapan mereka membayar.</p>
          </div>
        </header>
        <div className="studio-channel-grid">
          {channels.map((config) => (
            <ChannelCard key={config.channel} action={saveChannelAction.bind(null, slug)} slug={slug} storeId={storeId} config={config} canWrite={canWrite} templates={templates} gatewayOn={Boolean(gateway.gateway)} fallbackReason={gateway.reason ?? "none"} />
          ))}
        </div>
      </section>
      )}

      {tab === "cara-pesan" && (
      <section id="mode" className="studio-section" aria-labelledby="judul-mode">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><BedDouble size={20} /></span>
          <div>
            <h2 id="judul-mode">Mode pesanan</h2>
            <p>
              Cara pesan khusus cabang ini dengan link dan QR sendiri, misalnya room service yang menanyakan nomor kamar. Mode ikut harga
              dan cara bayar dari cara pesan dasarnya. <Link href={`/admin/m/${slug}/forms`}>Atur form pesanan</Link>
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
      )}

      {tab === "jam" && (
      <section id="jam" className="studio-section" aria-labelledby="judul-jam">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Clock size={20} /></span>
          <div>
            <h2 id="judul-jam">Jam buka</h2>
            <p>Di luar jam ini tamu tetap bisa melihat menu, tapi tidak bisa memesan. Zona waktu {store.timezone}.</p>
          </div>
        </header>
        <HoursEditor action={saveHoursAction.bind(null, slug)} fields={{ storeId }} initial={hours} disabled={!canWrite} />
      </section>
      )}

      {tab === "jam" && (
      <section id="tutup" className="studio-section" aria-labelledby="judul-tutup">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><CalendarX size={20} /></span>
          <div>
            <h2 id="judul-tutup">Tanggal tutup</h2>
            <p>Hari libur atau acara khusus. Cabang tutup seharian di tanggal ini.</p>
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
      )}

      {tab === "cara-pesan" && (
      <section id="pengaturan" className="studio-section studio-section-plain" aria-labelledby="judul-pengaturan">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Settings2 size={20} /></span>
          <div>
            <h2 id="judul-pengaturan">Pengaturan pesanan</h2>
            <p>
              Cabang ini mengikuti <Link href={`/admin/m/${slug}/settings`}>pengaturan semua cabang</Link>. Ubah hanya yang perlu berbeda di sini.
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
          locked={lockedSettingKeys((code) => hasPermission(access, code), whatsAppReceiptsAvailable())}
        />
      </section>
      )}

      {tab === "info" && pos && menuPush && (
        <section id="pos" className="studio-section" aria-labelledby="judul-pos">
          <header>
            <span className="studio-icon-tile" aria-hidden="true"><Send size={20} /></span>
            <div>
              <h2 id="judul-pos">{pos.providerName}</h2>
              <p>Pesanan dan menu cabang ini dikirim ke {pos.providerName}. Kirim menu lagi setelah mengubah menu, harga atau kode POS.</p>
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
              Pengaturan {pos.providerName} untuk cabang ini salah, jadi pesanan dan menu ditahan dan belum dikirim. Minta admin Servana memperbaikinya.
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
              Harga menu di POS memakai harga {priceChannelName}, tapi cabang ini tidak membuka {priceChannelName}. Periksa harga di POS, atau minta admin Servana mengganti cara pesan harga POS.
            </p>
          )}
          <p>{menuPush.text}</p>
          {pos.latestMenuPush?.lastError && (pos.latestMenuPush.status === "failed" || pos.latestMenuPush.status === "dead") && (
            <p className="admin-muted">Penyebab: {pos.latestMenuPush.lastError}</p>
          )}
          {pos.latestMenuPush?.status === "succeeded" && pos.latestMenuPush.warnings.length > 0 && (
            <>
              <p>{POS_MENU_NOTES_TITLE}</p>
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

      {tab === "info" && (
      <section id="detail" className="studio-section" aria-labelledby="judul-detail">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Store size={20} /></span>
          <div>
            <h2 id="judul-detail">Detail cabang</h2>
            <p>Nama dan kode tampil di struk dan link bawa pulang.</p>
          </div>
        </header>
        <ActionForm action={updateStoreAction.bind(null, slug)} className="admin-form studio-form-grid" aria-label="Detail cabang">
          <input type="hidden" name="storeId" value={storeId} />
          <label>
            Nama cabang
            <input name="name" defaultValue={store.name} required maxLength={120} disabled={!canWrite} />
          </label>
          <label>
            Kode cabang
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
            Cabang aktif
          </label>
          {canWrite && (
            <div className="studio-form-actions">
              <SubmitButton>Simpan detail</SubmitButton>
            </div>
          )}
        </ActionForm>
      </section>
      )}
      </StorePreviewLayout>
    </>
  );
}
