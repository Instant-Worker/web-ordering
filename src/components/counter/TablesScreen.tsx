"use client";

import { ServingLoader } from "@/components/motion/ServingLoader";
import { useState } from "react";
import type { SnapshotTable, TableSessionView } from "@/lib/counter/types";
import { earlierDay, orderRef } from "@/lib/counter/board";
import { useCounter } from "./CounterProvider";
import { OrderSheet } from "./OrdersScreen";
import { PaySheet } from "./PaySheet";
import { Sheet } from "./Sheet";
import { useBusy } from "./useBusy";
import { useResource } from "./useResource";
import { lineAmount, optionLines, rupiah, timeOf } from "./format";

/* The floor: each table with its open bill. A table's bill collects every order until it is paid and closed. */

export function TablesScreen() {
  const { snapshot } = useCounter();
  const { data, reload } = useResource<SnapshotTable[]>("tables", { live: true });
  const tables = data ?? snapshot?.tables ?? null;
  const [openSession, setOpenSession] = useState<string | null>(null);
  const [emptyTable, setEmptyTable] = useState<SnapshotTable | null>(null);
  const [openOrder, setOpenOrder] = useState<string | null>(null);

  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";
  const areas = [...new Set((tables ?? []).map((t) => t.area ?? ""))];

  if (tables && tables.length === 0) return <p className="c-empty">Toko ini belum punya meja. Tambahkan meja di Servana Studio.</p>;

  return (
    <div className="c-page">
      {areas.map((area) => (
        <section key={area} className="c-card" aria-label={area || "Meja"}>
          {area ? <h2>{area}</h2> : null}
          <div className="c-tables">
            {(tables ?? [])
              .filter((t) => (t.area ?? "") === area)
              .map((table, i) => (
                <button
                  key={table.id}
                  type="button"
                  className="c-table"
                  data-busy={Boolean(table.session || table.openOrders?.length)}
                  style={{ "--i": i } as React.CSSProperties}
                  onClick={() =>
                    table.session ? setOpenSession(table.session.id) : table.openOrders?.length ? setOpenOrder(table.openOrders[0].id) : setEmptyTable(table)
                  }
                  aria-label={
                    table.session
                      ? `Meja ${table.code}, bill ${table.session.status === "paid" ? "lunas" : rupiah(table.session.grandTotal)}`
                      : table.openOrders?.length
                        ? `Meja ${table.code}, pesanan ${table.openOrders.map((o) => orderRef(o.orderNo, earlierDay(o.businessDate, o.today))).join(", ")}`
                        : `Meja ${table.code}, kosong`
                  }
                >
                  <strong>{table.code}</strong>
                  {!table.session && table.openOrders?.length ? (
                    <>
                      <span>{rupiah(table.openOrders.reduce((sum, o) => sum + o.grandTotal, 0))}</span>
                      <small>
                        {table.openOrders.length === 1 ? orderRef(table.openOrders[0].orderNo, earlierDay(table.openOrders[0].businessDate, table.openOrders[0].today)) : `${table.openOrders.length} pesanan`}
                      </small>
                    </>
                  ) : table.session ? (
                    <>
                      <span>{table.session.status === "paid" ? "Lunas" : rupiah(table.session.grandTotal)}</span>
                      <small>
                        sejak {timeOf(table.session.openedAt, tz)}
                        {table.session.status === "bill_requested" ? " · minta bill" : ""}
                      </small>
                    </>
                  ) : (
                    <small>Kosong</small>
                  )}
                </button>
              ))}
          </div>
        </section>
      ))}
      {openSession ? (
        <SessionSheet
          sessionId={openSession}
          onClose={() => {
            setOpenSession(null);
            reload();
          }}
        />
      ) : null}
      {openOrder ? (
        <OrderSheet
          orderId={openOrder}
          onClose={() => setOpenOrder(null)}
          onChanged={reload}
        />
      ) : null}
      {emptyTable ? <EmptyTableSheet table={emptyTable} onClose={() => setEmptyTable(null)} /> : null}
    </div>
  );
}

/** Sends a table's QR code (Servana Order for that table) to the receipt printer. */
function usePrintTableQr() {
  const { client, attempt, notify, syncPrints } = useCounter();
  const { busy, guard } = useBusy();
  async function printQr(tableId: string, code: string) {
    const done = await guard(() => attempt(() => client.send("POST", "print-jobs", { kind: "table_qr", tableId })));
    if (done === undefined) return;
    notify("success", `QR meja ${code} dikirim ke printer.`);
    void syncPrints().catch(() => undefined);
  }
  return { busy, printQr };
}

