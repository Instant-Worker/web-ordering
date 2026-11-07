"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, BellRing, ChevronRight, ReceiptText, X } from "lucide-react";
import { ServingLoader } from "@/components/motion/ServingLoader";
import { formatIdr } from "@/lib/ordering/cart";
import { motionDuration } from "@/lib/motion";
import { readTableService, sendTableRequest, withPending } from "@/lib/ordering/table-service";
import type { GuestTableService, TableServiceType } from "@/types/ordering";
import { currentFocus, restoreFocus, trapTab } from "./focus-trap";
import { useExit } from "./motion";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

/*
 * Calling a waiter and asking for the bill from a table QR (issue #103): a panel on the menu, a
 * confirm sheet, and the table's open bill. Requests show as pending until staff mark them done on
 * Servana Counter; the page reads the table again while one is pending.
 */

/** While a request is pending the page checks this often whether staff have finished it. */
const PENDING_POLL_MS = 10_000;
/** The bill page reads the bill this often, so a new round or payment shows up. */
const BILL_POLL_MS = 20_000;

function useTableService({ poll }: { poll: "pending" | "always" }) {
  const { tenant, entry, showToast, copy } = useOrder();
  const enabled = Boolean(entry.table && entry.tableService);
  const [service, setService] = useState<GuestTableService | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<TableServiceType | null>(null);

  const inFlight = useRef(false);
  const load = useCallback(async () => {
    // One read at a time: on a slow link the next tick would otherwise start a second read.
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const result = await readTableService(tenant.slug);
      if (result.ok) {
        setService(result.value);
        setFailure(null);
      } else if (result.code !== "network" && result.code !== "rate_limited") {
        // A dropped connection or a busy limit is passing; keep showing the last read.
        setFailure(result.code);
      }
    } finally {
      inFlight.current = false;
    }
  }, [tenant.slug]);

  useEffect(() => {
    if (!enabled) return;
    const first = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(first);
  }, [enabled, load]);

  const pending = (service?.pending.length ?? 0) > 0;
  useEffect(() => {
    if (!enabled || (poll === "pending" && !pending)) return;
    // A hidden tab skips its ticks and reads once when the guest comes back to it.
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, poll === "always" ? BILL_POLL_MS : PENDING_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, poll, pending, load]);

  async function send(type: TableServiceType): Promise<boolean> {
    setBusy(type);
    const result = await sendTableRequest(tenant.slug, type);
    setBusy(null);
    if (result.ok) {
      setService((current) => (current ? withPending(current, type, result.value.requestedAt) : current));
      showToast(copy.tableService.sent[type]);
      void load();
      return true;
    }
    showToast(copy.tableService.error[result.code] ?? copy.tableService.error.other);
    // A refused request may mean the switch or the QR changed; read the table again.
    void load();
    return false;
  }

  return { enabled, service, failure, busy, send };
}

/**
 * Whether this table may call staff right now. The page's own copy of the switch is only as new as the page, so the
 * answer is read from the server like the menu panel does; the page's copy stands in until that read answers, and
 * when the connection is busy or down.
 */
export function useCanCallStaff(): boolean {
  const { entry, tenant } = useOrder();
  const atTable = Boolean(entry.table);
  const [live, setLive] = useState<boolean | null>(null);
  useEffect(() => {
    if (!atTable) return;
    let current = true;
    void readTableService(tenant.slug).then((result) => {
      if (!current) return;
      if (result.ok) setLive(result.value.callWaiter);
      else if (result.code !== "network" && result.code !== "rate_limited") setLive(false);
    });
    return () => {
      current = false;
    };
  }, [atTable, tenant.slug]);
  return atTable && (live ?? Boolean(entry.tableService?.callWaiter));
}

function useClock() {
  const { locale } = useOrder();
  return useCallback(
    (iso: string) => new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(iso)),
    [locale],
  );
}

const ICONS: Record<TableServiceType, typeof BellRing> = { call_waiter: BellRing, request_bill: ReceiptText };

