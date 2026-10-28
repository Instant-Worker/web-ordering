import { programTabLabel } from "@/lib/studio/crm-tabs";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { voucherDeniedNote } from "@/lib/crm/group-name";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { contactView } from "../../_lib/contact";
import { getDb } from "@/server/db/client";
import { ensureMerchantProgram, loadMenuIndex, loadStoreNames } from "@/server/crm-bridge";
import { contactFor, maskStaffEmail } from "@/server/crm/contact";
import { CONSENT_SOURCE_LABELS, emailOptInStatus, emailStatusKind, OPTIN_SKIP_LABELS, type OptInSkip } from "@/server/crm/email-optin";
import { getCustomer } from "@/server/crm/customers";
import { crmDb } from "@/server/crm/db";
import { listCustomerMessages, otpSendingAvailable, promoCapDays } from "@/server/crm/messaging";
import { listCustomerOrders } from "@/server/crm/orders";
import { listLedger } from "@/server/crm/points";
import { loyaltyWords } from "@/server/crm/labels";
import { StampProgress } from "../../_ui/LoyaltyFacts";
import { DEFAULT_PROGRAM } from "@/server/crm/program";
import { openStamps } from "@/server/crm/stamps";
import { GIVE_VOUCHER_DAYS } from "@/server/crm/give-voucher";
import { customerInterests } from "@/server/crm/recommendations";
import { listCustomerVouchers, listVoucherPrograms } from "@/server/crm/vouchers";
import {
  adjustPointsAction,
  eraseCustomerAction,
  issueVoucherAction,
  setConsentAction,
  updateProfileAction,
  voidVoucherAction,
} from "../../actions";
import { Ring } from "../../_ui/Charts";
import { GiveVoucher } from "../../_ui/GiveVoucher";
import { CountUp } from "../../_ui/CountUp";
import {
  ledgerLabels,
  MESSAGE_STATUS,
  SOURCE_LABELS,
  suppressedReasonLabel,
  avatarColor,
  customerSummary,
  favouritesLine,
  formatDate,
  formatDateTime,
  formatIdr,
  formatNumber,
  initials,
  skippedLine,
} from "../../_ui/format";