function EmptyTableSheet({ table, onClose }: { table: SnapshotTable; onClose: () => void }) {
  const { snapshot } = useCounter();
  const { busy, printQr } = usePrintTableQr();
  const canManage = snapshot?.cashier.permissions.includes("table.manage") ?? false;
  return (
    <Sheet
      title={`Meja ${table.code}`}
      onClose={onClose}
      footer={
        canManage ? (
          <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={busy} onClick={() => void printQr(table.id, table.code)}>
            Cetak QR meja
          </button>
        ) : undefined
      }
    >
      <p className="c-muted">Meja ini kosong. Untuk membuka meja, pilih menu di Jual, pilih meja {table.code}, lalu kirim pesanannya.</p>
    </Sheet>
  );
}

function SessionSheet({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { client, attempt, notify, syncPrints, refresh, snapshot } = useCounter();
  const { data: session, reload: load } = useResource<TableSessionView>(`table-sessions/${sessionId}`, { live: true });
  const [paying, setPaying] = useState(false);
  const { busy, guard } = useBusy();
  const qr = usePrintTableQr();
  const can = (p: string) => snapshot?.cashier.permissions.includes(p) ?? false;

  async function run(label: string, action: () => Promise<unknown>, then?: () => void) {
    const done = await guard(() => attempt(action));
    if (done === undefined) return;
    const printError = (done as { printError?: string | null } | null)?.printError;
    if (printError) notify("error", `Bill tidak tercetak: ${printError}`);
    else notify("success", label);
    void syncPrints().catch(() => undefined);
    void refresh().catch(() => undefined);
    if (then) then();
    else load();
  }

  if (paying && session) {
    return (
      <PaySheet
        title={`Bayar bill meja ${session.table.code}`}
        due={session.outstanding}
        target={{ tableSessionId: session.id }}
        onClose={() => {
          setPaying(false);
          load();
        }}
      />
    );
  }

  const live = session?.orders.filter((o) => o.status !== "cancelled") ?? [];

  return (
    <Sheet
      title={session ? `Meja ${session.table.code}` : "Meja"}
      onClose={onClose}
      wide
      footer={
        session && can("table.manage") ? (
          <>
            <button type="button" className="c-btn c-btn-quiet" disabled={qr.busy} onClick={() => void qr.printQr(session.table.id, session.table.code)}>
              Cetak QR
            </button>
            <button type="button" className="c-btn c-btn-ghost" disabled={busy || live.length === 0} onClick={() => run("Bill dikirim ke printer.", () => client.send("POST", `table-sessions/${session.id}/bill`, { print: true }))}>
              Cetak bill
            </button>
            {session.outstanding === 0 ? (
              <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={busy} onClick={() => run(`Meja ${session.table.code} ditutup.`, () => client.send("POST", `table-sessions/${session.id}/close`, {}), onClose)}>
                Tutup meja
              </button>
            ) : can("payment.take") ? (
              <button type="button" className="c-btn c-btn-primary c-btn-xl" onClick={() => setPaying(true)}>
                Bayar {rupiah(session.outstanding)}
              </button>
            ) : null}
          </>
        ) : undefined
      }
    >
      {!session ? (
        <div className="c-boot">
          <ServingLoader scene="cloche" size="sm" label="Memuat meja…" />
        </div>
      ) : (
        <>
          {live.length === 0 ? <p className="c-muted">Belum ada pesanan di meja ini.</p> : null}
          {live.map((order) => (
            <section key={order.id} className="c-card c-card-flat">
              <h3>
                {orderRef(order.orderNo, earlierDay(order.businessDate, order.today))} · {timeOf(order.placedAt, snapshot?.store.timezone ?? "Asia/Jakarta")}
              </h3>
              <ul className="c-rows">
                {order.items
                  .filter((i) => !i.voided)
                  .map((item) => (
                    <li key={item.id} className="c-row c-row-flat">
                      <span className="c-row-main">
                        <strong>
                          {item.qty}× {item.name}
                        </strong>
                        {optionLines(item.options).map((o, i) => (
                          <span key={i}>
                            {o.label}
                            {o.extra ? ` + ${rupiah(o.extra)}` : ""}
                          </span>
                        ))}
                      </span>
                      <span className="c-row-side">{rupiah(lineAmount(item))}</span>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
          <dl className="c-totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{rupiah(session.subtotal)}</dd>
            </div>
            {session.discountTotal ? (
              <div>
                <dt>Diskon</dt>
                <dd>−{rupiah(session.discountTotal)}</dd>
              </div>
            ) : null}
            {session.chargeTotal ? (
              <div>
                <dt>Pajak dan biaya</dt>
                <dd>{rupiah(session.chargeTotal)}</dd>
              </div>
            ) : null}
            <div className="c-grand">
              <dt>Total</dt>
              <dd>{rupiah(session.grandTotal)}</dd>
            </div>
            {session.paidTotal ? (
              <div>
                <dt>Dibayar</dt>
                <dd>{rupiah(session.paidTotal)}</dd>
              </div>
            ) : null}
          </dl>
        </>
      )}
    </Sheet>
  );
}
