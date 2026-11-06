import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { contactView } from "../_lib/contact";
import { hasPermission } from "@/server/auth/policy";
import { loadStoreNames } from "@/server/crm-bridge";
import { storesInScope } from "@/server/crm/scope";
import { getDb } from "@/server/db/client";
import { INVITE_UNSENT, NEEDS_ACTION, contactLink, getFeedbackSettings, listFeedback, parseFeedbackQuery, type FeedbackQuery } from "@/server/feedback/feedback";
import { saveFeedbackSettingsAction, saveReviewInviteSettingsAction, sendReviewInviteTestAction } from "../actions";
import { isOwner } from "@/server/anomaly/shifts";
import { crmDb } from "@/server/crm/db";
import { withStopLine } from "@/server/crm/wa-guard";
import { getReviewSettings, invitesForOrders, invitesSentSince, REVIEW_INVITE_BODY, type InviteView } from "@/server/crm/review-invite";
import { monthStart } from "@/server/crm/time";
import { guestLabel } from "@/lib/crm/guest-label";
import { ReviewInviteCard } from "../_ui/ReviewInviteCard";
import { formatDateTime } from "../_ui/format";

export const metadata = { title: "Penilaian tamu · Servana Studio" };

const PAGE_SIZE = 25;
const CONTACT_LABELS: Record<string, string> = { whatsapp: "WhatsApp", email: "Email" };

