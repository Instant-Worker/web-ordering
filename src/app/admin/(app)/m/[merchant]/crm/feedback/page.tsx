import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { contactView } from "../_lib/contact";
import { hasPermission } from "@/server/auth/policy";
import { loadStoreNames } from "@/server/crm-bridge";
import { storesInScope } from "@/server/crm/scope";
import { getDb } from "@/server/db/client";
import { NEEDS_ACTION, contactLink, feedbackSummary, getFeedbackSettings, listFeedback, parseFeedbackQuery, type FeedbackQuery } from "@/server/feedback/feedback";
import { saveFeedbackSettingsAction, saveReviewInviteSettingsAction } from "../actions";
import { isOwner } from "@/server/anomaly/shifts";
import { crmDb } from "@/server/crm/db";
import { getReviewSettings, invitesForOrders, invitesSentSince, REVIEW_INVITE_BODY, type InviteView } from "@/server/crm/review-invite";
import { monthStart } from "@/server/crm/time";
import { Meters } from "../_ui/Charts";
import { CountUp } from "../_ui/CountUp";
import { formatDateTime, formatNumber, formatPercent } from "../_ui/format";

export const metadata = { title: "Penilaian tamu · Servana Studio" };

const PAGE_SIZE = 25;
const RATING_COLORS: Record<number, string> = { 5: "var(--crm-good)", 4: "var(--crm-good)", 3: "var(--crm-warm)", 2: "var(--crm-bad)", 1: "var(--crm-bad)" };
const CONTACT_LABELS: Record<string, string> = { whatsapp: "WhatsApp", email: "Email" };

const stars = (rating: number) => "★".repeat(rating) + "☆".repeat(5 - rating);

