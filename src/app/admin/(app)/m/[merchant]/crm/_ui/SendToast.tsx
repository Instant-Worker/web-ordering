"use client";

import { useEffect, useState, useTransition } from "react";
import { cancelReadySend, readySendState } from "../suggestion-actions";

const count = (n: number) => new Intl.NumberFormat("id-ID").format(n);
const POLL_MS = 2_500;
const DONE_MS = 6_000;
const CANCELLED = "Dibatalkan. Tidak ada pesan yang terkirim.";

type Toast = { kind: "sending"; campaignId: string; audience: number; error?: string } | { kind: "done"; text: string };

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
      if (result.state === "sent") setToast({ kind: "done", text: `Terkirim ke ${count(result.recipients || toast.audience)} orang. Hasilnya muncul di Kirim pesan.` });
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

  const cancel = (campaignId: string, audience: number) =>
    start(async () => {
      const result = await cancelReadySend(slug, campaignId);
      setToast(result.ok ? { kind: "done", text: CANCELLED } : { kind: "sending", campaignId, audience, error: result.error });
    });

  const element = toast && (
    <div className="crm-ready-toast" role="status" aria-live="polite">
      {toast.kind === "sending" ? (
        <>
          <span>
            Mengirim ke {count(toast.audience)} orang…
            <small>{toast.error ?? "Bisa dibatalkan sampai pesan diambil sistem"}</small>
          </span>
          <button type="button" onClick={() => cancel(toast.campaignId, toast.audience)} disabled={pending}>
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
    sending: (campaignId: string, audience: number) => setToast({ kind: "sending", campaignId, audience }),
    done: (text: string) => setToast({ kind: "done", text }),
  };
}