const stars = (rating: number) => "★".repeat(rating) + "☆".repeat(5 - rating);
const shortDate = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short" });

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
  // The page opens on what needs a reply: ratings 1-3 (#400). The chip "Semua" sends an empty rating; "Ajakan belum terkirim" sends `invite`.
  const { filter, values } = parseFeedbackQuery(query.rating === undefined && query.invite === undefined ? { ...query, rating: NEEDS_ACTION } : query, allowed);
  const page = Math.max(1, Math.min(10_000, Math.trunc(Number(query.page)) || 1));
  const c = crmDb(db);
  const [list, settings, reviewSettings, invitesSent, owner] = await Promise.all([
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
    // An empty `rating` is the chip "Semua", so it stays in the address (the page would open on "Perlu ditindak" without it).
    for (const [key, value] of Object.entries({ ...values, ...extra })) if (value || (key === "rating" && value !== undefined)) next.set(key, value);
    const qs = next.toString();
    return qs ? `${path}?${qs}` : path;
  };
  const pages = Math.max(1, Math.ceil(list.total / PAGE_SIZE));
  const needsAction = values.rating === NEEDS_ACTION;
  const unsent = values.invite === INVITE_UNSENT;
  const filtered = Boolean(values.store || (values.rating && !needsAction) || values.from || values.to);
  const stores = [...allowed].map((id) => ({ id, name: storeNames.get(id) ?? "" })).sort((a, b) => a.name.localeCompare(b.name, "id"));
  const chips = [
    { label: "Semua", href: withQuery(base, { rating: "", invite: "", page: "" }), current: !values.rating && !unsent },
    { label: "Perlu ditindak", href: withQuery(base, { rating: NEEDS_ACTION, invite: "", page: "" }), current: needsAction && !unsent },
    ...(showInvites ? [{ label: "Ajakan belum terkirim", href: withQuery(base, { rating: "", invite: INVITE_UNSENT, page: "" }), current: unsent }] : []),
  ];
  // The text a guest gets, with the stop line the pipeline adds cut off by what `withStopLine` appended, not by where a paragraph ends.
  const inviteSample = REVIEW_INVITE_BODY.replace("{{nama}}", "Rani");
  const reviewStores = stores.map((store) => ({ id: store.id, name: store.name, link: reviewSettings.links[store.id] ?? null }));

  return (
    <>
      <h1 className="admin-visually-hidden">Penilaian tamu</h1>
      <div className="feedback-page">
        {/* First in the page, so on a phone the card is at the top, and a column beside the list on desktop (design f2-ulasan-hp, f2-ulasan-desk). */}
        <div className="feedback-side crm-rise" style={{ "--i": 1 } as CSSProperties}>
          <ReviewInviteCard
            action={saveReviewInviteSettingsAction.bind(null, slug)}
            sendTest={sendReviewInviteTestAction.bind(null, slug)}
            enabled={reviewSettings.enabled}
            audience={reviewSettings.audience}
            stores={reviewStores}
            template={inviteSample}
            stopLine={withStopLine(inviteSample).slice(inviteSample.length).trim()}
            sentThisMonth={invitesSent}
            canEdit={canSetReview}
          />
        </div>

        <div className="feedback-main">
          <div className="feedback-bar crm-rise" style={{ "--i": 2 } as CSSProperties}>
            <nav className="feedback-chips" aria-label="Saring penilaian">
              {chips.map((chip) => (
                <Link key={chip.label} href={chip.href} className="feedback-chip" aria-current={chip.current ? "page" : undefined}>
                  {chip.label}
                </Link>
              ))}
            </nav>
            <a href={withQuery(`${base}/export`)} className="admin-button admin-button-quiet admin-button-link" download>
              Unduh CSV
            </a>
          </div>
          {storeScope && <p className="admin-muted">Hanya cabang yang Anda kelola.</p>}

          <details className="feedback-more crm-rise" style={{ "--i": 3 } as CSSProperties} open={filtered}>
            <summary>Saring cabang, nilai, dan tanggal</summary>
            <form className="crm-toolbar" action={base} aria-label="Saring penilaian lebih rinci">
              {unsent && <input type="hidden" name="invite" value={INVITE_UNSENT} />}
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
          </details>

          <section className="feedback-list crm-rise" style={{ "--i": 4 } as CSSProperties} aria-label="Daftar penilaian">
            {list.items.length === 0 ? (
              <div className="crm-card crm-empty">
                <strong>
                  {unsent ? "Tidak ada ajakan yang menunggu" : filtered ? "Tidak ada penilaian yang cocok" : needsAction ? "Tidak ada penilaian yang perlu ditindak" : "Belum ada penilaian"}
                </strong>
                <span>
                  {unsent
                    ? reviewSettings.enabled
                      ? "Semua ajakan sudah terkirim atau tidak dikirim."
                      : "Ajakan ulasan sedang mati. Nyalakan saklar di kartu Ulasan Google."
                    : filtered
                      ? "Coba rentang tanggal lain, atau hapus filter."
                      : needsAction
                        ? "Tidak ada nilai 1-3. Pilih \"Semua\" untuk melihat semua penilaian."
                        : settings.enabled
                          ? "Tamu bisa memberi nilai dari halaman status setelah pesanannya selesai."
                          : "Form penilaian sedang dimatikan. Nyalakan di pengaturan di bawah."}
                </span>
              </div>
            ) : (
              <table className="feedback-table">
                <thead>
                  <tr>
                    <th scope="col">Tamu</th>
                    <th scope="col">Nilai</th>
                    <th scope="col">Komentar</th>
                    {showInvites && <th scope="col">Ajakan ulasan</th>}
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((row, i) => (
                    <tr key={row.id} className="crm-rise" style={{ "--i": Math.min(i, 12) } as CSSProperties}>
                      <td className="feedback-guest">
                        <strong>{guestLabel(row.guestName)}</strong>
                        <small className="feedback-meta">
                          {row.storeName} · {shortDate.format(row.createdAt)} ·{" "}
                          {canOpenOrder ? (
                            <Link href={`/admin/m/${slug}/orders/${row.orderId}`}>{row.orderNo}</Link>
                          ) : (
                            <a href={`/order/${encodeURIComponent(slug)}/status/${row.orderId}`} target="_blank" rel="noopener noreferrer">
                              {row.orderNo}
                              <span className="admin-visually-hidden"> (buka di tab baru)</span>
                            </a>
                          )}
                        </small>
                      </td>
                      <td className="feedback-rating">
                        <span className="feedback-stars-text" data-tone={row.rating >= 4 ? "good" : row.rating === 3 ? "warn" : "bad"} role="img" aria-label={`${row.rating} dari 5`}>
                          {stars(row.rating)}
                        </span>
                      </td>
                      <td className="feedback-comment">
                        {row.comment ? <p>&ldquo;{row.comment}&rdquo;</p> : <span className="admin-muted">Tanpa komentar</span>}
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
                      {showInvites && (
                        <td className="feedback-invite">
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

          {/* Not in the design, kept on purpose: it is where the guest form is switched off and the guest's own "Tulis ulasan publik" link is set. */}
          <section className="crm-card crm-section crm-rise" style={{ "--i": 5 } as CSSProperties}>
            <header>
              <h2>Pengaturan penilaian</h2>
              <span className="crm-status" data-tone={settings.enabled ? "good" : "warn"}>
                {settings.enabled ? "Form aktif" : "Form mati"}
              </span>
            </header>
            {storeScope && <p className="admin-muted">Pengaturan ini berlaku untuk semua cabang, jadi akun Anda hanya bisa melihatnya.</p>}
            <ActionForm action={saveFeedbackSettingsAction.bind(null, slug)} className="admin-form">
              <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0 }}>
                <label className="studio-switch">
                  <input type="checkbox" role="switch" name="isEnabled" defaultChecked={settings.enabled} />
                  <span className="studio-switch-track" aria-hidden="true" />
                  <span>Tampilkan form penilaian di halaman status pesanan yang sudah selesai</span>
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
        </div>
      </div>
    </>
  );
}

const INVITE_LABEL: Record<InviteView["status"], string> = { sent: "Terkirim", waiting: "Belum", skipped: "Tidak dikirim", expired: "Hangus" };
const INVITE_TONE: Record<InviteView["status"], string> = { sent: "good", waiting: "warn", skipped: "warn", expired: "bad" };

/** One rating's invite, in the words of the spec: status first, then why. The label shows only on a phone, where the row is a card. */
function InviteCell({ invite }: { invite: InviteView | null }) {
  if (!invite) return <span className="admin-muted">–</span>;
  return (
    <>
      <span className="feedback-invite-label" aria-hidden="true">
        Ajakan ulasan
      </span>
      <span className="crm-status" data-tone={INVITE_TONE[invite.status]}>
        {INVITE_LABEL[invite.status]}
      </span>
      <small className="feedback-meta">{invite.status === "sent" && invite.sentAt ? `dikirim ${formatDateTime(invite.sentAt)}` : invite.note}</small>
    </>
  );
}