/** The buttons for one table; shared by the menu panel and the bill page. */
function RequestButtons({ table, onlyBill = false }: { table: ReturnType<typeof useTableService>; onlyBill?: boolean }) {
  const { copy, entry } = useOrder();
  const clock = useClock();
  const [asking, setAsking] = useState<TableServiceType | null>(null);
  const service = table.service;
  if (!service || !entry.table) return null;
  const types: TableServiceType[] = [];
  if (service.callWaiter && !onlyBill) types.push("call_waiter");
  if (service.requestBill) types.push("request_bill");
  if (!types.length) return null;

  return (
    <>
      <div className="table-service__actions" data-count={types.length}>
        {types.map((type) => {
          const pending = service.pending.find((p) => p.type === type);
          const Icon = ICONS[type];
          return (
            <button
              key={type}
              type="button"
              className="table-service__button"
              data-pending={pending ? "true" : undefined}
              disabled={Boolean(pending) || table.busy !== null}
              aria-describedby={pending ? `table-service-${type}-since` : undefined}
              onClick={() => setAsking(type)}
            >
              {pending ? <span className="table-service__dot" aria-hidden="true" /> : <Icon size={19} aria-hidden="true" />}
              <span>
                <strong>{pending ? copy.tableService.pending[type] : type === "call_waiter" ? copy.tableService.callWaiter : copy.tableService.requestBill}</strong>
                {pending ? <small id={`table-service-${type}-since`}>{copy.tableService.pendingSince(clock(pending.requestedAt))}</small> : null}
              </span>
            </button>
          );
        })}
      </div>
      {asking ? (
        <ConfirmSheet
          type={asking}
          tableCode={entry.table.code}
          busy={table.busy === asking}
          onConfirm={async () => {
            if (await table.send(asking)) setAsking(null);
          }}
          onClose={() => setAsking(null)}
        />
      ) : null}
    </>
  );
}

