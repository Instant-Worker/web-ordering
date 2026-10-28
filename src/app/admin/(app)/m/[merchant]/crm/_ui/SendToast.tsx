"use client";

import { useEffect, useState, useTransition } from "react";
import { cancelReadySend, readySendState } from "../suggestion-actions";
import { promoRecipientsText } from "../_lib/promo-send-block";
const POLL_MS = 2_500;
const DONE_MS = 6_000;
const CANCELLED = "Dibatalkan. Tidak ada pesan yang terkirim.";

/**
 * `audience` is null when it is not known yet ("Kirim lagi" counts when it runs). `tests` is the owner's
 * test customers it also goes to: named only when no guest does (ADR-079), never "0 orang".
 */
type Toast = { kind: "sending"; campaignId: string; audience: number | null; tests: number; error?: string } | { kind: "done"; text: string };

/**
 * The toast after "Kirim" (ADR-069): no confirm dialog before sending, and "Batalkan" for exactly as
 * long as it works. It polls the send until the system claims the first message (undo is then gone),
 * whatever time that takes; then it says the promo is sent and goes away.
 */
export function useSendToast(slug: string) {
  const [toast, setToast] = useState<Toast | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (toast?.kind !== "sending") return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      const result = await readySendState(slug, toast.campaignId);
      if (stopped || !result.ok) return;
      if (result.state === "sent") setToast({ kind: "done", text: `Terkirim ke ${promoRecipientsText(result.recipients || toast.audience || 0, toast.tests)}. Hasilnya muncul di Kirim pesan.` });
      if (result.state === "cancelled") setToast({ kind: "done", text: CANCELLED });
    }, POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [slug, toast]);

  useEffect(() => {
    if (toast?.kind !== "done") return;
    const timer = window.setTimeout(() => setToast(null), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const cancel = (campaignId: string, audience: number | null, tests: number) =>
    start(async () => {
      const result = await cancelReadySend(slug, campaignId);
      setToast(result.ok ? { kind: "done", text: CANCELLED } : { kind: "sending", campaignId, audience, tests, error: result.error });
    });

  const element = toast && (
    <div className="crm-ready-toast" role="status" aria-live="polite">
      {toast.kind === "sending" ? (
        <>
          <span>
            {toast.audience === null ? "Mengirim…" : `Mengirim ke ${promoRecipientsText(toast.audience, toast.tests)}…`}
            <small>{toast.error ?? "Bisa dibatalkan sampai pesan diambil sistem"}</small>
          </span>
          <button type="button" onClick={() => cancel(toast.campaignId, toast.audience, toast.tests)} disabled={pending}>
            Batalkan
          </button>
        </>
      ) : (
        <span>{toast.text}</span>
      )}
    </div>
  );

  return {
    element,
    sending: (campaignId: string, audience: number | null, tests = 0) => setToast({ kind: "sending", campaignId, audience, tests }),
    done: (text: string) => setToast({ kind: "done", text }),
  };
}
