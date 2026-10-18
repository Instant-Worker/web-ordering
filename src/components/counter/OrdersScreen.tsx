"use client";

import { ServingLoader } from "@/components/motion/ServingLoader";
import { useState } from "react";
import type { OrderItemView, OrderView } from "@/lib/counter/types";
import { earlierDay, orderRef } from "@/lib/counter/board";
import { useCounter } from "./CounterProvider";
import { PaySheet } from "./PaySheet";
import { TablesScreen } from "./TablesScreen";
import { OrderBoard } from "./OrderBoard";
import { DiscountSheet } from "./PosScreen";
import { CANCEL_REASONS, ReasonPicker, VoidSheet } from "./VoidSheet";
import { GuestAnswers } from "./GuestAnswers";
import { Sheet } from "./Sheet";
import { IconRefresh } from "./icons";
import { useBusy } from "./useBusy";
import { useResource } from "./useResource";
import { CHANNEL_LABEL, ORDER_STATUS, PAYMENT_STATUS, lineAmount, optionLines, pickupOf, rupiah, timeOf } from "./format";

/* Orders at this store: the open ones (earlier days included) or everything today, with payment and reprints. */

export interface OrderRow {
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
  /** The order's business day and the store's current one, as YYYY-MM-DD. */
  businessDate?: string;
  today?: string;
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

/** Where an order is for, as the cashier says it: "Meja 3", "Bawa pulang", or the store's order mode. */
export function orderWhere(order: { table: { code: string } | null; modeName?: string | null; channel: "dine_in" | "takeaway" }): string {
  return order.table ? `Meja ${order.table.code}` : (order.modeName ?? CHANNEL_LABEL[order.channel]);
}

const KITCHEN_STATUS: Record<string, string> = { queued: "Antre", preparing: "Dibuat", ready: "Siap", served: "Diantar", cancelled: "Dibatalkan" };

/** The day next to the number of an order from an earlier business day (#227); numbers restart daily. */
function EarlierDay({ row }: { row: OrderRow }) {
  const day = earlierDay(row.businessDate, row.today);
  return day ? <span className="c-order-day">{day}</span> : null;
}

type View = "board" | "list" | "tables";

/** Orders in one tab: the board of open orders, the list of today's and scheduled ones, and the tables. */
export function OrdersScreen() {
  const { snapshot } = useCounter();
  const [view, setView] = useState<View>("board");
  const hasTables = (snapshot?.tables.length ?? 0) > 0;
  const views: { id: View; label: string }[] = [
    { id: "board", label: "Papan" },
    { id: "list", label: "Daftar" },
    ...(hasTables ? [{ id: "tables" as const, label: "Meja" }] : []),
  ];
  return (
    <>
      <div className="c-view-switch">
        <div className="c-segment" role="group" aria-label="Lihat">
          {views.map((v) => (
            <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => setView(v.id)}>
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {view === "board" ? <OrderBoard /> : view === "tables" && hasTables ? <TablesScreen /> : <OrderList />}
    </>
  );
}

function OrderList() {
  const { snapshot } = useCounter();
  const [scope, setScope] = useState<"open" | "today" | "scheduled">("today");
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
                    {row.orderNo}
                    {row.scheduledAt ? null : <EarlierDay row={row} />}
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

/** Why an action is not offered here, said where the button would be (no dead ends, design rule 5). */
type Blocked = { title: string; text: string } | null;

const NEEDS = {
  void: { title: "Butuh izin membatalkan item", text: "Akun Anda belum punya izin Batalkan item. Minta Owner atau Manajer toko masuk di perangkat ini untuk membatalkannya." },
  cancel: { title: "Butuh izin membatalkan pesanan", text: "Akun Anda belum punya izin Batalkan pesanan. Minta Owner atau Manajer toko masuk di perangkat ini." },
  discount: { title: "Butuh izin memberi diskon", text: "Akun Anda belum punya izin Diskon. Minta Owner atau Manajer toko masuk di perangkat ini." },
  paid: {
    title: "Pesanan sudah dibayar",
    text: "Item dari pesanan yang sudah dibayar belum bisa dibatalkan di kasir, karena uangnya harus dikembalikan dulu. Fitur kembalikan uang sedang dibuat.",
  },
} as const;

/** One order: its lines with their status, and what the cashier can do with it. A panel on the right on a till. */
export function OrderSheet({
  orderId,
  onClose,
  onChanged,
  startWith = "view",
}: {
  orderId: string;
  onClose: () => void;
  onChanged: () => void;
  /** "pay" opens on the payment sheet (the board's "Terima bayar"); closing it shows the order. */
  startWith?: "view" | "pay";
}) {
  const { client, attempt, notify, syncPrints, snapshot } = useCounter();
  const { data: order, reload: load } = useResource<OrderView>(`orders/${orderId}`, { live: true });
  const [mode, setMode] = useState<"view" | "pay" | "cancel" | "discount">(startWith);
  const [voiding, setVoiding] = useState<OrderItemView | null>(null);
  const [blocked, setBlocked] = useState<Blocked>(null);
  const [reason, setReason] = useState("");
  const [discountId] = useState(() => client.newId());
  const { busy, guard } = useBusy();
  const can = (p: string) => snapshot?.cashier.permissions.includes(p) ?? false;
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";

  async function run(label: string, action: () => Promise<unknown>) {
    const done = await guard(() => attempt(action));
    if (done === undefined) return false;
    notify("success", label);
    void syncPrints().catch(() => undefined);
    load();
    onChanged();
    return true;
  }
  const refreshed = () => {
    load();
    onChanged();
  };

  if (mode === "pay" && order) {
    return (
      <PaySheet
        title={`Bayar ${orderRef(order.orderNo, earlierDay(order.businessDate, order.today))}`}
        due={order.outstanding}
        target={{ orderId: order.id }}
        onClose={() => {
          setMode("view");
          refreshed();
        }}
      />
    );
  }
  if (mode === "discount" && order) {
    return (
      <DiscountSheet
        initial={null}
        subtotal={order.subtotal - order.discountTotal}
        onClose={() => setMode("view")}
        onSave={(discount) => {
          if (!discount) return setMode("view");
          void run("Diskon dipakai.", () =>
            client.send("POST", `orders/${order.id}/discounts`, {
              id: discountId,
              ...(discount.kind === "amount" ? { amount: Number(discount.value) } : { percent: discount.value }),
              reason: discount.reason,
            }),
          ).then((ok) => ok && setMode("view"));
        }}
      />
    );
  }
  if (voiding && order) {
    return (
      <VoidSheet
        orderId={order.id}
        where={orderWhere(order)}
        item={voiding}
        onClose={() => setVoiding(null)}
        onDone={() => {
          setVoiding(null);
          refreshed();
        }}
      />
    );
  }

  const title = order ? `${order.isTest ? "Uji · " : ""}${orderWhere(order)} · ${orderRef(order.orderNo, earlierDay(order.businessDate, order.today))}` : "Pesanan";
  const closed = order ? ["cancelled", "expired", "refunded", "completed"].includes(order.status) : true;
  const paid = order ? order.paidTotal > 0 : false;
  const live = order?.items.filter((i) => !i.voided) ?? [];
  // A void or discount would change what a guest is paying online right now; the server refuses it too.
  // A test order is only deleted (ADR-058).
  const changeable = Boolean(order && !order.isTest && !closed && order.status !== "pending_payment");

  const tryVoid = (item: OrderItemView) => {
    if (paid) return setBlocked(NEEDS.paid);
    if (!can("order.void")) return setBlocked(NEEDS.void);
    setBlocked(null);
    setVoiding(item);
  };

  return (
    <Sheet
      title={title}
      onClose={onClose}
      side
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
          mode === "cancel" ? (
            <>
              <button type="button" className="c-btn c-btn-ghost" onClick={() => setMode("view")}>
                Kembali
              </button>
              <button
                type="button"
                className="c-btn c-btn-danger c-btn-xl"
                disabled={busy || !reason}
                onClick={() => void run("Pesanan dibatalkan.", () => client.send("POST", `orders/${order.id}/cancel`, { reason })).then((ok) => ok && setMode("view"))}
              >
                Batalkan pesanan
              </button>
            </>
          ) : (
            <>
              <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={() => void run("Tiket dapur dikirim ulang.", () => client.send("POST", `orders/${order.id}/print-kitchen`, { reprint: true }))}>
                Cetak ulang dapur
              </button>
              {order.table && snapshot?.config?.printing?.tableChecker ? (
                <button
                  type="button"
                  className="c-btn c-btn-ghost"
                  disabled={busy}
                  onClick={() => void run("Table Checker dikirim ke printer.", () => client.send("POST", "print-jobs", { kind: "table_checker", orderId: order.id, reprint: true }))}
                >
                  Cetak ulang Table Checker
                </button>
              ) : null}
              {paid && !order.tableSessionId ? (
                <button
                  type="button"
                  className="c-btn c-btn-ghost"
                  disabled={busy}
                  onClick={() => void run("Struk dikirim ke printer.", () => client.send("POST", "print-jobs", { kind: "receipt", orderId: order.id, reprint: true }))}
                >
                  Cetak ulang struk
                </button>
              ) : null}
              {changeable && !paid ? (
                <button type="button" className="c-btn c-btn-quiet" onClick={() => (can("order.discount") ? (setBlocked(null), setMode("discount")) : setBlocked(NEEDS.discount))}>
                  Diskon
                </button>
              ) : null}
              {changeable ? (
                <button
                  type="button"
                  className="c-btn c-btn-quiet"
                  onClick={() => (paid ? setBlocked(NEEDS.paid) : can("order.cancel") ? (setBlocked(null), setReason(""), setMode("cancel")) : setBlocked(NEEDS.cancel))}
                >
                  Batalkan pesanan
                </button>
              ) : null}
              {order.outstanding > 0 && !order.tableSessionId && can("payment.take") ? (
                <button type="button" className="c-btn c-btn-primary c-btn-xl" onClick={() => setMode("pay")}>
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
          <p className="c-muted">
            {SOURCE_LABEL[order.source ?? ""] ?? CHANNEL_LABEL[order.channel]} · masuk {timeOf(order.placedAt, tz)}
            {order.customerName ? ` · ${order.customerName}` : ""}
          </p>
          <div className="c-row-tags">
            <StatusTag map={PAYMENT_STATUS} value={order.paymentStatus} />
            <StatusTag map={ORDER_STATUS} value={order.status} />
          </div>
          <GuestAnswers answers={order.formAnswers} />
          {order.scheduledAt ? (
            <p className="c-pickup-banner">
              <strong>Diambil {pickupOf(order.scheduledAt, tz, snapshotToday(tz))}</strong>
              <span>{order.kitchenHeldUntil ? `Masuk dapur dan POS pukul ${timeOf(order.kitchenHeldUntil, tz)}.` : "Sudah dikirim ke dapur."}</span>
            </p>
          ) : null}
          {order.tableSessionId && order.outstanding > 0 ? <p className="c-muted">Pesanan ini masuk bill meja. Bayar lewat Meja.</p> : null}
          {order.status === "cancelled" && order.cancelReason ? <p className="c-muted">Dibatalkan: {order.cancelReason}</p> : null}
          <ul className="c-lines">
            {order.items.map((item) => (
              <li key={item.id} className={`c-line${item.voided ? " c-voided" : ""}`}>
                <span className="c-line-qty" aria-hidden="true">
                  {item.qty}
                </span>
                <span className="c-line-main">
                  <strong>
                    <span className="c-visually-hidden">{item.qty}× </span>
                    {item.name}
                  </strong>
                  {optionLines(item.options).map((o, i) => (
                    <span key={i}>
                      {o.label}
                      {o.extra ? ` + ${rupiah(o.extra)}` : ""}
                    </span>
                  ))}
                  {item.note ? <span>“{item.note}”</span> : null}
                  {item.openPrice ? <OpenPriceNote item={item} range={item.openPrice} /> : null}
                  {item.voided ? <span>Dibatalkan{item.voidReason ? `: ${item.voidReason}` : ""}</span> : null}
                </span>
                <span className="c-line-side">
                  <strong>{rupiah(lineAmount(item))}</strong>
                  {!item.voided && item.kitchenStatus ? <small>{KITCHEN_STATUS[item.kitchenStatus] ?? item.kitchenStatus}</small> : null}
                </span>
                {!item.voided && changeable && live.length > 0 ? (
                  <button type="button" className="c-icon-btn c-line-more" aria-label={`Batalkan item ${item.name}`} onClick={() => tryVoid(item)}>
                    <span aria-hidden="true">⋯</span>
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {blocked ? (
            <div className="c-alert c-alert-warning" role="alert">
              <h3>{blocked.title}</h3>
              <p>{blocked.text}</p>
            </div>
          ) : changeable ? (
            <p className="c-muted">Ketuk ⋯ di item untuk membatalkan satu item. Membatalkan seluruh pesanan ada di bawah.</p>
          ) : null}
          <dl className="c-totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{rupiah(order.subtotal)}</dd>
            </div>
            {order.discounts.map((d) => (
              <div key={d.id}>
                <dt>
                  {d.name}
                  {d.reason ? ` · ${d.reason}` : ""}
                </dt>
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
          {mode === "cancel" ? <ReasonPicker reasons={CANCEL_REASONS} label="Alasan pembatalan" onChange={setReason} /> : null}
        </>
      )}
    </Sheet>
  );
}
