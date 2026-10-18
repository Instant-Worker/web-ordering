"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ExternalLink, Link2, MessageCircle, MoreHorizontal, Printer, RefreshCw } from "lucide-react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import type { ActionState } from "./action-state";

/** How long the "Batalkan" toast stays after "Ganti QR" (design rule 3). */
const UNDO_MS = 6000;

/** Removes every "print only this card" mark, so the next print shows the whole page again. */
function clearPrintMarks() {
  document.querySelectorAll<HTMLElement>("[data-print-only]").forEach((el) => delete el.dataset.printOnly);
  delete document.body.dataset.printingOne;
}

/**
 * How long a single-card mark may outlive `window.print()` when `afterprint` never fires (some in-app
 * WebViews, Chrome on Android). The mark only matters to print styles, so a late clear is harmless on
 * screen, and an early one could print the whole page where print() returns before rendering.
 */
const PRINT_MARK_MS = 60_000;

/** Prints only the QR card of `item`: the page's print style hides every other card while it is marked. */
export function printOnly(item: HTMLElement | null) {
  clearPrintMarks();
  if (!item) return window.print();
  item.dataset.printOnly = "true";
  document.body.dataset.printingOne = "true";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    clearTimeout(timer);
    clearPrintMarks();
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  try {
    window.print();
  } finally {
    // Not only on afterprint: where it never fires, the next "Cetak semua" would print one card (review of #210).
    timer = setTimeout(done, PRINT_MARK_MS);
  }
}

export function PrintAllButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      className="admin-button"
      onClick={() => {
        // A mark left by a single-card print whose afterprint never came must not shrink this print.
        clearPrintMarks();
        window.print();
      }}
    >
      <Printer size={18} aria-hidden="true" /> {label}
    </button>
  );
}

interface QrActionsProps {
  /** The guest link printed on this QR. */
  url: string;
  /** "Meja 4", "Bawa pulang". */
  title: string;
  storeName: string;
  /** A table's QR can be replaced; takeaway and order-mode QR cannot. */
  rotate?: { rotate: () => Promise<ActionState>; undo: () => Promise<ActionState> };
}

/**
 * Print, copy, share and try one QR, and for a table "Ganti QR" with a 6-second "Batalkan" (ADR-059).
 * The rarer actions sit behind "Lainnya" so a row stays one line on a phone.
 */
export function QrActions({ url, title, storeName, rotate }: QrActionsProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState(false);
  const [replaced, setReplaced] = useState(false);
  const [pending, start] = useTransition();
  const timer = useRef<number | null>(null);

  const clearTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const armTimer = () => {
    clearTimer();
    timer.current = window.setTimeout(() => setToast(false), UNDO_MS);
  };
  useEffect(() => clearTimer, []);

  const item = () => rootRef.current?.closest<HTMLElement>("[data-qr-item]") ?? null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setMessage(`Link ${title} disalin.`);
    } catch {
      setMessage(`Salin link ini: ${url}`);
    }
  };

  const replace = () =>
    start(async () => {
      setError("");
      const result = await rotate!.rotate();
      if (result.error) return setError(result.error);
      setReplaced(true);
      setToast(true);
      armTimer();
    });

  const undo = () =>
    start(async () => {
      clearTimer();
      const result = await rotate!.undo();
      setToast(false);
      if (result.error) return setError(result.error);
      setReplaced(false);
      setMessage(`QR lama ${title} berlaku lagi.`);
    });

  const share = `https://wa.me/?text=${encodeURIComponent(`${title} · ${storeName}: ${url}`)}`;

  return (
    <div ref={rootRef} className="cabang-qr-actions admin-no-print">
      {replaced && <p className="cabang-qr-new">QR baru. QR lama tidak berlaku.</p>}
      <div className="cabang-qr-buttons">
        <button type="button" className="admin-button admin-button-quiet" onClick={() => printOnly(item())} aria-label={`Cetak QR ${title}`}>
          <Printer size={18} aria-hidden="true" /> Cetak
        </button>
        <details className="cabang-more">
          <summary className="admin-button admin-button-quiet" aria-label={`Lainnya untuk ${title}`}>
            <MoreHorizontal size={18} aria-hidden="true" /> Lainnya
          </summary>
          <div className="cabang-more-menu">
            <button type="button" onClick={copy}>
              <Link2 size={18} aria-hidden="true" /> Salin link
            </button>
            <a href={share} target="_blank" rel="noopener noreferrer">
              <MessageCircle size={18} aria-hidden="true" /> Kirim lewat WhatsApp
            </a>
            <a href={url} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={18} aria-hidden="true" /> Coba sebagai tamu
            </a>
            {rotate && (
              <button type="button" onClick={replace} disabled={pending}>
                {pending ? <ServingSpinner /> : <RefreshCw size={18} aria-hidden="true" />} Ganti QR
              </button>
            )}
          </div>
        </details>
      </div>
      <p className={error ? "admin-error" : "admin-saved"} role="status" aria-live="polite">
        {error || message}
      </p>
      {toast && (
        <div
          className="cabang-toast"
          role="status"
          // Hovering or focusing the toast keeps it open, so "Batalkan" can be reached in time.
          onMouseEnter={clearTimer}
          onMouseLeave={armTimer}
          onFocus={clearTimer}
          onBlur={armTimer}
        >
          <span>QR {title} diganti</span>
          <button type="button" onClick={undo} disabled={pending}>
            Batalkan
          </button>
        </div>
      )}
    </div>
  );
}
