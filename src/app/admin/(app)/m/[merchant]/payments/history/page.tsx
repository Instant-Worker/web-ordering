import Link from "next/link";
import { HistoryFilters, PaymentRows, RefundQueue, type PaymentView, type QueueView } from "@/components/admin/PayHistory";
import { PayTabs } from "@/components/admin/PayTabs";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { payClientFor, type PayPage, type PayPaymentRow, type PayRefundRow } from "@/server/payments/pay/client";
import { HISTORY_RANGES, methodLabel, guestLeftPayments, LEFT_BY_GUEST_TEXT, orderNumbers, parseRange, parseStatusFilter, rangeStart, refundable, STATUS_FILTERS, statusChip, withDeadline } from "@/server/payments/pay/history";
import { accessibleStoreIds } from "@/server/stores/access";
import { completePayRefundAction, requestPayRefundAction } from "../pay/actions";
import { NOT_READY_TEXT, NOT_READY_TITLE, payFailureKind } from "../pay/setup";

export const metadata = { title: "Riwayat pembayaran · Servana Studio" };

const PAGE = 25;
const stamp = (iso: string) => new Date(iso).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Loaded = { payments: PayPage<PayPaymentRow>; waiting: PayRefundRow[]; done: PayRefundRow[] };
/** Why there is no history: the same three reasons, and the same words, as the Servana Pay tab (#1409). */
type Failure = { kind: keyof typeof NOT_READY_TEXT };

async function load(merchantId: string, range: ReturnType<typeof parseRange>, status: string, cursor: string | undefined): Promise<Loaded | Failure> {
  const pay = payClientFor(merchantId);
  if (!pay) return { kind: "not_configured" };
  try {
    const [payments, waiting, done] = await withDeadline(
      Promise.all([
        pay.listPayments({ from: rangeStart(range, Date.now()), status: status || undefined, cursor, limit: PAGE }),
        pay.listRefunds({ status: "pending_manual", limit: 100 }),
        pay.listRefunds({ status: "succeeded", mode: "manual", order: "desc", limit: 5 }),
      ]),
      20_000,
    );
    return { payments, waiting: waiting.data, done: done.data };
  } catch (error) {
    if (error instanceof PaymentProviderError) return { kind: payFailureKind(error) };
    throw error;
  }
}

export default async function PayHistoryPage({ params, searchParams }: { params: Promise<{ merchant: string }>; searchParams: Promise<{ range?: string; status?: string; cursor?: string }> }) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat pembayaran {access.merchantName}.</p>;
  }
  const db = getDb();
  // Pay lists by merchant, not by store, so only staff who see every store read the money of all of them.
  const allStores = (await accessibleStoreIds(db, access.merchantId, access.membershipId)) === null;
  const range = parseRange(query.range);
  const status = parseStatusFilter(query.status);
  const loaded = allStores ? await load(access.merchantId, range, status, query.cursor) : null;
  const data = loaded && "payments" in loaded ? loaded : null;

  const refs = data ? [...data.payments.data.map((p) => p.reference), ...[...data.waiting, ...data.done].map((r) => r.payment.reference)] : [];
  const orders = data ? await orderNumbers(db, access.merchantId, refs) : new Map<string, string>();
  const order = (reference: string) => orders.get(reference) ?? "-";
  const left = data ? await guestLeftPayments(db, access.merchantId, data.payments.data.map((p) => p.reference)) : new Set<string>();

  const rows: PaymentView[] = (data?.payments.data ?? []).map((p) => {
    const refunded = p.refunds.filter((r) => r.status === "succeeded").reduce((sum, r) => sum + r.amount, 0);
    return {
      id: p.payment_id,
      when: stamp(p.created_at),
      order: order(p.reference),
      method: methodLabel(p.method),
      amount: p.amount,
      paid: p.paid_amount ?? p.amount,
      chip: statusChip(p.status),
      cancelText: left.has(p.reference) ? LEFT_BY_GUEST_TEXT : p.cancel_reason_text,
      refunded,
      refundable: p.status === "paid" || p.status === "partially_refunded" ? refundable(p.paid_amount ?? p.amount, p.refunds) : 0,
      qris: p.method === "qris",
    };
  });
  const queue: QueueView[] = [...(data?.waiting ?? []), ...(data?.done ?? [])].map((r) => ({
    id: r.refund_id,
    order: order(r.payment.reference),
    amount: r.amount,
    paid: r.payment.paid_amount,
    when: stamp(r.created_at),
    done: r.completed ? { when: stamp(r.completed.at), by: r.completed.by, note: r.completed.note } : null,
  }));
  const more = data?.payments.next_cursor;
  const link = (cursor: string) => `?${new URLSearchParams({ range, ...(status ? { status } : {}), cursor })}`;

  return (
    <div data-ui-scope="">
      <header className="studio-page-head">
        <h1>Pembayaran</h1>
        <p>Pembayaran online lewat Servana Pay, refund, dan transfer balik yang menunggu.</p>
      </header>
      <PayTabs slug={slug} current="history" />

      {!allStores ? (
        <p className="studio-callout" role="note">Riwayat pembayaran online memuat semua toko, jadi hanya akun dengan akses ke semua toko yang bisa membukanya.</p>
      ) : !data ? (
        <p className="studio-callout" role="note">
          <strong>{NOT_READY_TITLE[(loaded as Failure).kind]}.</strong> {NOT_READY_TEXT[(loaded as Failure).kind]}
        </p>
      ) : (
        <>
          <section className="studio-section" aria-labelledby="judul-riwayat">
            <h2 id="judul-riwayat">Riwayat pembayaran</h2>
            <HistoryFilters ranges={HISTORY_RANGES} statuses={STATUS_FILTERS} range={range} status={status} />
            {rows.length === 0 ? <p className="admin-muted">Belum ada pembayaran online di rentang ini.</p> : <PaymentRows rows={rows} canRefund slug={slug} refund={requestPayRefundAction} />}
            {more ? <p><Link href={link(more)}>Muat pembayaran berikutnya</Link></p> : null}
          </section>

          <section className="studio-section" aria-labelledby="judul-antrean">
            <h2 id="judul-antrean">Refund manual QRIS</h2>
            <p className="admin-muted">Transfer uangnya ke tamu di luar Servana, lalu tandai selesai di sini. Servana tidak menyimpan nomor e-wallet atau rekening tamu.</p>
            {queue.length === 0 ? <p className="admin-muted">Tidak ada refund yang menunggu.</p> : <RefundQueue rows={queue} canComplete slug={slug} complete={completePayRefundAction} />}
          </section>
        </>
      )}
    </div>
  );
}
