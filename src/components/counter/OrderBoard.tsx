"use client";

import { ServingLoader, ServingSpinner } from "@/components/motion/ServingLoader";
import { useEffect, useMemo, useState } from "react";
import { actionName, boardAction, boardColumn, earlierDay, LATE_AFTER_MIN, orderRef, waitedMinutes, type BoardColumn } from "@/lib/counter/board";
import { useCounter } from "./CounterProvider";
import { OrderSheet, ViaKakServiTag, type OrderRow } from "./OrdersScreen";
import { useBusy } from "./useBusy";
import { useResource } from "./useResource";
import { CHANNEL_LABEL, paymentTag, rupiah } from "./format";

/*
 * The order board (#157, design or-1): every open order in Baru / Dibuat / Siap diambil, with one big
 * button for its next step. The step moves the order's items through the kitchen (ADR-014); payment
 * opens the payment sheet. "Dibuat" can be hidden on this device (Pengaturan) for a kitchen that works
 * from printed tickets.
 */

interface KitchenItem {
  id: string;
  orderId: string;
  name: string;
  qty: number;
  options: string[];
  status: string;
}

type Filter = "all" | "qr" | "takeaway" | "console";

const FILTERS: { id: Filter; label: string; match: (row: OrderRow) => boolean }[] = [
  { id: "all", label: "Semua", match: () => true },
  { id: "qr", label: "QR meja", match: (row) => row.source === "qr_table" },
  { id: "takeaway", label: "Bawa pulang", match: (row) => row.channel === "takeaway" },
  { id: "console", label: "Kasir", match: (row) => row.source === "console" },
];

const COLUMNS: { id: BoardColumn; title: string; empty: string }[] = [
  { id: "new", title: "Baru", empty: "Belum ada pesanan baru." },
  { id: "cooking", title: "Dibuat", empty: "Tidak ada yang sedang dibuat." },
  { id: "ready", title: "Siap diambil", empty: "Belum ada yang siap." },
];

function waitLabel(minutes: number, ready: boolean): string {
  if (minutes < 1) return ready ? "siap baru saja" : "baru saja";
  return `${ready ? "siap " : ""}${minutes} mnt`;
}

