import { ArrowLeft } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { BUZZER_HOLDING_STATUSES, BUZZER_STALE_HOURS, buzzerHeldTooLong } from "@/lib/ordering/buzzer";
import { hasPermission } from "@/server/auth/policy";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment, type CSSProperties } from "react";
import { channelLabel, ORDER_STATUS, orderStatusLabel, PAYMENT_STATUS, SOURCE_LABELS, statusTone } from "@/lib/reports/labels";
import { orderTimeline } from "@/lib/reports/order-timeline";
import { canSeeApprovals, listOrderApprovals } from "@/server/reports/approvals";
import { filterQuery, parseOrderFilter } from "@/server/reports/filters";
import { getStudioOrder } from "@/server/reports/orders";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../../_reports/access";
import { refundRow } from "../../_reports/approval-amount";
import { ApprovalLog } from "../../_reports/ApprovalLog";
import { AfterWindowNote, VoidTag, voidTagOf } from "../../_reports/VoidTag";
import { formatIdr } from "../../crm/_ui/format";
import { changeBuzzerAction } from "../actions";
import "../../crm/crm.css";
import "../../_reports/reports.css";

export const metadata = { title: "Detail pesanan · Servana Studio" };

const ACTORS: Record<string, string> = { customer: "Tamu", staff: "Staf", system: "Sistem", pos: "POS", partner: "Mitra" };
const PAYMENT_ROW_STATUS: Record<string, string> = {
  paid: "Lunas",
  pending: "Menunggu",
  failed: "Gagal",
  expired: "Kedaluwarsa",
  cancelled: "Batal",
};

