"use client";

import { ServingLoader } from "@/components/motion/ServingLoader";
import { useState } from "react";
import type { OrderItemView, OrderView } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { PaySheet } from "./PaySheet";
import { TablesScreen } from "./TablesScreen";
import { GuestAnswers } from "./GuestAnswers";
import { Sheet } from "./Sheet";
import { IconRefresh } from "./icons";
import { useBusy } from "./useBusy";
import { useResource } from "./useResource";
import { CHANNEL_LABEL, ORDER_STATUS, PAYMENT_STATUS, lineAmount, optionLines, pickupOf, rupiah, timeOf } from "./format";

/* Orders at this store: the open ones (earlier days included) or everything today, with payment and reprints. */

interface OrderRow {
  id: string;
  orderNo: string;
  queueNumber: string | null;
  channel: "dine_in" | "takeaway";
  source: string;
  status: string;
  paymentStatus: string;
  tableCode: string | null;
  tableSessionId: string | null;
  customerName: string | null;
  modeName?: string | null;
  grandTotal: number;
  placedAt: string | null;
  /** Pickup time of a scheduled takeaway order (ADR-043). */
  scheduledAt: string | null;
  /** A test order from Studio's "Coba" (ADR-058). */
  isTest?: boolean;
}

const SOURCE_LABEL: Record<string, string> = {
  console: "Kasir",
  web: "Servana Order",
  qr_table: "QR meja",
  kiosk: "Kiosk",
  aggregator: "Aplikasi mitra",
  pos: "POS",
};

/** The typed price of an open-price line and its range; a synced offline price outside it is flagged. */
export function OpenPriceNote({ item, range }: { item: OrderItemView; range: { min: number; max: number } }) {
  const bounds = `${rupiah(range.min)}–${rupiah(range.max)}`;
  return item.outsideOpenPrice ? (
    <span className="c-price-flag">
      Harga {rupiah(item.unitPrice)} di luar batas {bounds} (pesanan offline). Cek dengan manajer.
    </span>
  ) : (
    <span>
      Harga terbuka {rupiah(item.unitPrice)}, batas {bounds}
    </span>
  );
}

export function StatusTag({ map, value }: { map: Record<string, { label: string; tone: string }>; value: string }) {
  const entry = map[value] ?? { label: value, tone: "" };
  return <span className={`c-status${entry.tone ? ` c-status-${entry.tone}` : ""}`}>{entry.label}</span>;
}

