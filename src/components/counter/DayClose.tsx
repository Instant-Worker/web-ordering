"use client";

import { ServingLoader, ServingSpinner } from "@/components/motion/ServingLoader";
import { Fragment, useRef, useState } from "react";
import { releasedHoldsNote } from "@/lib/counter/member-copy";
import { useCounter } from "./CounterProvider";
import { Sheet } from "./Sheet";
import { useBusy } from "./useBusy";
import { useResource } from "./useResource";
import { rupiah } from "./format";

/*
 * Tutup hari from the till (#157). The server already had it (ADR-014: `GET reports/day` shows the day
 * as it would close, `POST day-closings` writes the locked report); this is the screen that was missing.
 */

interface DayReport {
  businessDate: string;
  preview: boolean;
  version: number | null;
  orderCount: number;
  cancelledOrderCount: number;
  grossSales: number;
  discountTotal: number;
  /** Taxes and charges added on top of the price (inclusive ones are inside it already). */
  chargeTotal: number;
  /** The day's rounding, down below zero. */
  roundingTotal: number;
  netSales: number;
  paidTotal: number;
  voidItemCount: number;
  voidAmount: number;
  shiftCount: number;
  openShiftCount: number;
  cashExpected: number;
  cashCounted: number;
  cashDifference: number;
  /** Money that went back on the day's refunds (0071: a cash refund on the day of the drawer that gave it). */
  refundTotal: number;
  /** How many refunds make up `refundTotal`. */
  refundCount: number;
  payments: DayPayment[];
}

/** The day's sales lines, which add up to Penjualan bersih (#451, R-CTR-9-14). */
export type DaySalesFigures = Pick<
  DayReport,
  "orderCount" | "grossSales" | "discountTotal" | "chargeTotal" | "roundingTotal" | "netSales" | "cancelledOrderCount" | "voidItemCount" | "voidAmount"
>;

/**
 * The rows from kotor to bersih, shared by the day close and the shift screen so both read the same
 * (#451): Penjualan kotor, Diskon, Pajak & biaya, Pembulatan, then Penjualan bersih. A line that is zero
 * is left out, and so is kotor when an older server did not send it.
 */
export function SalesBreakdown({ gross, discount, charge, rounding, net }: { gross?: number; discount?: number; charge?: number; rounding?: number; net: number }) {
  const signed = (amount: number) => `${amount < 0 ? "−" : "+"}${rupiah(Math.abs(amount))}`;
  return (
    <>
      {gross !== undefined ? (
        <div>
          <dt>Penjualan kotor</dt>
          <dd>{rupiah(gross)}</dd>
        </div>
      ) : null}
      {discount !== undefined && discount !== 0 ? (
        <div>
          <dt>Diskon</dt>
          <dd>−{rupiah(discount)}</dd>
        </div>
      ) : null}
      {charge !== undefined && charge !== 0 ? (
        <div>
          <dt>Pajak &amp; biaya</dt>
          <dd>{signed(charge)}</dd>
        </div>
      ) : null}
      {rounding !== undefined && rounding !== 0 ? (
        <div>
          <dt>Pembulatan</dt>
          <dd>{signed(rounding)}</dd>
        </div>
      ) : null}
      <div className="c-grand">
        <dt>Penjualan bersih</dt>
        <dd>{rupiah(net)}</dd>
      </div>
    </>
  );
}

/**
 * Penjualan bersih is the day's grand totals, so it carries taxes, charges and rounding. Each is shown
 * above it, as in Studio's sales report, so kotor − diskon + pajak & biaya + pembulatan = bersih and the
 * manager can check the day from the till (#451). A line that is zero is left out.
 */
export function DaySales({ figures }: { figures: DaySalesFigures }) {
  return (
    <dl className="c-totals c-totals-plain">
      <div>
        <dt>Pesanan</dt>
        <dd>{figures.orderCount}</dd>
      </div>
      <SalesBreakdown gross={figures.grossSales} discount={figures.discountTotal} charge={figures.chargeTotal} rounding={figures.roundingTotal} net={figures.netSales} />
      {figures.cancelledOrderCount ? (
        <div>
          <dt>Pesanan batal (tidak dihitung)</dt>
          <dd>{figures.cancelledOrderCount}</dd>
        </div>
      ) : null}
      {figures.voidItemCount ? (
        <div>
          <dt>Item dibatalkan ({figures.voidItemCount})</dt>
          <dd>{rupiah(figures.voidAmount)}</dd>
        </div>
      ) : null}
    </dl>
  );
}

/** One way of paying on the day report: what it took, and what went back on it that day. */
export interface DayPayment {
  method: string;
  name: string;
  count: number;
  amount: number;
  refundAmount: number;
}