export default async function OrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string; orderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug, orderId } = await params;
  const query = await searchParams;
  const { db, scope, stores, access } = await requireReportAccess(slug);
  const order = await getStudioOrder(db, scope, orderId);
  if (!order) notFound();
  // The approval log: for the owner, a brand admin and the store's manager only, never a cashier (#299).
  const showApprovals = canSeeApprovals(access, scope, order.storeId);
  const approvals = showApprovals ? await listOrderApprovals(db, scope, order.id) : [];
  const afterKitchen = new Set(order.voidedAfterKitchen);
  const afterWindow = new Set(order.voidedAfterWindow);
  const anyAfterWindow = order.items.some((item) => item.voided && voidTagOf(afterKitchen.has(item.id), afterWindow.has(item.id)) === "window");

  // Back to the list with the filters the viewer came from.
  const store = typeof query.store === "string" ? query.store : null;
  const back = `/admin/m/${slug}/orders?${filterQuery(parseOrderFilter(query, todayFor(stores, store)))}`;
  const time = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: order.timezone });
  const at = (value: Date | string | null) => (value ? time.format(new Date(value)) : "-");
  // Staff who run the counter (`order.create`) set, change or release a number until the order is finished (R-BZ-05, PM part E).
  const buzzerEditable = hasPermission(access, "order.create") && (BUZZER_HOLDING_STATUSES as readonly string[]).includes(order.status);
  const buzzerStale = order.buzzerNumber !== null && buzzerHeldTooLong(order.placedAt);
  const status = ORDER_STATUS[order.status];
  const payment = PAYMENT_STATUS[order.paymentStatus];
  const [y, m, d] = order.businessDate.split("-").map(Number);
  const businessDate = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));

  const timeline = orderTimeline({ history: order.history, numberEvents: order.numberEvents, statusLabel: orderStatusLabel, actorLabel: (type) => ACTORS[type] });

  return (
    <div className="crm reports">
      <Link href={back} className="reports-back">
        <ArrowLeft size={18} aria-hidden="true" />
        Semua pesanan
      </Link>
      <header className="crm-head crm-rise">
        <div>
          <h1>Pesanan {order.orderNo}</h1>
          <p className="admin-muted">
            {order.storeName} · {channelLabel(order.channel)} · {SOURCE_LABELS[order.source] ?? order.source} · tanggal usaha {businessDate}
          </p>
        </div>
        <span className="reports-badges">
          <span className="crm-status" data-tone={statusTone(status?.tone)}>
            {status?.label ?? order.status}
          </span>
          <span className="crm-status" data-tone={statusTone(payment?.tone)}>
            {payment?.label ?? order.paymentStatus}
          </span>
        </span>
      </header>

      <dl className="crm-facts crm-rise" style={{ "--i": 1, marginBottom: 16 } as CSSProperties}>
        <div>
          <dt>Dipesan</dt>
          <dd>{at(order.placedAt)}</dd>
        </div>
        {order.queueNumber && (
          <div>
            <dt>No. antrean</dt>
            <dd>{order.queueNumber}</dd>
          </div>
        )}
        {order.buzzerNumber !== null && (
          <div>
            <dt>Nomor buzzer</dt>
            <dd>{order.buzzerNumber}</dd>
          </div>
        )}
        {order.table && (
          <div>
            <dt>Meja</dt>
            <dd>{order.table.code}</dd>
          </div>
        )}
        {order.customerName && (
          <div>
            <dt>Nama tamu</dt>
            <dd>{order.customerName}</dd>
          </div>
        )}
        {order.guestCount !== null && (
          <div>
            <dt>Jumlah tamu</dt>
            <dd>{order.guestCount}</dd>
          </div>
        )}
      </dl>

      {buzzerEditable ? (
        <section className="crm-card crm-rise" style={{ "--i": 1, padding: "12px 14px", marginBottom: 16 } as CSSProperties} aria-labelledby="judul-buzzer">
          <h2 id="judul-buzzer">Nomor buzzer</h2>
          {buzzerStale ? (
            <p className="admin-muted" role="status">
              Pesanan ini sudah lebih dari {BUZZER_STALE_HOURS} jam masih berjalan dan menahan nomor {order.buzzerNumber}. Kalau tamunya sudah pergi, lepas nomornya agar bisa dipakai pesanan lain.
              Pesanan tetap berjalan dan dipanggil dengan kode pesanan.
            </p>
          ) : null}
          <ActionForm action={changeBuzzerAction.bind(null, slug)} aria-label="Ubah nomor buzzer">
            <input type="hidden" name="orderId" value={order.id} />
            <label>
              {order.buzzerNumber === null ? "Isi nomor buzzer" : "Nomor buzzer"}
              <input name="buzzerNumber" inputMode="numeric" pattern="[0-9]*" maxLength={4} autoComplete="off" defaultValue={order.buzzerNumber ?? ""} />
            </label>
            <SubmitButton>Simpan nomor</SubmitButton>
            {order.buzzerNumber !== null ? (
              <SubmitButton variant="quiet" name="release" value="1">
                Lepas nomor
              </SubmitButton>
            ) : null}
          </ActionForm>
        </section>
      ) : null}

      <div className="crm-grid crm-two">
        <section className="crm-card crm-rise" style={{ "--i": 2 } as CSSProperties}>
          <header>
            <h2>Item</h2>
          </header>
          <ul className="reports-items">
            {order.items.map((item) => (
              <li key={item.id} data-voided={item.voided}>
                <span>
                  {item.qty} × {item.name}
                </span>
                <span className="crm-num">{formatIdr(item.lineTotal)}</span>
                {(item.options.length > 0 || item.note || item.voided) && (
                  <ul>
                    {item.options.map((option) => (
                      <li key={option.id}>
                        {option.groupName ? `${option.groupName}: ` : ""}
                        {option.name}
                        {option.lineTotal > 0 && ` (+${formatIdr(option.lineTotal)})`}
                      </li>
                    ))}
                    {item.note && <li>Catatan: {item.note}</li>}
                    {item.voided && (
                      <li>
                        Dibatalkan{item.voidReason ? `: ${item.voidReason}` : ""}
                        <VoidTag afterKitchen={afterKitchen.has(item.id)} afterWindow={afterWindow.has(item.id)} />
                      </li>
                    )}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {anyAfterWindow && <AfterWindowNote />}
          <dl className="reports-totals">
            <dt>Subtotal</dt>
            <dd>{formatIdr(order.subtotal)}</dd>
            {order.discounts.map((discount) => (
              <Fragment key={discount.id}>
                <dt>
                  Diskon · {discount.name}
                  {discount.reason?.trim() && <span className="reports-discount-note">Alasan: {discount.reason.trim()}</span>}
                  {discount.doubleUsed && (
                    <span className="reports-discount-note">Voucher terpakai ganda: vouchernya sudah dipakai pesanan lain sebelum pesanan ini lunas.</span>
                  )}
                </dt>
                <dd>−{formatIdr(discount.amount)}</dd>
              </Fragment>
            ))}
            {order.charges.map((charge, i) => (
              <Fragment key={`${charge.name}-${i}`}>
                <dt>
                  {charge.name}
                  {charge.isInclusive && " (sudah termasuk)"}
                </dt>
                <dd>{formatIdr(charge.amount)}</dd>
              </Fragment>
            ))}
            {order.roundingAmount !== 0 && (
              <>
                <dt>Pembulatan</dt>
                <dd>{formatIdr(order.roundingAmount)}</dd>
              </>
            )}
            {order.status === "cancelled" ? (
              <>
                {/* A cancelled order keeps what it was sold for; what it now comes to is Rp0 (QA round 1). */}
                <dt>Total semula</dt>
                <dd>{formatIdr(order.grandTotal)}</dd>
                <dt className="reports-grand">Total setelah batal</dt>
                <dd className="reports-grand">{formatIdr(0)}</dd>
              </>
            ) : (
              <>
                <dt className="reports-grand">Total</dt>
                <dd className="reports-grand">{formatIdr(order.grandTotal)}</dd>
              </>
            )}
            {order.refunds.map((refund) => (
              <Fragment key={refund.id}>
                <dt>
                  {refundRow(refund).label}
                  {refund.reason.trim() && <span className="reports-discount-note">Alasan: {refund.reason.trim()}</span>}
                </dt>
                <dd>{refundRow(refund).amount}</dd>
              </Fragment>
            ))}
          </dl>
          {order.notes && <p className="admin-muted">Catatan pesanan: {order.notes}</p>}
          {order.cancelReason && <p className="admin-muted">Alasan batal: {order.cancelReason}</p>}
        </section>

        <div className="crm-grid">
          <section className="crm-card crm-rise" style={{ "--i": 3 } as CSSProperties}>
            <header>
              <h2>Pembayaran</h2>
              {order.tableSessionId && <span className="admin-muted">dibayar lewat bill meja</span>}
            </header>
            {order.payments.length === 0 ? (
              <p className="admin-muted">Belum ada pembayaran untuk pesanan ini.</p>
            ) : (
              <table className="crm-table">
                <thead>
                  <tr>
                    <th scope="col">Metode</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="crm-num">
                      Jumlah
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {order.payments.map((p) => (
                    <tr key={p.id}>
                      <td>
                        {p.methodName}
                        {p.paidAt && <small className="admin-muted"> · {at(p.paidAt)}</small>}
                      </td>
                      <td>
                        <span className="crm-status" data-tone={p.status === "paid" ? "good" : p.status === "pending" ? "warn" : ""}>
                          {PAYMENT_ROW_STATUS[p.status] ?? p.status}
                        </span>
                      </td>
                      <td className="crm-num">{formatIdr(p.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="crm-card crm-rise" style={{ "--i": 4 } as CSSProperties}>
            <header>
              <h2>Aktivitas pesanan</h2>
            </header>
            {timeline.length === 0 ? (
              <p className="admin-muted">Belum ada aktivitas yang tercatat.</p>
            ) : (
              <ol className="crm-timeline">
                {timeline.map((item) => (
                  <li key={item.id}>
                    <span className="crm-timeline-dot" aria-hidden="true" />
                    <span>
                      <strong>{item.label}</strong>
                      <br />
                      <small className="admin-muted">
                        {item.actor}
                        {item.previousPhone && ` · dari ${item.previousPhone}`}
                        {item.note && ` · ${item.note}`}
                      </small>
                    </span>
                    <small className="admin-muted">{at(item.at)}</small>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>

      {showApprovals && (
        <section className="crm-card crm-section crm-rise" style={{ "--i": 5, marginTop: 16 } as CSSProperties} aria-labelledby="approvals">
          <h2 id="approvals">Persetujuan manajer ({approvals.length})</h2>
          <ApprovalLog entries={approvals} timezone={order.timezone} />
        </section>
      )}
    </div>
  );
}