/** On the menu at a table QR: the table, its two buttons and the way to its bill. */
export function TableServicePanel() {
  const { copy, entry, tenant } = useOrder();
  const router = useMotionRouter();
  const table = useTableService({ poll: "pending" });
  const options = entry.tableService;
  if (!entry.table || !options || !(options.callWaiter || options.requestBill || options.openBill)) return null;
  const canAsk = table.service ? table.service.callWaiter || table.service.requestBill : options.callWaiter || options.requestBill;
  const status = table.service?.pending.length ? copy.tableService.pending[table.service.pending[table.service.pending.length - 1].type] : "";

  return (
    <section className="table-service" aria-labelledby="table-service-heading">
      <div className="table-service__head">
        <span className="table-service__badge" aria-hidden="true">
          {entry.table.code}
        </span>
        <div>
          <h2 id="table-service-heading">{copy.tableService.heading(entry.table.code)}</h2>
          {canAsk ? <p>{copy.tableService.lead}</p> : null}
        </div>
        {options.openBill ? (
          <button type="button" className="table-service__bill-link" onClick={() => router.push(`/order/${tenant.slug}/bill`)}>
            {copy.tableService.viewBill}
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <RequestButtons table={table} />
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
    </section>
  );
}

function ConfirmSheet({
  type,
  tableCode,
  busy,
  onConfirm,
  onClose,
}: {
  type: TableServiceType;
  tableCode: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { copy } = useOrder();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const { closing, close } = useExit(onClose, motionDuration.base);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  const Icon = ICONS[type];

  useEffect(() => {
    const opener = currentFocus();
    confirmRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
      // aria-modal: Tab and Shift+Tab go round "Tutup", "Batal" and "Ya, …" only (#377).
      else trapTab(event, dialogRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      restoreFocus(opener);
    };
  }, []);

  // Outside the panel, which animates in with a transform and would pin a fixed sheet to itself; still
  // inside the merchant's canvas, which carries the brand colours.
  return createPortal(
    <div className={closing ? "sheet-backdrop sheet-backdrop--closing" : "sheet-backdrop"} onClick={(event) => event.target === event.currentTarget && close()}>
      <div
        ref={dialogRef}
        className={closing ? "confirm-sheet confirm-sheet--closing" : "confirm-sheet"}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="table-confirm-title"
        aria-describedby="table-confirm-body"
      >
        <button className="icon-button confirm-sheet__close" type="button" onClick={close} aria-label={copy.tableService.cancel}>
          <X size={20} aria-hidden="true" />
        </button>
        <span className="confirm-sheet__icon" aria-hidden="true">
          <Icon size={26} />
        </span>
        <h2 id="table-confirm-title">{copy.tableService.confirmTitle[type](tableCode)}</h2>
        <p id="table-confirm-body">{copy.tableService.confirmBody[type]}</p>
        <div className="confirm-sheet__actions">
          <button className="secondary-button" type="button" onClick={close}>
            {copy.tableService.cancel}
          </button>
          <button ref={confirmRef} className="primary-button" type="button" disabled={busy} aria-busy={busy} onClick={onConfirm}>
            {copy.tableService.confirm[type]}
          </button>
        </div>
      </div>
    </div>,
    document.querySelector(".tenant-canvas") ?? document.body,
  );
}

/** The table's running bill at an open-bill store, read from the table QR. */
export function TableBillExperience() {
  const { copy, entry, tenant } = useOrder();
  const router = useMotionRouter();
  const table = useTableService({ poll: "always" });
  const clock = useClock();
  const menuHref = `/order/${tenant.slug}/menu`;
  const service = table.service;
  const bill = service?.bill ?? null;
  const unavailable = !entry.table || !entry.tableService?.openBill || table.failure !== null || (service !== null && !service.openBill);
  const status = bill ? (bill.status === "paid" || bill.status === "closed" || bill.outstanding === 0 ? "paid" : bill.paidTotal > 0 ? "partial" : bill.status) : null;

  return (
    <div className="cart-screen bill-screen">
      <header className="page-header">
        <button className="icon-button icon-button--plain" type="button" onClick={() => router.push(menuHref)} aria-label={copy.back}>
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <h1>{copy.tableService.billTitle}</h1>
        <LanguageToggle />
      </header>

      {unavailable ? (
        <div className="empty-state" role="status">
          <ReceiptText size={26} aria-hidden="true" />
          <p>{table.failure ? (copy.tableService.error[table.failure] ?? copy.tableService.billUnavailable) : copy.tableService.billUnavailable}</p>
          <button className="secondary-button" type="button" onClick={() => router.push(menuHref)}>
            {copy.tableService.backToMenu}
          </button>
        </div>
      ) : !service ? (
        <div className="bill-loading">
          <ServingLoader scene="cloche" size="md" label={copy.tableService.billLoading} />
        </div>
      ) : (
        <>
          <section className="cart-paper bill-paper" aria-labelledby="bill-heading">
            <div className="cart-paper__heading bill-paper__heading">
              <ReceiptText size={23} aria-hidden="true" />
              <div>
                <h2 id="bill-heading">{copy.tableService.heading(service.table.code)}</h2>
                <p>{copy.tableService.billLead(service.table.code)}</p>
              </div>
              {status ? (
                <span className="bill-status" data-status={status}>
                  {copy.tableService.billStatus[status]}
                </span>
              ) : null}
            </div>
            {!bill || bill.rounds.length === 0 ? (
              <p className="bill-empty">{copy.tableService.billEmpty}</p>
            ) : (
              bill.rounds.map((round, index) => (
                <article className="bill-round" key={round.id} style={{ "--i": Math.min(index, 6) } as CSSProperties}>
                  <h3>{copy.tableService.round(round.label, clock(round.placedAt))}</h3>
                  <ul>
                    {round.items.map((item, itemIndex) => (
                      <li key={`${round.id}-${itemIndex}`}>
                        <span>
                          <strong>
                            {item.qty}× {item.name}
                          </strong>
                          {item.options.length ? <small>{item.options.join(", ")}</small> : null}
                        </span>
                        <span className="bill-amount">{formatIdr(item.lineTotal)}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              ))
            )}
          </section>

          {bill && bill.rounds.length ? (
            <section className="cart-summary bill-totals" aria-label={copy.tableService.total}>
              <div>
                <span>{copy.tableService.subtotal}</span>
                <span className="bill-amount">{formatIdr(bill.subtotal)}</span>
              </div>
              {bill.discountTotal ? (
                <div>
                  <span>{copy.tableService.discount}</span>
                  <span className="bill-amount">−{formatIdr(bill.discountTotal)}</span>
                </div>
              ) : null}
              {bill.charges.map((charge) => (
                <div key={charge.name}>
                  <span>{charge.name}</span>
                  <span className="bill-amount">{formatIdr(charge.amount)}</span>
                </div>
              ))}
              {bill.roundingAmount ? (
                <div>
                  <span>{copy.tableService.rounding}</span>
                  <span className="bill-amount">
                    {bill.roundingAmount < 0 ? "−" : ""}
                    {formatIdr(Math.abs(bill.roundingAmount))}
                  </span>
                </div>
              ) : null}
              <div className="bill-totals__grand">
                <strong>{copy.tableService.total}</strong>
                <strong className="bill-amount">{formatIdr(bill.grandTotal)}</strong>
              </div>
              {bill.paidTotal ? (
                <>
                  <div>
                    <span>{copy.tableService.paid}</span>
                    <span className="bill-amount">−{formatIdr(bill.paidTotal)}</span>
                  </div>
                  <div className="bill-totals__grand">
                    <strong>{copy.tableService.outstanding}</strong>
                    <strong className="bill-amount">{formatIdr(bill.outstanding)}</strong>
                  </div>
                </>
              ) : null}
              {bill.includedCharges.length ? (
                // Already inside the prices above, so outside the sum: the lines above add up to the total.
                <div className="bill-totals__included">
                  <span>{copy.tableService.includedHeading}</span>
                  <ul>
                    {bill.includedCharges.map((charge) => (
                      <li key={charge.name}>
                        <span>{charge.name}</span>
                        <span className="bill-amount">{formatIdr(charge.amount)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {bill.outstanding > 0 ? <p>{copy.tableService.payAtCounter}</p> : null}
            </section>
          ) : null}

          {bill && bill.outstanding > 0 ? (
            <div className="table-service table-service--dock">
              <RequestButtons table={table} onlyBill />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
