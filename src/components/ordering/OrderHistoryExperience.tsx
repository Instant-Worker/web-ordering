"use client";

import { ArrowLeft, Check, ChevronRight, ReceiptText, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fetchOrder } from "@/lib/ordering/guest-order";
import { formatIdr } from "@/lib/ordering/cart";
import { browserStore, clearHistory, historyOf, readHistory, type HistoryEntry } from "@/lib/ordering/order-history";
import { guestStatusView } from "@/lib/ordering/status-view";
import type { PlacedOrder } from "@/types/ordering";
import { useOrder } from "./OrderProvider";
import { OrderArt } from "./OrderStatusArt";
import { useMotionRouter } from "./RouteTransition";

const OPEN_WINDOW_MS = 24 * 60 * 60 * 1000;
const DONE = new Set(["completed", "cancelled", "refunded", "expired"]);
type Loaded = Record<string, PlacedOrder | null | undefined>;

/** The orders this phone placed at this brand, newest first, each opening its status page. */
export function OrderHistoryExperience() {
  const { tenant, copy, locale } = useOrder();
  const router = useMotionRouter();
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [loaded, setLoaded] = useState<Loaded>({});
  const [confirming, setConfirming] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // The confirmation takes focus, so a screen reader reads it and the keyboard stays inside it.
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  useEffect(() => {
    const list = historyOf(readHistory(browserStore(), Date.now()), tenant.slug);
    let live = true;
    // After the first paint, so the server render and the first client render agree.
    void Promise.resolve().then(() => live && setEntries(list));
    // Each row asks the server for its own order, by id, at this brand only.
    for (const entry of list) {
      void fetchOrder(tenant.slug, entry.id).then((order) => live && setLoaded((current) => ({ ...current, [entry.id]: order })));
    }
    return () => {
      live = false;
    };
  }, [tenant.slug]);

  const dateFmt = new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const isRunning = (entry: HistoryEntry) => {
    const order = loaded[entry.id];
    return order ? !DONE.has(order.status) && guestStatusView(order) !== "ended" : false;
  };
  const running = (entries ?? []).filter(isRunning);
  const earlier = (entries ?? []).filter((entry) => !isRunning(entry));
  const menuHref = `/order/${tenant.slug}/menu`;

  const row = (entry: HistoryEntry) => {
    const order = loaded[entry.id];
    const ended = order && (order.status === "cancelled" || order.status === "expired" || order.status === "refunded");
    const label = order ? copy.orderStatus[order.status] ?? order.status : loaded[entry.id] === null ? copy.history.unknown : "…";
    return (
      <li key={entry.id}>
        <a className="history-row" href={`/order/${tenant.slug}/status/${entry.id}`} aria-label={copy.history.open(entry.orderNo)}>
          <span className="history-row__mark" data-state={ended ? "bad" : order && DONE.has(order.status) ? "done" : "live"} aria-hidden="true">
            {ended ? <X size={18} /> : <Check size={18} />}
          </span>
          <span className="history-row__main">
            <strong>{entry.orderNo}</strong>
            <small>{dateFmt.format(entry.at)}{order?.tableCode ? ` · ${copy.tableLabel} ${order.tableCode}` : ""}</small>
          </span>
          <span className="history-row__end">
            <span className="history-pill" data-state={ended ? "bad" : order && DONE.has(order.status) ? "done" : "live"}>{label}</span>
            {order ? <b>{formatIdr(order.grandTotal)}</b> : null}
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </a>
      </li>
    );
  };

  return (
    <main className="history-screen">
      <header className="history-screen__bar">
        <button className="icon-button icon-button--plain" type="button" onClick={() => router.push(menuHref)} aria-label={copy.history.back}><ArrowLeft size={22} aria-hidden="true" /></button>
        <h1>{copy.history.title}</h1>
      </header>
      {entries === null ? null : entries.length === 0 ? (
        <div className="history-empty" role="status">
          <OrderArt kind="receipt" muted />
          <h2>{copy.history.emptyTitle}</h2>
          <p>{copy.history.emptyBody}</p>
          <button className="primary-button" type="button" onClick={() => router.push(menuHref)}>{copy.browseMenu}</button>
        </div>
      ) : (
        <>
          {running.length ? <section aria-label={copy.history.running}><h2 className="history-screen__group">{copy.history.running}</h2><ul className="history-list">{running.map(row)}</ul></section> : null}
          {earlier.length ? <section aria-label={copy.history.earlier}><h2 className="history-screen__group">{copy.history.earlier}</h2><ul className="history-list">{earlier.map(row)}</ul></section> : null}
          <p className="history-screen__note"><ReceiptText size={14} aria-hidden="true" /> {copy.history.note}</p>
          {confirming ? (
            <div className="history-confirm" role="alertdialog" aria-label={copy.history.clear}>
              <p>{copy.history.clearConfirm}</p>
              <div>
                <button ref={cancelRef} className="secondary-button" type="button" onClick={() => setConfirming(false)}>{copy.history.clearNo}</button>
                <button className="primary-button" type="button" onClick={() => { clearHistory(browserStore(), tenant.slug, Date.now()); setEntries([]); setConfirming(false); }}>{copy.history.clearYes}</button>
              </div>
            </div>
          ) : (
            <button className="text-button history-screen__clear" type="button" onClick={() => setConfirming(true)}>{copy.history.clear}</button>
          )}
        </>
      )}
    </main>
  );
}

/** The riwayat button in the menu header: only on a phone that has ordered here; the number counts open orders. */
export function HistoryButton() {
  const { tenant, copy } = useOrder();
  const [count, setCount] = useState<{ all: number; running: number } | null>(null);
  useEffect(() => {
    const list = historyOf(readHistory(browserStore(), Date.now()), tenant.slug);
    let live = true;
    void Promise.resolve().then(() => live && setCount({ all: list.length, running: 0 }));
    // An order still open was placed today; older ones are not asked, so a long list costs no more requests.
    const recent = list.filter((entry) => Date.now() - entry.at < OPEN_WINDOW_MS);
    void Promise.all(recent.map((entry) => fetchOrder(tenant.slug, entry.id))).then((orders) => {
      if (live) setCount({ all: list.length, running: orders.filter((order) => order && !DONE.has(order.status) && guestStatusView(order) !== "ended").length });
    });
    return () => {
      live = false;
    };
  }, [tenant.slug]);
  if (!count || !count.all) return null;
  return (
    <a className="service-chip history-chip" href={`/order/${tenant.slug}/riwayat`} aria-label={copy.history.buttonLabel(count.running)}>
      <ReceiptText size={14} aria-hidden="true" />
      {copy.history.button}
      {count.running ? <em aria-hidden="true">{count.running}</em> : null}
    </a>
  );
}