export function DayCloseButton() {
  const { snapshot } = useCounter();
  const [open, setOpen] = useState(false);
  if (!snapshot?.cashier.permissions.includes("report.read")) return null;
  return (
    <>
      <button type="button" className="c-btn c-btn-ghost" onClick={() => setOpen(true)}>
        Laporan hari ini dan tutup hari
      </button>
      {open ? <DayCloseSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function DayCloseSheet({ onClose }: { onClose: () => void }) {
  const { client, attempt, notify, snapshot } = useCounter();
  const { data: report, reload } = useResource<DayReport>("reports/day");
  const [withoutOpen, setWithoutOpen] = useState(false);
  const [closed, setClosed] = useState<DayReport | null>(null);
  const { busy, guard } = useBusy();
  // One key per close, so a retry after a lost answer does not write a second version.
  const key = useRef(client.newId());
  const canClose = snapshot?.cashier.permissions.includes("report.close_day") ?? false;
  const shown = closed ?? report;
  const blockedByShifts = Boolean(report && report.openShiftCount > 0 && !withoutOpen);

  async function close() {
    const done = await guard(() =>
      attempt(() => client.send<DayReport>("POST", "day-closings", withoutOpen ? { allowOpenShifts: true } : {}, key.current)),
    );
    if (done === undefined) return;
    key.current = client.newId();
    setClosed(done);
    notify("success", `Hari ditutup. Laporannya terkunci; tutup lagi nanti kalau ada pesanan terlambat.${releasedHoldsNote((done as { releasedVoucherHolds?: number }).releasedVoucherHolds)}`);
    reload();
  }

  return (
    <Sheet
      title={closed ? "Hari sudah ditutup" : "Laporan hari ini"}
      onClose={onClose}
      footer={
        closed ? (
          <button type="button" className="c-btn c-btn-primary c-btn-xl" onClick={onClose}>
            Selesai
          </button>
        ) : canClose ? (
          <button type="button" className="c-btn c-btn-danger c-btn-xl" disabled={busy || !report || blockedByShifts} onClick={() => void close()}>
            {busy ? <ServingSpinner /> : null}
            Tutup hari
          </button>
        ) : undefined
      }
    >
      {!shown ? (
        <div className="c-boot">
          <ServingLoader scene="cloche" size="sm" label="Menghitung hari ini…" />
        </div>
      ) : (
        <>
          <p className="c-muted">
            Tanggal usaha {shown.businessDate}
            {closed ? `, versi ${closed.version}` : ". Belum ditutup; angkanya sementara."}
          </p>
          <DaySales figures={shown} />
          <DayPayments payments={shown.payments} refundTotal={shown.refundTotal} refundCount={shown.refundCount} />
          {shown.shiftCount ? (
            <dl className="c-totals c-totals-plain">
              <div>
                <dt>Kas seharusnya</dt>
                <dd>{rupiah(shown.cashExpected)}</dd>
              </div>
              <div>
                <dt>Kas dihitung</dt>
                <dd>{rupiah(shown.cashCounted)}</dd>
              </div>
              <div>
                <dt>Selisih</dt>
                <dd>{rupiah(shown.cashDifference)}</dd>
              </div>
            </dl>
          ) : null}
          {!closed && report && report.openShiftCount > 0 ? (
            <div className="c-alert c-alert-warning" role="status">
              <h3>Masih ada {report.openShiftCount} shift terbuka</h3>
              <p>Tutup shift dulu supaya kas lacinya ikut dihitung. Atau tutup hari tanpa shift itu; kasnya dihitung saat hari ditutup lagi.</p>
              {canClose ? (
                <label className="c-switch">
                  <input type="checkbox" checked={withoutOpen} onChange={(e) => setWithoutOpen(e.target.checked)} />
                  Tutup hari tanpa shift yang masih terbuka
                </label>
              ) : null}
            </div>
          ) : null}
          {!closed && !canClose ? <p className="c-muted">Tutup hari butuh izin Tutup hari. Minta Owner atau Manajer toko.</p> : null}
        </>
      )}
    </Sheet>
  );
}

/**
 * The day's money per way of paying. Under a method, "dikembalikan" is what went back on its payments
 * that day and "bersih" what it kept, as on the shift screen; a cash refund given today for an earlier
 * day's payment is today's (0071, ADR-057), so a method with only refunds today has no "(0) Rp0" line and
 * its "bersih" is below zero. "Uang dikembalikan" carries how many refunds it adds up (review 5566600287).
 */
export function DayPayments({ payments, refundTotal, refundCount }: { payments: DayPayment[]; refundTotal: number; refundCount: number }) {
  if (!payments.length) return null;
  return (
    <>
      <h3>Pembayaran</h3>
      <dl className="c-totals c-totals-plain">
        {payments.map((p) => (
          <Fragment key={p.method}>
            {p.count || p.amount ? (
              <div>
                <dt>
                  {p.name} ({p.count})
                </dt>
                <dd>{rupiah(p.amount)}</dd>
              </div>
            ) : null}
            {p.refundAmount ? (
              <div className="c-totals-sub">
                <dt>{p.name} dikembalikan</dt>
                <dd>−{rupiah(p.refundAmount)}</dd>
              </div>
            ) : null}
            {p.refundAmount ? (
              <div className="c-totals-sub">
                <dt>{p.name} bersih</dt>
                <dd>{rupiah(p.amount - p.refundAmount)}</dd>
              </div>
            ) : null}
          </Fragment>
        ))}
        {refundTotal ? (
          <div>
            <dt>Uang dikembalikan ({refundCount})</dt>
            <dd>−{rupiah(refundTotal)}</dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}