/** Today's date at the store, to say "hari ini" or "besok" next to a pickup time. */
function snapshotToday(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** Orders and the floor in one tab: the list of orders, or the tables with their open bills. */
export function OrdersScreen() {
  const { snapshot } = useCounter();
  const [view, setView] = useState<"orders" | "tables">("orders");
  const hasTables = (snapshot?.tables.length ?? 0) > 0;
  return (
    <>
      {hasTables ? (
        <div className="c-view-switch">
          <div className="c-segment" role="group" aria-label="Lihat">
            <button type="button" aria-pressed={view === "orders"} onClick={() => setView("orders")}>
              Daftar pesanan
            </button>
            <button type="button" aria-pressed={view === "tables"} onClick={() => setView("tables")}>
              Meja
            </button>
          </div>
        </div>
      ) : null}
      {hasTables && view === "tables" ? <TablesScreen /> : <OrderList />}
    </>
  );
}

function OrderList() {
  const { snapshot } = useCounter();
  const [scope, setScope] = useState<"open" | "today" | "scheduled">("open");
  const { data: rows, reload } = useResource<OrderRow[]>(`orders?scope=${scope}`, { live: true });
  const [openId, setOpenId] = useState<string | null>(null);

  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";

  return (
    <div className="c-page">
      <div className="c-toolbar">
        <div className="c-segment" role="group" aria-label="Tampilkan">
          <button type="button" aria-pressed={scope === "open"} onClick={() => setScope("open")}>
            Belum selesai
          </button>
          <button type="button" aria-pressed={scope === "today"} onClick={() => setScope("today")}>
            Hari ini
          </button>
          <button type="button" aria-pressed={scope === "scheduled"} onClick={() => setScope("scheduled")}>
            Terjadwal
          </button>
        </div>
        <button type="button" className="c-icon-btn c-icon-btn-boxed" onClick={reload} aria-label="Muat ulang">
          <IconRefresh width={22} height={22} />
        </button>
      </div>
      {rows === null ? (
        <div className="c-boot" aria-live="polite">
          <ServingLoader scene="bowl" label="Memuat pesanan…" />
        </div>
      ) : rows.length === 0 ? (
        <p className="c-empty">
          {scope === "open" ? "Tidak ada pesanan yang belum selesai." : scope === "scheduled" ? "Tidak ada pesanan terjadwal." : "Belum ada pesanan hari ini."}
        </p>
      ) : (
        <ul className="c-rows">
          {rows.map((row, i) => (
            <li key={row.id} style={{ "--i": i } as React.CSSProperties}>
              <button type="button" className="c-row" onClick={() => setOpenId(row.id)}>
                {row.scheduledAt ? (
                  <span className="c-pickup">
                    <small>Ambil</small>
                    <strong>{timeOf(row.scheduledAt, tz)}</strong>
                    <small>{pickupOf(row.scheduledAt, tz, snapshotToday(tz), true)}</small>
                  </span>
                ) : null}
                <span className="c-row-main">
                  <strong>
                    {row.isTest ? <span className="c-test-tag">UJI</span> : null}
                    {/* The same number the guest and Studio see (#157). */}
                    {row.orderNo}
                    {row.tableCode ? ` · Meja ${row.tableCode}` : ""}
                    {row.customerName ? ` · ${row.customerName}` : ""}
                  </strong>
                  <span>
                    {timeOf(row.placedAt, tz)} · {row.modeName ?? CHANNEL_LABEL[row.channel]} · {SOURCE_LABEL[row.source] ?? row.source}
                  </span>
                </span>
                <span className="c-row-side">
                  {rupiah(row.grandTotal)}
                  <span className="c-row-tags">
                    <StatusTag map={PAYMENT_STATUS} value={row.paymentStatus} />
                    <StatusTag map={ORDER_STATUS} value={row.status} />
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {openId ? <OrderSheet orderId={openId} onClose={() => setOpenId(null)} onChanged={reload} /> : null}
    </div>
  );
}

export function OrderSheet({ orderId, onClose, onChanged }: { orderId: string; onClose: () => void; onChanged: () => void }) {
  const { client, attempt, notify, syncPrints, snapshot } = useCounter();
  const { data: order, reload: load } = useResource<OrderView>(`orders/${orderId}`, { live: true });
  const [paying, setPaying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const { busy, guard } = useBusy();
  const can = (p: string) => snapshot?.cashier.permissions.includes(p) ?? false;

  async function run(label: string, action: () => Promise<unknown>) {
    const done = await guard(() => attempt(action));
    if (done === undefined) return;
    notify("success", label);
    void syncPrints().catch(() => undefined);
    load();
    onChanged();
  }

  if (paying && order) {
    return (
      <PaySheet
        title={`Bayar ${order.orderNo}`}
        due={order.outstanding}
        target={{ orderId: order.id }}
        onClose={() => {
          setPaying(false);
          load();
          onChanged();
        }}
      />
    );
  }

  const title = order ? `${order.isTest ? "Pesanan uji" : "Pesanan"} ${order.orderNo}` : "Pesanan";
  const closed = order ? ["cancelled", "expired", "refunded"].includes(order.status) : true;

  return (
    <Sheet
      title={title}
      onClose={onClose}
      wide
      footer={
        order?.isTest ? (
          // A test order is not paid or cancelled: it is deleted, or goes by itself after 24 hours (ADR-058).
          can("order.cancel") ? (
            <button
              type="button"
              className="c-btn c-btn-danger c-btn-xl"
              disabled={busy}
              onClick={async () => {
                // Not through run(): the order is gone, so it is not loaded again.
                const done = await guard(() => attempt(() => client.send("DELETE", `orders/${order.id}`)));
                if (done === undefined) return;
                notify("success", "Pesanan uji dihapus.");
                onChanged();
                onClose();
              }}
            >
              Hapus pesanan uji
            </button>
          ) : undefined
        ) : order && !closed ? (
          cancelling ? (
            <>
              <button type="button" className="c-btn c-btn-ghost" onClick={() => setCancelling(false)}>
                Kembali
              </button>
              <button
                type="button"
                className="c-btn c-btn-danger c-btn-xl"
                disabled={busy || !reason.trim()}
                onClick={() => run("Pesanan dibatalkan.", () => client.send("POST", `orders/${order.id}/cancel`, { reason: reason.trim() })).then(() => setCancelling(false))}
              >
                Batalkan pesanan
              </button>
            </>
          ) : (
            <>
              <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={() => run("Tiket dapur dikirim ulang.", () => client.send("POST", `orders/${order.id}/print-kitchen`, { reprint: true }))}>
                Cetak ulang dapur
              </button>
              {order.table && snapshot?.config?.printing?.tableChecker ? (
                <button
                  type="button"
                  className="c-btn c-btn-ghost"
                  disabled={busy}
                  onClick={() => run("Table Checker dikirim ke printer.", () => client.send("POST", "print-jobs", { kind: "table_checker", orderId: order.id, reprint: true }))}
                >
                  Cetak ulang Table Checker
                </button>
              ) : null}
              {order.paidTotal > 0 && !order.tableSessionId ? (
                <button
                  type="button"
                  className="c-btn c-btn-ghost"
                  disabled={busy}
                  onClick={() => run("Struk dikirim ke printer.", () => client.send("POST", "print-jobs", { kind: "receipt", orderId: order.id, reprint: true }))}
                >
                  Cetak ulang struk
                </button>
              ) : null}
              {can("order.cancel") && order.paidTotal === 0 ? (
                <button type="button" className="c-btn c-btn-quiet" onClick={() => setCancelling(true)}>
                  Batalkan
                </button>
              ) : null}
              {order.outstanding > 0 && !order.tableSessionId && can("payment.take") ? (
                <button type="button" className="c-btn c-btn-primary c-btn-xl" onClick={() => setPaying(true)}>
                  Bayar {rupiah(order.outstanding)}
                </button>
              ) : null}
            </>
          )
        ) : undefined
      }
    >
      {!order ? (
        <div className="c-boot">
          <ServingLoader scene="cloche" size="sm" label="Memuat pesanan…" />
        </div>
      ) : (
        <>
          <div className="c-row-tags">
            <StatusTag map={PAYMENT_STATUS} value={order.paymentStatus} />
            <StatusTag map={ORDER_STATUS} value={order.status} />
            <span className="c-status">{order.modeName ?? CHANNEL_LABEL[order.channel]}</span>
            {order.table ? <span className="c-status">Meja {order.table.code}</span> : null}
          </div>
          <GuestAnswers answers={order.formAnswers} />
          {order.scheduledAt ? (
            <p className="c-pickup-banner">
              <strong>Diambil {pickupOf(order.scheduledAt, snapshot?.store.timezone ?? "Asia/Jakarta", snapshotToday(snapshot?.store.timezone ?? "Asia/Jakarta"))}</strong>
              <span>
                {order.kitchenHeldUntil
                  ? `Masuk dapur dan POS pukul ${timeOf(order.kitchenHeldUntil, snapshot?.store.timezone ?? "Asia/Jakarta")}.`
                  : "Sudah dikirim ke dapur."}
              </span>
            </p>
          ) : null}
          {order.tableSessionId && order.outstanding > 0 ? <p className="c-muted">Pesanan ini masuk bill meja. Bayar lewat menu Meja.</p> : null}
          <ul className="c-rows">
            {order.items.map((item) => (
              <li key={item.id} className={`c-row c-row-flat${item.voided ? " c-voided" : ""}`}>
                <span className="c-row-main">
                  <strong>
                    {item.qty}× {item.name}
                  </strong>
                  {/* Each option with its own price, so the line adds up (#157). */}
                  {optionLines(item.options).map((o, i) => (
                    <span key={i}>
                      {o.label}
                      {o.extra ? ` + ${rupiah(o.extra)}` : ""}
                    </span>
                  ))}
                  {item.note ? <span>“{item.note}”</span> : null}
                  {item.openPrice ? <OpenPriceNote item={item} range={item.openPrice} /> : null}
                  {item.voided ? <span>Dibatalkan</span> : null}
                </span>
                <span className="c-row-side">{rupiah(lineAmount(item))}</span>
              </li>
            ))}
          </ul>
          <dl className="c-totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{rupiah(order.subtotal)}</dd>
            </div>
            {order.discounts.map((d) => (
              <div key={d.id}>
                <dt>{d.name}</dt>
                <dd>−{rupiah(d.amount)}</dd>
              </div>
            ))}
            {order.charges.map((c, i) => (
              <div key={`${c.type}-${i}`}>
                <dt>
                  {c.name}
                  {c.isInclusive ? " (termasuk)" : ""}
                </dt>
                <dd>{rupiah(c.amount)}</dd>
              </div>
            ))}
            {order.roundingAmount ? (
              <div>
                <dt>Pembulatan</dt>
                <dd>{rupiah(order.roundingAmount)}</dd>
              </div>
            ) : null}
            <div className="c-grand">
              <dt>Total</dt>
              <dd>{rupiah(order.grandTotal)}</dd>
            </div>
            {order.paidTotal ? (
              <div>
                <dt>Dibayar</dt>
                <dd>{rupiah(order.paidTotal)}</dd>
              </div>
            ) : null}
          </dl>
          {cancelling ? (
            <label className="c-field">
              <span>Alasan pembatalan</span>
              <input className="c-input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} data-autofocus />
            </label>
          ) : null}
        </>
      )}
    </Sheet>
  );
}
