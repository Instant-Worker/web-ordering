import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { listPosFollowups } from "@/server/pos/followups";
import type { CSSProperties } from "react";
import { BUZZER_STALE_HOURS, buzzerStale } from "@/lib/ordering/buzzer";
import { channelLabel, ORDER_STATUS, PAYMENT_STATUS, statusTone } from "@/lib/reports/labels";
import { filterQuery, parseOrderFilter, parsePage } from "@/server/reports/filters";
import { listMerchantPaymentMethods, listStudioOrders } from "@/server/reports/orders";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { ReportFilters } from "../_reports/ReportFilters";
import { formatIdr, formatNumber } from "../crm/_ui/format";
import "../crm/crm.css";
import "../_reports/reports.css";
import { markPosFollowupAction } from "./actions";

export const metadata = { title: "Pesanan · Servana Studio" };

/** "2026-10-01 23:30" (store time) as "1 Okt, 23.30". */
function shortLocal(local: string): string {
  const [date, time] = local.split(" ");
  const [y, m, d] = date.split("-").map(Number);
  const month = new Intl.DateTimeFormat("id-ID", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
  return `${d} ${month}, ${time.replace(":", ".")}`;
}

export default async function OrdersPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { db, scope, stores, access } = await requireReportAccess(slug);
  const store = typeof query.store === "string" ? query.store : null;
  const filter = parseOrderFilter(query, todayFor(stores, store));
  const page = parsePage(query);
  const [result, methods, followups] = await Promise.all([
    listStudioOrders(db, scope, filter, page),
    listMerchantPaymentMethods(db, access.merchantId),
    listPosFollowups(db, { merchantId: access.merchantId, membershipId: access.membershipId, permissions: access.permissions }),
  ]);
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const base = `/admin/m/${slug}/orders`;
  const qs = filterQuery(filter);
  const pageLink = (p: number) => {
    const next = new URLSearchParams(qs);
    if (p > 1) next.set("page", String(p));
    return `${base}?${next}`;
  };
  const showStore = stores.length > 1;

  return (
    <div className="crm reports">
      <header className="crm-head crm-rise">
        <div>
          <h1>Pesanan</h1>
          <p className="admin-muted">
            Pesanan dari Servana Order dan Counter. Tanggal mengikuti hari usaha toko dan jam toko, sama seperti tutup hari di Counter.
            {scope.storeIds && " Hanya toko yang Anda kelola."}
          </p>
        </div>
      </header>

      {followups.length ? (
        <section className="crm-card crm-rise" style={{ "--i": 1, padding: "12px 14px" } as CSSProperties} aria-labelledby="judul-ubah-pos">
          <h2 id="judul-ubah-pos">Ubah di POS</h2>
          <p className="admin-muted">
            Item atau pesanan ini dibatalkan di Counter setelah masuk ke POS. Ubah juga di POS, lalu tandai di sini. Laporan Servana sudah mencatat
            pembatalan dan pengembalian uangnya.
          </p>
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Pesanan</th>
                <th scope="col">Yang diubah</th>
                <th scope="col" className="crm-hide-sm">
                  Dicatat
                </th>
                <th scope="col">
                  <span className="sr-only">Tindakan</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {followups.map((row) => (
                <tr key={row.id}>
                  <td>
                    {row.orderNo}
                    {showStore ? (
                      <>
                        <br />
                        <small className="admin-muted">{row.storeName}</small>
                      </>
                    ) : null}
                  </td>
                  <td>{row.detail}</td>
                  <td className="crm-hide-sm">
                    {row.createdAt.toLocaleString("id-ID", { timeZone: row.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </td>
                  <td>
                    <ActionForm
                      action={markPosFollowupAction.bind(null, slug)}
                      aria-label={`Tandai pesanan ${row.orderNo} sudah diubah di POS`}
                      confirm={`Pesanan ${row.orderNo} sudah diubah di POS?`}
                    >
                      <input type="hidden" name="id" value={row.id} />
                      <input type="hidden" name="storeId" value={row.storeId} />
                      <SubmitButton>Sudah diubah</SubmitButton>
                    </ActionForm>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      <ReportFilters action={base} filter={filter} stores={stores} methods={methods} exportHref={`${base}/export?${qs}`} submitLabel="Tampilkan" />

      <p className="reports-note" aria-live="polite">
        {formatNumber(result.soldCount)} dari {formatNumber(result.total)} pesanan · {formatIdr(result.soldAmount)} terjual
        {result.awaitingCount > 0 ? (
          <>
            <br />
            {formatIdr(result.awaitingAmount)} masih menunggu pembayaran
          </>
        ) : null}
      </p>

      <section className="crm-card crm-rise" style={{ "--i": 2, padding: "6px 8px" } as CSSProperties} aria-label="Daftar pesanan">
        {result.items.length === 0 ? (
          <div className="crm-empty">
            <strong>Tidak ada pesanan</strong>
            <span>Tidak ada pesanan yang cocok dengan filter ini. Coba rentang tanggal lain atau kosongkan filter.</span>
          </div>
        ) : (
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Pesanan</th>
                <th scope="col" className="crm-hide-sm">
                  Cara pesan
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="crm-hide-sm">
                  Dibayar dengan
                </th>
                <th scope="col" className="crm-num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((o, i) => {
                const status = ORDER_STATUS[o.status];
                const payment = PAYMENT_STATUS[o.paymentStatus];
                return (
                  <tr key={o.id} className="crm-rise" style={{ "--i": Math.min(i, 12) } as CSSProperties}>
                    <td>
                      <Link href={`${base}/${o.id}?${qs}`} className="reports-order">
                        <strong>{o.orderNo}</strong>
                        <small>
                          {shortLocal(o.placedLocal)}
                          {showStore && ` · ${o.storeName}`}
                          {o.tableCode && ` · Meja ${o.tableCode}`}
                          {o.buzzerNumber !== null && ` · Buzzer ${o.buzzerNumber}`}
                        </small>
                      </Link>
                    </td>
                    <td className="crm-hide-sm">{channelLabel(o.channel)}</td>
                    <td>
                      <span className="reports-badges">
                        <span className="crm-status" data-tone={statusTone(status?.tone)}>
                          {status?.label ?? o.status}
                        </span>
                        <span className="crm-status" data-tone={statusTone(payment?.tone)}>
                          {payment?.label ?? o.paymentStatus}
                        </span>
                        {buzzerStale(o) ? (
                          <span className="crm-status" data-tone="warn" title={`Menahan nomor buzzer ${o.buzzerNumber} lebih dari ${BUZZER_STALE_HOURS} jam. Buka pesanan untuk melepas nomornya.`}>
                            Buzzer {o.buzzerNumber} &gt; {BUZZER_STALE_HOURS} jam
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="crm-hide-sm">{o.paymentMethods ?? "-"}</td>
                    <td className="crm-num">
                      {formatIdr(o.grandTotal)}
                      {o.discountNotes && <span className="reports-discount-note">Diskon {formatIdr(o.discountTotal)} · {o.discountNotes}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {pages > 1 && (
        <nav className="crm-pager" aria-label="Halaman">
          {page > 1 ? <Link href={pageLink(page - 1)}>← Sebelumnya</Link> : <span />}
          <span className="admin-muted">
            Halaman {page} dari {formatNumber(pages)}
          </span>
          {page < pages ? <Link href={pageLink(page + 1)}>Berikutnya →</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
