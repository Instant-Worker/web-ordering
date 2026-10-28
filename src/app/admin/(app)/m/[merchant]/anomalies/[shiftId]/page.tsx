import Link from "next/link";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { MEMBER_REDEEM_REPEAT_AT, memberRedeemCount, NUMBER_EARN_REPEAT_AT } from "@/lib/anomaly/rules";
import { cashierNumbers, isOwner, shiftAnomalyDetail, shortDate } from "@/server/anomaly/shifts";
import { hasPermission } from "@/server/auth/policy";
import { isUuid } from "@/server/menu/validation";
import { canSeeApprovals, listShiftApprovals } from "@/server/reports/approvals";
import { requireReportAccess } from "../../_reports/access";
import { ApprovalCounts, ApprovalLog } from "../../_reports/ApprovalLog";
import { formatIdr } from "../../crm/_ui/format";
import { labelShiftAction } from "../actions";
import { LabelBadge } from "../LabelBadge";
import { canSeeCashierName, cashierLabel } from "../names";
import "../../crm/crm.css";
import "../../_reports/reports.css";

export const metadata = { title: "Shift kasir · Servana Studio" };

const CASH_MOVEMENT = { cash_in: "Kas masuk", cash_out: "Kas keluar" } as Record<string, string>;

export default async function ShiftAnomalyPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string; shiftId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug, shiftId } = await params;
  const query = await searchParams;
  if (!isUuid(shiftId)) notFound();
  const { db, scope, access } = await requireReportAccess(slug);
  const shift = await shiftAnomalyDetail(db, scope, shiftId);
  if (!shift) notFound();

  const back = new URLSearchParams();
  for (const key of ["from", "to", "store", "label"]) if (typeof query[key] === "string") back.set(key, query[key]);
  const time = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: shift.timezone });
  const dayTime = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: shift.timezone });
  const own = shift.cashierId === access.membershipId;
  // The owner may label their own shift (one-outlet warung): the same check labelShift makes.
  const canLabel =
    hasPermission(access, "staff.manage") && (!own || (access.membershipId !== null && (await isOwner(db, scope.merchantId, access.membershipId))));
  const diff = shift.cash.difference;
  const named = canSeeCashierName(access, scope, shift.storeId);
  // Without the name, who voided or discounted is left out too: it would name the cashier. The number
  // is the one the list shows.
  const cashier = named ? shift.cashierName : cashierLabel(await cashierNumbers(db, scope.merchantId, [shift.cashierId]), shift.cashierId);
  // The manager approval log (#299): the owner, a brand admin and the store's manager, never a cashier.
  // It names the cashier, so it also needs the name rule above.
  const approvals = named && canSeeApprovals(access, scope, shift.storeId)
    ? await listShiftApprovals(db, scope, {
        deviceId: shift.deviceId,
        cashierId: shift.cashierId,
        storeId: shift.storeId,
        openedAt: shift.openedAt,
        closedAt: shift.closedAt,
      })
    : null;

  return (
    <div className="crm reports">
      <Link href={`/admin/m/${slug}/anomalies?${back}`} className="reports-back">
        ← Kembali ke daftar
      </Link>
      <header className="crm-head crm-rise">
        <div>
          <h1>
            Shift {cashier}, {shortDate(shift.businessDate)}
          </h1>
          <p className="admin-muted">
            {shift.storeName} · {time.format(shift.openedAt)}
            {shift.closedAt && `-${time.format(shift.closedAt)}`} · skor {shift.score}/100
          </p>
        </div>
      </header>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 1 } as CSSProperties} aria-labelledby="why">
        <h2 id="why">{shift.flagged ? "Yang perlu dilihat" : "Tidak perlu dilihat"}</h2>
        {shift.reasons.length ? (
          <ul className="anomaly-reasons">
            {shift.reasons.map((r) => (
              <li key={r.signal}>{r.text}</li>
            ))}
          </ul>
        ) : (
          <p className="admin-muted">Angka shift ini masih dalam kisaran biasanya untuk kasir dan cabangnya.</p>
        )}
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 2 } as CSSProperties} aria-labelledby="label">
        <header>
          <h2 id="label">Penilaian</h2>
          <LabelBadge label={shift.label} />
        </header>
        {shift.label && shift.labeledAt && (
          <p className="admin-muted">
            {shift.selfLabeled ? "Dinilai sendiri oleh pemilik" : `Dinilai oleh ${shift.labeledByName ?? "staf"}`}, {dayTime.format(shift.labeledAt)}.
          </p>
        )}
        {canLabel ? (
          <ActionForm action={labelShiftAction.bind(null, slug, shift.shiftId)} className="anomaly-label-form" aria-label="Penilaian shift">
            <p className="admin-muted">
              {own
                ? "Ini shift Anda sendiri. Penilaian Anda dicatat sebagai \"dinilai sendiri\"."
                : "Setelah bicara dengan kasir, tandai hasilnya. Penilaian hanya dipakai untuk menyesuaikan tanda berikutnya dan tidak mengubah akun kasir."}
            </p>
            <div className="reports-actions">
              <SubmitButton name="label" value="wajar" variant={shift.label === "wajar" ? "primary" : "quiet"}>
                Wajar
              </SubmitButton>
              <SubmitButton name="label" value="perlu_dicek" variant={shift.label === "perlu_dicek" ? "primary" : "quiet"}>
                Perlu dicek
              </SubmitButton>
              {shift.label && (
                <SubmitButton name="label" value="" variant="quiet">
                  Hapus penilaian
                </SubmitButton>
              )}
            </div>
          </ActionForm>
        ) : (
          <p className="admin-muted">
            {own ? "Ini shift Anda sendiri; penilaiannya diberi oleh pemilik." : "Penilaian diberi oleh staf yang boleh mengatur staf (biasanya pemilik)."}
          </p>
        )}
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 3 } as CSSProperties} aria-labelledby="voids">
        <h2 id="voids">Item dibatalkan ({shift.voids.length})</h2>
        {shift.voids.length === 0 ? (
          <p className="admin-muted">Tidak ada.</p>
        ) : (
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col" className="crm-hide-sm">
                  Alasan
                </th>
                <th scope="col" className="crm-num">
                  Nilai
                </th>
              </tr>
            </thead>
            <tbody>
              {shift.voids.map((v, i) => (
                <tr key={`${v.orderId}-${i}`}>
                  <td>
                    <span className="reports-order">
                      <strong>
                        <Link href={`/admin/m/${slug}/orders/${v.orderId}`}>{v.orderNo}</Link> · {v.qty}× {v.name}
                      </strong>
                      <small>
                        {time.format(v.voidedAt)}
                        {named && v.voidedBy && ` · oleh ${v.voidedBy}`}
                        {v.guestOrder && " · pesanan tamu (QR)"}
                        {v.inWindow && " · dalam masa koreksi 2 menit, tanpa PIN"}
                        <span className="anomaly-show-sm">{v.reason && ` · ${v.reason}`}</span>
                      </small>
                    </span>
                  </td>
                  <td className="crm-hide-sm">{v.reason ?? "-"}</td>
                  <td className="crm-num">{formatIdr(v.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 4 } as CSSProperties} aria-labelledby="discounts">
        <h2 id="discounts">Diskon manual ({shift.discounts.length})</h2>
        {shift.discounts.length === 0 ? (
          <p className="admin-muted">Tidak ada.</p>
        ) : (
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col" className="crm-hide-sm">
                  Alasan
                </th>
                <th scope="col" className="crm-num">
                  Nilai
                </th>
              </tr>
            </thead>
            <tbody>
              {shift.discounts.map((d, i) => (
                <tr key={`${d.orderId}-${i}`}>
                  <td>
                    <span className="reports-order">
                      <strong>
                        <Link href={`/admin/m/${slug}/orders/${d.orderId}`}>{d.orderNo}</Link> · {d.name}
                      </strong>
                      {named && d.appliedBy ? (
                        <small>
                          oleh {d.appliedBy}
                          <span className="anomaly-show-sm">{d.reason && ` · ${d.reason}`}</span>
                        </small>
                      ) : (
                        d.reason && (
                          <small>
                            <span className="anomaly-show-sm">{d.reason}</span>
                          </small>
                        )
                      )}
                    </span>
                  </td>
                  <td className="crm-hide-sm">{d.reason ?? "-"}</td>
                  <td className="crm-num">{formatIdr(d.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {shift.doubleUsedVouchers.length > 0 && (
        <section className="crm-card crm-section crm-rise" style={{ "--i": 5 } as CSSProperties} aria-labelledby="double-used">
          <h2 id="double-used">Voucher terpakai ganda ({shift.doubleUsedVouchers.length})</h2>
          <p className="admin-muted">Pembayarannya lunas setelah vouchernya dipakai pesanan lain. Tamu tidak ditagih lagi.</p>
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col" className="crm-num">
                  Potongan
                </th>
              </tr>
            </thead>
            <tbody>
              {shift.doubleUsedVouchers.map((d) => (
                <tr key={`${d.orderId}-${d.code ?? d.name}`}>
                  <td>
                    <span className="reports-order">
                      <strong>
                        <Link href={`/admin/m/${slug}/orders/${d.orderId}`}>{d.orderNo}</Link> · {d.name}
                      </strong>
                      <small>{d.guestOrder ? "Pesanan tamu (QR)" : "Pesanan kasir"}</small>
                    </span>
                  </td>
                  <td className="crm-num">{formatIdr(d.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {shift.memberRedeems.length > 0 && (
        <section className="crm-card crm-section crm-rise" style={{ "--i": 5 } as CSSProperties} aria-labelledby="member-redeems">
          {/* The same count as the reason above it: uses, with removals named apart (QA M4 on #607). */}
          <h2 id="member-redeems">Voucher pelanggan berulang ({memberRedeemCount(shift.memberRedeems)})</h2>
          <p className="admin-muted">
            Voucher pelanggan yang dipakai di kasir untuk nomor yang sama, {MEMBER_REDEEM_REPEAT_AT} kali atau lebih dalam shift ini. Voucher yang dihapus lalu dipakai lagi tetap dihitung setiap kali dipakai. Nomornya disamarkan.
          </p>
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Nomor</th>
                <th scope="col">Tindakan</th>
                <th scope="col" className="crm-num">
                  Potongan
                </th>
              </tr>
            </thead>
            <tbody>
              {shift.memberRedeems.map((d, i) => (
                <tr key={`${d.orderId}-${d.action}-${i}`}>
                  <td>
                    <span className="reports-order">
                      <strong>
                        <Link href={`/admin/m/${slug}/orders/${d.orderId}`}>{d.orderNo}</Link> · {d.name}
                      </strong>
                      {d.appliedBy ? <small>Oleh {d.appliedBy}</small> : null}
                    </span>
                  </td>
                  <td>
                    Tamu {d.guest} · {d.phone}
                  </td>
                  <td>{d.action === "removed" ? "Dihapus" : "Dipakai"}</td>
                  <td className="crm-num">{d.action === "removed" ? `−${formatIdr(d.amount)}` : formatIdr(d.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {shift.numberEarnings.length > 0 && (
        <section className="crm-card crm-section crm-rise" style={{ "--i": 5 } as CSSProperties} aria-labelledby="number-earnings">
          <h2 id="number-earnings">Poin ke nomor yang diisi kasir ({shift.numberEarnings.length} pesanan)</h2>
          <p className="admin-muted">
            Pesanan selesai yang dapat poin atau stempel ke nomor yang diisi kasir, untuk nomor yang dapat dari {NUMBER_EARN_REPEAT_AT} pesanan atau lebih dalam shift ini, atau nomor HP staf atau nomor cabang. Pesanan dihitung di shift yang mengisi nomornya dan di shift yang menerima pembayarannya. Nomornya disamarkan.
          </p>
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Nomor</th>
                <th scope="col">Diisi lewat</th>
                <th scope="col" className="crm-num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {shift.numberEarnings.map((d) => (
                <tr key={d.orderId}>
                  <td>
                    <span className="reports-order">
                      <strong>
                        <Link href={`/admin/m/${slug}/orders/${d.orderId}`}>{d.orderNo}</Link>
                      </strong>
                      {d.attachedBy ? <small>Oleh {d.attachedBy}</small> : null}
                    </span>
                  </td>
                  <td>
                    Tamu {d.guest} · {d.phone}
                    {d.staff ? " · nomor staf atau cabang" : ""}
                  </td>
                  <td>
                    {d.source === "lookup" ? "Cari di Pelanggan" : d.source === "receipt" ? "Nomor lain (struk)" : "Keranjang"}
                    {d.given ? "" : " · di shift lain, dibayar di shift ini"}
                  </td>
                  <td className="crm-num">{formatIdr(d.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {shift.numberReplacements.length > 0 && (
        <section className="crm-card crm-section crm-rise" style={{ "--i": 5 } as CSSProperties} aria-labelledby="number-replacements">
          <h2 id="number-replacements">Nomor pesanan diganti ({shift.numberReplacements.length})</h2>
          <p className="admin-muted">
            Nomor pelanggan yang diganti di pesanan selama shift ini. Penggantian oleh kasir menandai shift; penggantian karena tamu membuktikan nomor barunya hanya dicatat. Nomornya disamarkan.
          </p>
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Dari</th>
                <th scope="col">Menjadi</th>
                <th scope="col">Lewat</th>
              </tr>
            </thead>
            <tbody>
              {shift.numberReplacements.map((d, i) => (
                <tr key={`${d.orderId}-${i}`}>
                  <td>
                    <span className="reports-order">
                      <strong>
                        <Link href={`/admin/m/${slug}/orders/${d.orderId}`}>{d.orderNo}</Link>
                      </strong>
                      {d.by ? <small>Oleh {d.by}</small> : null}
                    </span>
                  </td>
                  <td>{d.from}</td>
                  <td>{d.to}</td>
                  <td>{d.source === "lookup" ? "Cari di Pelanggan" : d.source === "receipt" ? "Nomor lain (struk)" : "Bukti tamu"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {approvals && (
        <section className="crm-card crm-section crm-rise" style={{ "--i": 6 } as CSSProperties} aria-labelledby="approvals">
          <h2 id="approvals">Persetujuan manajer ({approvals.entries.length})</h2>
          <ApprovalCounts byManager={approvals.byManager} />
          <ApprovalLog entries={approvals.entries} timezone={shift.timezone} orderHref={(orderId) => `/admin/m/${slug}/orders/${orderId}`} />
        </section>
      )}

      <section className="crm-card crm-section crm-rise" style={{ "--i": 7 } as CSSProperties} aria-labelledby="cash">
        <h2 id="cash">Kas</h2>
        <dl className="reports-totals">
          <dt>Kas awal</dt>
          <dd>{formatIdr(shift.cash.opening)}</dd>
          {shift.movements.map((m, i) => (
            <div key={i} className="anomaly-row">
              <dt>
                {CASH_MOVEMENT[m.type] ?? m.type}: {m.reason} ({time.format(m.createdAt)})
              </dt>
              <dd>{formatIdr(m.type === "cash_out" ? -m.amount : m.amount)}</dd>
            </div>
          ))}
          <dt>Seharusnya di laci</dt>
          <dd>{shift.cash.expected === null ? "-" : formatIdr(shift.cash.expected)}</dd>
          <dt>Dihitung kasir</dt>
          <dd>{shift.cash.counted === null ? "-" : formatIdr(shift.cash.counted)}</dd>
          <dt className="reports-grand">Selisih</dt>
          <dd className="reports-grand">{diff === null ? "-" : `${diff < 0 ? "kurang " : diff > 0 ? "lebih " : ""}${formatIdr(Math.abs(diff))}`}</dd>
        </dl>
        {shift.closingNote && (
          <figure className="anomaly-note">
            <blockquote>{shift.closingNote.text}</blockquote>
            <figcaption className="admin-muted">
              {/* Without the name, the author is left out: whoever closed may be the cashier. */}
              Catatan tutup shift{named && ` dari ${shift.closingNote.byName ?? "kasir"}`}, {dayTime.format(shift.closingNote.at)}
            </figcaption>
          </figure>
        )}
      </section>
    </div>
  );
}