export function OrderBoard() {
  const { client, attempt, notify, sounds, snapshot } = useCounter();
  const { data: rows, reload } = useResource<OrderRow[]>("orders?scope=open", { live: true });
  const { data: items, reload: reloadItems } = useResource<KitchenItem[]>("kitchen/items", { live: true });
  const [filter, setFilter] = useState<Filter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  // "Terima bayar" opens the order straight on its payment sheet, which reads what is still due.
  const [paying, setPaying] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const { busy, guard } = useBusy();
  const cooking = sounds.boardCooking;
  const canPay = snapshot?.cashier.permissions.includes("payment.take") ?? false;

  // The minutes on each card move on by themselves.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const byOrder = useMemo(() => {
    const map = new Map<string, KitchenItem[]>();
    for (const item of items ?? []) map.set(item.orderId, [...(map.get(item.orderId) ?? []), item]);
    return map;
  }, [items]);

  // A round on a table bill whose items were all served waits for the bill in Meja, not on the board.
  const open = (rows ?? []).filter((row) => !(row.tableSessionId && row.status === "ready" && !byOrder.has(row.id)));
  const shown = open.filter(FILTERS.find((f) => f.id === filter)!.match);
  const columns = COLUMNS.filter((c) => cooking || c.id !== "cooking");

  const reloadBoard = () => {
    reload();
    reloadItems();
  };

  async function step(row: OrderRow, status: "preparing" | "ready" | "served", label: string) {
    const itemIds = (byOrder.get(row.id) ?? []).map((item) => item.id);
    if (!itemIds.length) return reloadBoard();
    const done = await guard(() => attempt(() => client.send("POST", "kitchen/items/status", { itemIds, status })));
    if (done === undefined) return;
    notify("success", `${orderRef(row.orderNo, earlierDay(row.businessDate, row.today))}: ${label.toLowerCase()}.`);
    reloadBoard();
  }

  return (
    <div className="c-page c-board-page">
      <div className="c-toolbar">
        <div className="c-chips" role="group" aria-label="Sumber pesanan">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className="c-chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label} {open.filter(f.match).length}
            </button>
          ))}
        </div>
      </div>
      {rows === null ? (
        <div className="c-boot" aria-live="polite">
          <ServingLoader scene="bowl" label="Memuat pesanan…" />
        </div>
      ) : (
        <div className="c-board" data-columns={columns.length}>
          {columns.map((column) => {
            const cards = shown.filter((row) => boardColumn(row, cooking) === column.id);
            return (
              <section key={column.id} className="c-board-col" aria-labelledby={`col-${column.id}`}>
                <h2 id={`col-${column.id}`}>
                  <span>
                    {column.id === "new" && cards.length ? <span className="c-live-dot" aria-hidden="true" /> : null}
                    {column.title}
                  </span>
                  <span className="c-board-count">{cards.length}</span>
                </h2>
                {cards.length === 0 ? <p className="c-muted">{column.empty}</p> : null}
                {cards.map((row, i) => {
                  const action = boardAction(row, cooking);
                  const tag = paymentTag(row);
                  const minutes = waitedMinutes(row.placedAt, now);
                  const lines = byOrder.get(row.id) ?? [];
                  const where = row.tableCode ? `Meja ${row.tableCode}` : (row.modeName ?? CHANNEL_LABEL[row.channel]);
                  const late = column.id !== "ready" && minutes >= LATE_AFTER_MIN;
                  // Order numbers restart each business day: an older card says which day it is from.
                  const day = earlierDay(row.businessDate, row.today);
                  return (
                    <article key={row.id} className="c-order-card" data-column={column.id} data-late={late || undefined} style={{ "--i": i } as React.CSSProperties}>
                      <button type="button" className="c-order-card-open" onClick={() => {
                          setPaying(false);
                          setOpenId(row.id);
                        }} aria-label={`${row.isTest ? "Pesanan uji, " : ""}${row.viaKakServi ? "Dari Kak Servi, " : ""}${where}, ${orderRef(row.orderNo, day)}. Buka detail`}>
                        <span className="c-order-card-top">
                          <strong>
                            {row.isTest ? <span className="c-test-tag">UJI</span> : null}
                            {where}
                          </strong>
                          <span>{late ? `${minutes} mnt · lewat target` : waitLabel(minutes, column.id === "ready")}</span>
                        </span>
                        <span className="c-order-card-meta">
                          <ViaKakServiTag order={row} />
                          {row.orderNo}
                          {day ? <span className="c-order-day">{day}</span> : null}
                          {row.customerName ? ` · ${row.customerName}` : ""}
                        </span>
                        {lines.length ? (
                          <span className="c-order-card-items">
                            {lines.map((line) => (
                              <span key={line.id}>
                                {line.qty}× {line.name}
                                {line.options.length ? <small>{line.options.map((o) => o.trim()).join(", ")}</small> : null}
                              </span>
                            ))}
                          </span>
                        ) : null}
                        <span className={`c-status c-status-${tag.tone || "warn"}`}>
                          {tag.label}
                          {action.kind === "pay" ? ` · ${rupiah(row.grandTotal)}` : ""}
                        </span>
                      </button>
                      {action.kind === "pay" ? (
                        <button type="button" className="c-btn c-btn-primary c-board-act" disabled={!canPay} aria-label={actionName(action.label, row.orderNo, day)} onClick={() => {
                            setPaying(true);
                            setOpenId(row.id);
                          }}>
                          {action.label}
                        </button>
                      ) : action.kind === "kitchen" ? (
                        <button
                          type="button"
                          className={`c-btn c-board-act ${column.id === "new" ? "c-btn-primary" : "c-btn-ghost"}`}
                          disabled={busy}
                          aria-label={actionName(action.label, row.orderNo, day)}
                          onClick={() => void step(row, action.status, action.label)}
                        >
                          {busy ? <ServingSpinner /> : null}
                          {action.label}
                        </button>
                      ) : (
                        <p className="c-muted">{action.label}</p>
                      )}
                      {action.kind === "pay" && !canPay ? <p className="c-muted">Akun Anda tidak bisa menerima bayar. Minta kasir lain.</p> : null}
                    </article>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
      {openId ? <OrderSheet key={`${openId}:${paying}`} orderId={openId} startWith={paying ? "pay" : "view"} onClose={() => setOpenId(null)} onChanged={reloadBoard} /> : null}
    </div>
  );
}