export const metadata = { title: "Pelanggan · Servana Studio" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ORDER_STATUS: Record<string, { label: string; tone: string }> = {
  completed: { label: "Selesai", tone: "good" },
  cancelled: { label: "Batal", tone: "bad" },
  refunded: { label: "Refund", tone: "bad" },
  expired: { label: "Kedaluwarsa", tone: "" },
};

const VOUCHER_STATUS: Record<string, string> = { active: "Aktif", used: "Terpakai", expired: "Kedaluwarsa", void: "Dibatalkan" };

const LEDGER_DOT: Record<string, string> = {
  earn: "var(--crm-good)",
  bonus: "var(--crm-good)",
  restore: "var(--crm-good)",
  redeem: "var(--crm-warm)",
  expire: "var(--crm-bad)",
  reverse: "var(--crm-bad)",
  adjust: "var(--crm-accent)",
};

export default async function CustomerPage({ params }: { params: Promise<{ merchant: string; customerId: string }> }) {
  const { merchant: slug, customerId } = await params;
  if (!UUID.test(customerId)) notFound();
  const { access, storeScope } = await requireCrmAccess(slug);
  const db = getDb();
  const crm = crmDb(db);
  const merchantId = access.merchantId;
  const now = new Date();
  // Staff who may only read CRM get phone and email masked by the query itself (#550).
  const view = contactView(access);
  const customer = await getCustomer(crm, merchantId, customerId, now, storeScope, view);
  if (!customer || customer.status === "merged") notFound();
  const canWrite = hasPermission(access, "crm.write");
  const canAdjust = hasPermission(access, "crm.points_adjust");
  const erased = customer.status === "erased";
  const [orders, ledger, vouchers, messages, interests, programs, stores, menu, capDays, loyalty, email] = await Promise.all([
    listCustomerOrders(crm, merchantId, customerId, 15, storeScope),
    listLedger(crm, merchantId, customerId, 15),
    listCustomerVouchers(crm, merchantId, customerId),
    listCustomerMessages(crm, merchantId, customerId, 15),
    customerInterests(crm, merchantId, customerId),
    listVoucherPrograms(crm, merchantId, storeScope),
    loadStoreNames(db, merchantId),
    canWrite && !erased ? loadMenuIndex(db, merchantId) : null,
    promoCapDays(crm, merchantId),
    // Not readProgram: the layout's row may not exist yet on a first visit (#575).
    ensureMerchantProgram(db, merchantId),
    emailOptInStatus(crm, merchantId, customerId, now),
  ]);
  // Stamp mode (#405) names the same ledger in stempel.
  const mode = loyalty?.mode ?? DEFAULT_PROGRAM.mode;
  const words = loyaltyWords(mode);
  const perCard = loyalty?.stampsPerCard ?? DEFAULT_PROGRAM.stampsPerCard;
  // A stamp card has no levels and counts live stamps only, as the guest card does (#573, review 5594572092).
  const stampMode = mode === "stamps";
  const liveStamps = stampMode ? await openStamps(crm, merchantId, customerId, now) : 0;
  const issuable = programs.filter((p) => p.isActive && !p.sharedCode);
  const progress = customer.nextTier ? customer.windowSpend / customer.nextTier.minSpend : 1;
  const consent = (channel: "whatsapp" | "email") => customer.consents.find((c) => c.channel === channel);
  const hasChannel = (kind: "phone" | "email") => customer.identities.some((i) => i.kind === kind);
  // Email promo status (#630, ADR-080): belum dikonfirmasi / aktif / berhenti, from the double opt-in.
  const emailKind = emailStatusKind(email);
  const shownEmail = (address: string | null) => (address ? (view === "full" ? address : maskStaffEmail(address)) : null);
  const emailState = {
    active: { label: "Aktif", tone: "good" },
    pending: { label: "Belum dikonfirmasi", tone: "warn" },
    stopped: { label: "Berhenti", tone: "bad" },
    none: { label: "Belum ada izin", tone: "" },
  }[emailKind];
  const emailNote =
    emailKind === "pending" && email.pending
      ? [
          shownEmail(email.pending.address),
          email.pending.expired ? `tautan kedaluwarsa ${formatDateTime(email.pending.expiresAt)}` : `tautan berlaku sampai ${formatDateTime(email.pending.expiresAt)}`,
          email.pending.skippedReason ? `email konfirmasi tidak dikirim: ${OPTIN_SKIP_LABELS[email.pending.skippedReason as OptInSkip] ?? email.pending.skippedReason}` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : email.consent
        ? [
            shownEmail(email.address),
            `${email.consent.granted ? "setuju" : "berhenti"} ${formatDate(email.consent.recordedAt)} lewat ${CONSENT_SOURCE_LABELS[email.consent.source] ?? email.consent.source}`,
            emailKind === "stopped" && email.consent.granted ? "alamat menolak email atau menandai spam" : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : emailKind === "stopped"
          ? "alamat menolak email atau menandai spam"
          : "Tamu bisa mengisi email dan memilih mau terima promo di Poin saya";
  // The store of the last visit is named only when the latest completed order shown is that visit.
  const lastCompleted = orders.find((o) => o.status === "completed");
  const lastStoreName =
    lastCompleted && customer.lastOrderAt && formatDate(lastCompleted.orderedAt) === formatDate(customer.lastOrderAt)
      ? (stores.get(lastCompleted.storeId) ?? null)
      : null;
  const summary = customerSummary({ orderCount: customer.orderCount, lastOrderAt: customer.lastOrderAt, lastStoreName, totalSpent: customer.totalSpent }, now);
  const favourites = favouritesLine(interests);
  const dishes = menu?.dishes.map((d) => ({ id: d.id, name: d.name })) ?? [];
  const favouriteDish = interests.find((item) => dishes.some((d) => d.id === item.dishId))?.dishId ?? null;
  const firstName = (customer.name ?? "").trim().split(/\s+/)[0] || "pelanggan ini";

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb crm-rise">
        <Link href={`/admin/m/${slug}/crm/customers`}>Pelanggan</Link> / <span>{customer.name ?? "Tanpa nama"}</span>
      </nav>

      <section className="crm-card crm-profile crm-rise" style={{ "--i": 1 } as CSSProperties}>
        <span className="crm-avatar crm-avatar-lg" style={{ "--avatar": avatarColor(customer.id) } as CSSProperties} aria-hidden="true">
          {initials(customer.name)}
        </span>
        <div>
          <h1 style={{ marginBottom: 4 }}>{erased ? "Data dihapus" : (customer.name ?? "Tanpa nama")}</h1>
          <p className="crm-summary-meta">
            {customer.isTest && (
              <span className="crm-chip" style={{ "--chip": "var(--crm-warm)" } as CSSProperties} title="Tidak masuk laporan. Pesan hanya ke alamat di daftar uji.">
                Pelanggan uji
              </span>
            )}
            {!stampMode && customer.tier && <span className="crm-chip" style={{ "--chip": customer.tier.color } as CSSProperties}>{customer.tier.name}</span>}
            {customer.identities.map((identity) => (
              <span key={identity.id}>
                {view === "full" ? contactFor(identity.kind, identity.value, "full") : identity.value}
                {identity.verifiedAt && (
                  <span className="crm-status" data-tone="good" style={{ marginLeft: 6 }}>
                    terverifikasi
                  </span>
                )}
              </span>
            ))}
            <span>terdaftar {formatDate(customer.createdAt)}</span>
          </p>
        </div>
        {!stampMode && customer.tier && (
          <Ring
            value={progress}
            color={customer.nextTier?.color ?? customer.tier.color}
            title={customer.nextTier ? customer.nextTier.name : "Level tertinggi"}
            caption={
              customer.nextTier
                ? `kurang ${formatIdr(Math.max(0, customer.nextTier.minSpend - customer.windowSpend))}${storeScope ? " (semua cabang)" : ""}`
                : `${customer.tier.earnMultiplier}x poin`
            }
          />
        )}
      </section>

      <div className="crm-grid crm-two crm-section">
        <div className="crm-grid">
          <section className="crm-card crm-rise" style={{ "--i": 2 } as CSSProperties} aria-labelledby="crm-person-summary">
            <header>
              <h2 id="crm-person-summary">Ringkasan orang ini</h2>
              {storeScope && <span className="admin-muted">semua cabang</span>}
            </header>
            <p>{summary}</p>
            {favourites && <p className="admin-muted">{favourites}</p>}
          </section>

          <section className="crm-card crm-rise" style={{ "--i": 3 } as CSSProperties} aria-labelledby="crm-person-orders">
            <header>
              <h2 id="crm-person-orders">Pesanan</h2>
              <span className="admin-muted">
                {orders.length ? `${orders.length} terakhir` : ""}
                {storeScope ? `${orders.length ? " · " : ""}di cabang Anda` : ""}
              </span>
            </header>
            {orders.length === 0 ? (
              <p className="admin-muted">Belum ada pesanan.</p>
            ) : (
              <ul className="crm-timeline">
                {orders.map((order, i) => {
                  const status = ORDER_STATUS[order.status] ?? { label: "Berjalan", tone: "warn" };
                  const store = stores.size > 1 ? stores.get(order.storeId) : undefined;
                  return (
                    <li key={order.id} style={{ "--i": i } as CSSProperties}>
                      <span className="crm-timeline-dot" style={{ "--dot": `var(--crm-${status.tone || "muted"})` } as CSSProperties} />
                      <span>
                        <strong>{order.items.map((item) => `${item.qty > 1 ? `${item.qty}x ` : ""}${item.name}`).join(", ") || order.orderNo}</strong>
                        <br />
                        <small className="admin-muted">
                          {formatDateTime(order.orderedAt)}
                          {store && ` · ${store}`} · {SOURCE_LABELS[order.source] ?? order.source} · {order.orderNo}
                          {order.pointsEarned > 0 && ` · +${order.pointsEarned} ${words.unit}`}
                        </small>
                      </span>
                      <span className="crm-num">
                        {formatIdr(order.grandTotal - order.refundedAmount)}
                        <br />
                        <span className="crm-status" data-tone={status.tone}>
                          {status.label}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="crm-card crm-rise" style={{ "--i": 4 } as CSSProperties} aria-labelledby="crm-person-points">
            <header>
              <h2 id="crm-person-points">{words.title}</h2>
              {storeScope && <span className="admin-muted">semua cabang</span>}
            </header>
            {mode === "stamps" ? (
              <p className="crm-points-line">
                <StampProgress live={liveStamps} perCard={perCard} />
              </p>
            ) : (
              <p className="crm-points-line">
                <strong>
                  <CountUp value={customer.pointsBalance} /> poin
                </strong>{" "}
                <span className="admin-muted">
                  ≈ <CountUp value={customer.pointsValue} format="rupiah" />
                </span>
              </p>
            )}
            {customer.nextExpiry && (
              <p className="admin-muted">
                {formatNumber(customer.nextExpiry.points)} {words.unit} hangus {formatDate(customer.nextExpiry.expiresAt)}
              </p>
            )}
            <details className="crm-details" style={{ marginTop: 12 }}>
              <summary>{words.history}</summary>
              <div className="crm-details-body">
                {ledger.length === 0 ? (
                  <p className="admin-muted">{words.none}</p>
                ) : (
                  <ul className="crm-timeline">
                    {ledger.map((entry, i) => (
                      <li key={entry.id} style={{ "--i": i } as CSSProperties}>
                        <span className="crm-timeline-dot" style={{ "--dot": LEDGER_DOT[entry.kind] } as CSSProperties} />
                        <span>
                          <strong>{ledgerLabels(mode)[entry.kind] ?? entry.kind}</strong>
                          {entry.status === "held" && (
                            <span className="crm-status crm-live" data-tone="warn" style={{ marginLeft: 6 }}>
                              ditahan
                            </span>
                          )}
                          <br />
                          <small className="admin-muted">
                            {formatDateTime(entry.createdAt)}
                            {entry.orderNo && ` · ${entry.orderNo}`}
                            {entry.expiresAt && ` · berlaku s.d. ${formatDate(entry.expiresAt)}`}
                            {entry.note && ` · ${entry.note}`}
                          </small>
                        </span>
                        {/* A refund that found no points left writes 0 (#370): no colour, the note says what was short. */}
                        <span className={`crm-num ${entry.points > 0 ? "crm-plus" : entry.points < 0 ? "crm-minus" : ""}`}>
                          {entry.points > 0 ? "+" : ""}
                          {formatNumber(entry.points)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
            {canAdjust && !erased && (
              <details className="crm-details">
                <summary>Tambah atau kurangi {words.unit}</summary>
                <div className="crm-details-body">
                  <ActionForm action={adjustPointsAction.bind(null, slug, customerId)} className="admin-form" resetOnSave>
                    <div className="crm-fields">
                      <fieldset className="crm-choices">
                        <legend>Arah</legend>
                        <label>
                          <input type="radio" name="direction" value="plus" defaultChecked /> Tambah
                        </label>
                        <label>
                          <input type="radio" name="direction" value="minus" /> Kurangi
                        </label>
                      </fieldset>
                      <label>
                        <span>Jumlah {words.unit}</span>
                        <input name="points" inputMode="numeric" required />
                      </label>
                    </div>
                    <label>
                      <span>Alasan</span>
                      <input name="note" maxLength={200} required placeholder="Contoh: kompensasi pesanan telat" />
                    </label>
                    <SubmitButton>Simpan penyesuaian</SubmitButton>
                  </ActionForm>
                </div>
              </details>
            )}
          </section>
        </div>

        <div className="crm-grid">
          <section className="crm-card crm-rise" style={{ "--i": 5 } as CSSProperties} aria-labelledby="crm-person-vouchers">
            <header>
              <h2 id="crm-person-vouchers">Voucher</h2>
            </header>
            <div className="crm-grid">
              {vouchers.length === 0 && <p className="admin-muted">Belum punya voucher.</p>}
              {vouchers.map((v) => (
                <div key={v.id} className="crm-voucher" data-status={v.status}>
                  <span>
                    <strong>{v.name}</strong>
                    <br />
                    <small className="admin-muted">
                      {VOUCHER_STATUS[v.status]} · {v.status === "used" ? `dipakai ${formatDate(v.usedAt)}` : `berlaku sampai ${formatDate(v.expiresAt)}`}
                    </small>
                  </span>
                  <code>{v.code}</code>
                  {canWrite && v.status === "active" && (
                    <ActionForm action={voidVoucherAction.bind(null, slug)} confirm={`Batalkan voucher ${v.code}?`} announceSaved={false}>
                      <input type="hidden" name="voucherId" value={v.id} />
                      <SubmitButton variant="quiet">Batalkan</SubmitButton>
                    </ActionForm>
                  )}
                </div>
              ))}
            </div>
            {!erased &&
              (canWrite ? (
                <>
                  <GiveVoucher
                    slug={slug}
                    customerId={customerId}
                    firstName={firstName}
                    dishes={dishes}
                    defaultDishId={favouriteDish}
                    validDays={GIVE_VOUCHER_DAYS}
                    guestCanUse={otpSendingAvailable()}
                  />
                  {issuable.length > 0 && (
                    <details className="crm-details" style={{ marginTop: 12 }}>
                      <summary>Beri voucher dari {programTabLabel(mode)}</summary>
                      <div className="crm-details-body">
                        <ActionForm action={issueVoucherAction.bind(null, slug, customerId)} className="admin-form crm-toolbar">
                          <label className="crm-search">
                            Voucher
                            <select name="programId" required defaultValue="">
                              <option value="" disabled>
                                Pilih voucher
                              </option>
                              {issuable.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <SubmitButton>Beri</SubmitButton>
                        </ActionForm>
                      </div>
                    </details>
                  )}
                </>
              ) : (
                <p className="admin-muted">{voucherDeniedNote(access.roleName)}</p>
              ))}
          </section>

          <section className="crm-card crm-rise" style={{ "--i": 6 } as CSSProperties} aria-labelledby="crm-person-messages">
            <header>
              <h2 id="crm-person-messages">Pesan</h2>
              <span className="admin-muted">mau terima promo, sesuai UU PDP</span>
            </header>
            {(["whatsapp", "email"] as const).map((channel) => {
              const current = consent(channel);
              const available = hasChannel(channel === "whatsapp" ? "phone" : "email");
              if (channel === "email") {
                return (
                  <div key={channel} className="crm-toolbar" style={{ justifyContent: "space-between", alignItems: "center" }}>
                    <span>
                      <strong>Mau terima promo lewat email</strong>{" "}
                      <span className="crm-status" data-tone={emailState.tone}>
                        {emailState.label}
                      </span>
                      <br />
                      <small className="admin-muted">{emailNote}</small>
                    </span>
                    {/* Studio only records a stop: email promos need the guest's own confirmation (ADR-080). */}
                    {canWrite && current?.granted && !erased && (
                      <ActionForm action={setConsentAction.bind(null, slug, customerId)} announceSaved={false}>
                        <input type="hidden" name="channel" value="email" />
                        <input type="hidden" name="granted" value="false" />
                        <SubmitButton variant="quiet">Catat tidak mau terima promo</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                );
              }
              return (
                <div key={channel} className="crm-toolbar" style={{ justifyContent: "space-between", alignItems: "center" }}>
                  <span>
                    <strong>Mau terima promo lewat {channel === "whatsapp" ? "WhatsApp" : "email"}</strong>
                    <br />
                    <small className="admin-muted">
                      {!available
                        ? "Belum ada kontak"
                        : current
                          ? `${current.granted ? "Ya" : "Tidak"} · dicatat ${formatDate(current.recordedAt)} lewat ${current.source}`
                          : "Belum pernah ditanya"}
                    </small>
                  </span>
                  {canWrite && available && !erased && (
                    <ActionForm action={setConsentAction.bind(null, slug, customerId)} announceSaved={false}>
                      <input type="hidden" name="channel" value={channel} />
                      <input type="hidden" name="granted" value={current?.granted ? "false" : "true"} />
                      <SubmitButton variant="quiet">{current?.granted ? "Catat tidak mau terima promo" : "Catat mau terima promo"}</SubmitButton>
                    </ActionForm>
                  )}
                </div>
              );
            })}
            {messages.length === 0 ? (
              <p className="admin-muted">Belum ada pesan terkirim.</p>
            ) : (
              <ul className="crm-timeline">
                {messages.map((m, i) => {
                  const status = MESSAGE_STATUS[m.status] ?? { label: m.status, tone: "" };
                  const skipped = skippedLine(m, capDays);
                  return (
                    <li key={m.id} style={{ "--i": i } as CSSProperties}>
                      <span className="crm-timeline-dot" />
                      <span>
                        <strong>{m.source}</strong>
                        <br />
                        <small className="admin-muted">
                          {m.channel === "whatsapp" ? "WhatsApp" : "Email"} · {formatDateTime(m.createdAt)}
                          {m.suppressedReason && !skipped && ` · ${suppressedReasonLabel(m.suppressedReason)}`}
                        </small>
                        {skipped && (
                          <>
                            <br />
                            <small>{skipped}</small>
                          </>
                        )}
                      </span>
                      <span className="crm-status" data-tone={status.tone}>
                        {status.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {canWrite && !erased && (
            <section className="crm-card crm-rise" style={{ "--i": 7 } as CSSProperties} aria-labelledby="crm-person-more">
              <header>
                <h2 id="crm-person-more">Lainnya</h2>
              </header>
              <details className="crm-details">
                <summary>Ubah nama dan tanggal lahir</summary>
                <div className="crm-details-body">
                  <ActionForm action={updateProfileAction.bind(null, slug, customerId)} className="admin-form">
                    <div className="crm-fields">
                      <label>
                        <span>Nama</span>
                        <input name="name" defaultValue={customer.name ?? ""} maxLength={80} />
                      </label>
                      <label>
                        <span>
                          Tanggal lahir <small>untuk ucapan ulang tahun</small>
                        </span>
                        <input type="date" name="birthDate" defaultValue={customer.birthDate ?? ""} />
                      </label>
                    </div>
                    <SubmitButton>Simpan</SubmitButton>
                  </ActionForm>
                </div>
              </details>
              <details className="crm-details">
                <summary>Hapus data pribadi</summary>
                <div className="crm-details-body">
                  <p className="admin-muted">
                    Untuk permintaan pelanggan sesuai UU PDP. Nama, nomor HP, email, dan tanggal lahir dihapus, {words.unit} hangus, voucher dibatalkan.
                    Angka penjualan tetap tercatat tanpa identitas. Tidak bisa dibatalkan.
                  </p>
                  <ActionForm action={eraseCustomerAction.bind(null, slug, customerId)} className="admin-form">
                    <label>
                      <span>Ketik HAPUS untuk mengonfirmasi</span>
                      <input name="confirm" autoComplete="off" required />
                    </label>
                    <SubmitButton variant="danger">Hapus data pelanggan</SubmitButton>
                  </ActionForm>
                </div>
              </details>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