export default async function FeedbackPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const db = getDb();
  const storeNames = await loadStoreNames(db, access.merchantId);
  const allowed = storesInScope(storeNames.keys(), storeScope);
  const query = await searchParams;
  // The page opens on what needs a reply: ratings 1-3 (#400). "Semua nilai" sends an empty rating.
  const { filter, values } = parseFeedbackQuery(query.rating === undefined ? { ...query, rating: NEEDS_ACTION } : query, allowed);
  const page = Math.max(1, Math.min(10_000, Math.trunc(Number(query.page)) || 1));
  const c = crmDb(db);
  const [summary, list, settings, reviewSettings, invitesSent, owner] = await Promise.all([
    feedbackSummary(db, access.merchantId, filter, storeScope),
    // The guest's own contact, in full for their branch's manager only (#550, `feedbackContact`).
    listFeedback(db, access.merchantId, filter, storeScope, { page, pageSize: PAGE_SIZE }, contactView(access)),
    getFeedbackSettings(db, access.merchantId),
    getReviewSettings(c, access.merchantId),
    invitesSentSince(c, access.merchantId, monthStart(new Date()), storeScope),
    access.membershipId ? isOwner(db, access.merchantId, access.membershipId) : false,
  ]);
  // The invite of each rating on this page (#406), looked up by order.
  const invites = reviewSettings.enabled || list.items.length ? await invitesForOrders(c, access.merchantId, list.items.map((row) => row.orderId)) : new Map<string, InviteView>();
  const showInvites = reviewSettings.enabled || invites.size > 0;
  // The switch and the review link apply to every store, so staff limited to some stores only view them.
  const canWrite = hasPermission(access, "crm.write") && !storeScope;
  // Only the Owner sets the "Ulasan Google" card (spec 06, Q-ULS-12); a manager reads the column for their branches.
  const canSetReview = owner && canWrite;
  // Staff who can read reports open the order in Studio; others get the guest's view of it.
  const canOpenOrder = hasPermission(access, "report.read");
  const base = `/admin/m/${slug}/crm/feedback`;
  const withQuery = (path: string, extra: Partial<FeedbackQuery & { page: string }> = {}) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...values, ...extra })) if (value) next.set(key, value);
    const qs = next.toString();
    return qs ? `${path}?${qs}` : path;
  };
  const pages = Math.max(1, Math.ceil(list.total / PAGE_SIZE));
  const needsAction = values.rating === NEEDS_ACTION;
  const filtered = Boolean(values.store || (values.rating && !needsAction) || values.from || values.to);
  const low = summary.perRating.filter((row) => row.rating <= 3).reduce((sum, row) => sum + row.count, 0);
  const stores = [...allowed].map((id) => ({ id, name: storeNames.get(id) ?? "" })).sort((a, b) => a.name.localeCompare(b.name, "id"));

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Penilaian tamu</h1>
          <p className="admin-muted">
            Nilai 1–5 dan komentar dari tamu setelah pesanan web atau QR selesai, satu kali per pesanan.
            {storeScope && " Hanya cabang yang Anda kelola."}
          </p>
        </div>
        <a href={withQuery(`${base}/export`)} className="admin-button admin-button-link" download>
          Unduh CSV
        </a>
      </header>

      <div className="crm-grid crm-kpis">
        <article className="crm-card crm-kpi crm-rise" style={{ "--i": 1, "--kpi-color": "var(--crm-accent)" } as CSSProperties}>
          <span className="crm-kpi-label">Rata-rata nilai</span>
          <span className="crm-kpi-value">{summary.average === null ? "–" : summary.average.toLocaleString("id-ID", { minimumFractionDigits: 1 })}</span>
          <span className="crm-kpi-note">dari 5</span>
        </article>
        <article className="crm-card crm-kpi crm-rise" style={{ "--i": 2, "--kpi-color": "var(--crm-good)" } as CSSProperties}>
          <span className="crm-kpi-label">Penilaian</span>
          <span className="crm-kpi-value">
            <CountUp value={summary.count} />
          </span>
          <span className="crm-kpi-note">{values.store || values.from || values.to ? "sesuai cabang dan tanggal yang dipilih" : "sejak fitur ini aktif"}</span>
        </article>
        <article className="crm-card crm-kpi crm-rise" style={{ "--i": 3, "--kpi-color": "var(--crm-warm)" } as CSSProperties}>
          <span className="crm-kpi-label">Nilai 1–3</span>
          <span className="crm-kpi-value">
            <CountUp value={low} />
          </span>
          <span className="crm-kpi-note">{summary.count ? `${formatPercent(low / summary.count)} dari semua penilaian` : "belum ada penilaian"}</span>
        </article>
      </div>

      {showInvites && (
        <p className="admin-muted crm-rise" style={{ "--i": 4 } as CSSProperties}>
          Ajakan ulasan terkirim bulan ini: <strong>{formatNumber(invitesSent)}</strong>
        </p>
      )}

      <section className="crm-card crm-section crm-rise" style={{ "--i": 4 } as CSSProperties}>
        <header>
          <h2>Sebaran nilai</h2>
          <span className="admin-muted">{formatNumber(summary.count)} penilaian</span>
        </header>
        <Meters
          rows={summary.perRating.map((row) => ({
            label: `${row.rating} bintang`,
            value: row.count,
            display: formatNumber(row.count),
            color: RATING_COLORS[row.rating],
          }))}
        />
      </section>

      <form className="crm-toolbar crm-section crm-rise" style={{ "--i": 5 } as CSSProperties} action={base} aria-label="Saring penilaian">
        <label>
          Cabang
          <select name="store" defaultValue={values.store}>
            <option value="">{storeScope ? "Semua cabang saya" : "Semua cabang"}</option>
            {stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Nilai
          <select name="rating" defaultValue={values.rating}>
            <option value={NEEDS_ACTION}>Perlu ditindak (nilai 1-3)</option>
            <option value="">Semua nilai</option>
            {[5, 4, 3, 2, 1].map((rating) => (
              <option key={rating} value={rating}>
                {rating} bintang
              </option>
            ))}
          </select>
        </label>
        <label>
          Dari
          <input type="date" name="from" defaultValue={values.from} />
        </label>
        <label>
          Sampai
          <input type="date" name="to" defaultValue={values.to} />
        </label>
        <button type="submit" className="admin-button">
          Terapkan
        </button>
        {filtered && (
          <Link href={base} className="admin-button admin-button-quiet admin-button-link">
            Hapus filter
          </Link>
        )}
      </form>

      <section className="crm-card crm-rise" style={{ "--i": 6, padding: "6px 8px" } as CSSProperties} aria-label="Daftar penilaian">
        {list.items.length === 0 ? (
          <div className="crm-empty">
            <strong>{filtered ? "Tidak ada penilaian yang cocok" : needsAction ? "Tidak ada penilaian yang perlu ditindak" : "Belum ada penilaian"}</strong>
            <span>
              {filtered
                ? "Coba rentang tanggal lain, atau hapus filter."
                : needsAction && summary.count
                  ? "Semua penilaian bernilai 4 atau 5. Pilih \"Semua nilai\" untuk melihatnya."
                : settings.enabled
                  ? "Tamu bisa memberi nilai dari halaman status setelah pesanannya selesai."
                  : "Form penilaian sedang dimatikan. Nyalakan di pengaturan di bawah."}
            </span>
          </div>
        ) : (
          <table className="crm-table feedback-table">
            <thead>
              <tr>
                <th scope="col">Nilai</th>
                <th scope="col">Komentar</th>
                <th scope="col">Pesanan</th>
                <th scope="col" className="crm-hide-sm">
                  Waktu
                </th>
                {showInvites && <th scope="col">Ajakan ulasan</th>}
              </tr>
            </thead>
            <tbody>
              {list.items.map((row, i) => (
                <tr key={row.id} className="crm-rise" style={{ "--i": Math.min(i, 12) } as CSSProperties}>
                  <td>
                    <span className="feedback-stars-text" data-tone={row.rating >= 4 ? "good" : row.rating === 3 ? "warn" : "bad"} aria-label={`${row.rating} dari 5`}>
                      {stars(row.rating)}
                    </span>
                  </td>
                  <td className="feedback-comment">
                    {row.comment ? <p>{row.comment}</p> : <span className="admin-muted">Tanpa komentar</span>}
                    {row.contactChannel && row.contactValue && (
                      <small className="feedback-contact">
                        Minta dihubungi lewat {CONTACT_LABELS[row.contactChannel] ?? row.contactChannel}: {row.contactValue}
                        {!row.contactMasked && contactLink(row.contactChannel, row.contactValue) && (
                          <a
                            href={contactLink(row.contactChannel, row.contactValue)!}
                            className="admin-button admin-button-link"
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Hubungi tamu pesanan ${row.orderNo} lewat ${CONTACT_LABELS[row.contactChannel] ?? row.contactChannel} (buka di tab baru)`}
                          >
                            Hubungi
                          </a>
                        )}
                      </small>
                    )}
                  </td>
                  <td>
                    {canOpenOrder ? (
                      <Link href={`/admin/m/${slug}/orders/${row.orderId}`}>{row.orderNo}</Link>
                    ) : (
                      <a href={`/order/${encodeURIComponent(slug)}/status/${row.orderId}`} target="_blank" rel="noopener noreferrer">
                        {row.orderNo}
                        <span className="sr-only"> (buka di tab baru)</span>
                      </a>
                    )}
                    <small className="feedback-meta">{row.storeName}</small>
                    <small className="feedback-meta feedback-show-sm">{formatDateTime(row.createdAt)}</small>
                  </td>
                  <td className="crm-hide-sm">{formatDateTime(row.createdAt)}</td>
                  {showInvites && (
                    <td>
                      <InviteCell invite={invites.get(row.orderId) ?? null} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {pages > 1 && (
        <nav className="crm-pager" aria-label="Halaman">
          {page > 1 ? <Link href={withQuery(base, { page: String(page - 1) })}>← Sebelumnya</Link> : <span />}
          <span className="admin-muted">
            Halaman {page} dari {pages}
          </span>
          {page < pages ? <Link href={withQuery(base, { page: String(page + 1) })}>Berikutnya →</Link> : <span />}
        </nav>
      )}

      <section className="crm-card crm-section crm-rise" style={{ "--i": 7 } as CSSProperties}>
        <header>
          <h2>Pengaturan penilaian</h2>
          <span className="crm-status" data-tone={settings.enabled ? "good" : "warn"}>
            {settings.enabled ? "Form aktif" : "Form mati"}
          </span>
        </header>
        {storeScope && <p className="admin-muted">Pengaturan ini berlaku untuk semua cabang, jadi akun Anda hanya bisa melihatnya.</p>}
        <ActionForm action={saveFeedbackSettingsAction.bind(null, slug)} className="admin-form">
          <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0 }}>
            <label className="admin-check">
              <input type="checkbox" name="isEnabled" defaultChecked={settings.enabled} /> Tampilkan form penilaian di halaman status pesanan yang sudah selesai
            </label>
            <div className="crm-fields">
              <label>
                <span>Link ulasan Google Maps Anda</span>
                <input name="reviewUrl" type="url" inputMode="url" defaultValue={settings.reviewUrl ?? ""} placeholder="https://g.page/r/…/review" maxLength={500} aria-describedby="review-url-hint" />
              </label>
            </div>
            <p id="review-url-hint" className="admin-muted">
              Harus diawali https://, misalnya link ulasan Google Maps cabang Anda. Tamu yang memberi nilai 4 atau 5 melihat tombol &ldquo;Tulis ulasan publik&rdquo; setelah
              mengirim. Kosongkan bila tidak dipakai.
            </p>
            {canWrite && <SubmitButton>Simpan pengaturan</SubmitButton>}
          </fieldset>
        </ActionForm>
      </section>
      <section className="crm-card crm-section crm-rise" style={{ "--i": 8 } as CSSProperties} aria-labelledby="review-invite-title">
        <header>
          <h2 id="review-invite-title">Ulasan Google</h2>
          <span className="crm-status" data-tone={reviewSettings.enabled ? "good" : "warn"}>
            {reviewSettings.enabled ? "Mengajak tamu" : "Mati"}
          </span>
        </header>
        <p className="admin-muted">Ajak tamu menulis ulasan di Google Maps cabang Anda.</p>
        {!canSetReview && <p className="admin-muted">Hanya owner yang bisa mengubah pengaturan ini.</p>}
        <ActionForm action={saveReviewInviteSettingsAction.bind(null, slug)} className="admin-form">
          <fieldset disabled={!canSetReview} style={{ border: 0, padding: 0, margin: 0 }}>
            <label className="admin-check">
              <input type="checkbox" name="reviewInviteOn" defaultChecked={reviewSettings.enabled} /> Ajak tamu ulas di Google
            </label>
            <div className="crm-fields">
              {stores.map((store) => (
                <label key={store.id}>
                  <span>Link ulasan Google · {store.name}</span>
                  <input name={`link:${store.id}`} type="url" inputMode="url" defaultValue={reviewSettings.links[store.id] ?? ""} placeholder="https://g.page/r/…/review" maxLength={500} />
                </label>
              ))}
            </div>
            <p className="admin-muted">Salin dari Google Business Profile, bagian Minta ulasan. Saklar bisa dinyalakan setelah paling sedikit satu link terisi; cabang tanpa link tidak mengajak.</p>
            <label>
              <span>Ajak siapa</span>
              <select name="reviewAudience" defaultValue={reviewSettings.audience}>
                <option value="all">Semua yang menilai</option>
                <option value="satisfied">Nilai 4-5 saja</option>
              </select>
            </label>
            <p className="admin-muted">
              Bawaannya semua yang menilai. Kebijakan Google melarang memilih-milih tamu yang diminta mengulas, jadi memilih nilai 4-5 saja berisiko melanggarnya. Nilai 1-3 tetap masuk &ldquo;Perlu ditindak&rdquo;.
            </p>
            <div>
              <strong>Pesan yang dikirim</strong>
              {(stores.some((store) => reviewSettings.links[store.id]) ? stores.filter((store) => reviewSettings.links[store.id]) : stores.slice(0, 1)).map((store) => (
                <p key={store.id} className="admin-muted" style={{ whiteSpace: "pre-line" }}>
                  <small>Contoh untuk {store.name}</small>
                  {"\n"}
                  {REVIEW_INVITE_BODY.replace("{{nama}}", "Rani").replace("{{cabang}}", store.name).replace("{{link}}", reviewSettings.links[store.id] ?? "https://g.page/r/…/review")}
                  {"\n"}Balas BERHENTI kalau tidak mau terima promo lagi.
                </p>
              ))}
            </div>
            <p className="admin-muted">
              Dikirim 1-24 jam setelah penilaian. Dihitung sebagai promo: hanya untuk tamu yang setuju terima promo, paling banyak 1 per 7 hari, pukul 09.00-20.00. Satu ajakan per pesanan, paling banyak satu per tamu per 90 hari.
              Tanpa hadiah untuk ulasan.
            </p>
            {canSetReview && <SubmitButton>Simpan</SubmitButton>}
          </fieldset>
        </ActionForm>
      </section>
    </>
  );
}

const INVITE_LABEL: Record<InviteView["status"], string> = { sent: "Terkirim", waiting: "Belum", skipped: "Tidak dikirim", expired: "Hangus" };
const INVITE_TONE: Record<InviteView["status"], string> = { sent: "good", waiting: "warn", skipped: "warn", expired: "bad" };

/** One rating's invite, in the words of the spec: status first, then why. */
function InviteCell({ invite }: { invite: InviteView | null }) {
  if (!invite) return <span className="admin-muted">–</span>;
  return (
    <>
      <span className="crm-status" data-tone={INVITE_TONE[invite.status]}>
        {INVITE_LABEL[invite.status]}
      </span>
      <small className="feedback-meta">{invite.status === "sent" && invite.sentAt ? `dikirim ${formatDateTime(invite.sentAt)}` : invite.note}</small>
    </>
  );
}
