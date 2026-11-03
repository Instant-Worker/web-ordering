"use client";

import { CrmToast } from "./CrmToast";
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
type Channel = "whatsapp" | "email" | "both";
type Toast = { kind: "sending"; campaignId: string; audience: number | null; tests: number; channel: Channel; error?: string } | { kind: "done"; text: string };

/**
 * Said once the system takes the first message: the promo has started going out by its channel, not
 * reached everyone (PM CRM on #673). A WhatsApp promo is spread over the number's hours and daily limit,
 * and an email promo waits for its send hours, so "Terkirim" here would claim more than is known.
 */
export function startedText(recipients: string, channel: Channel): string {
  return `Mulai dikirim lewat ${channel === "email" ? "email" : channel === "both" ? "WhatsApp dan email" : "WhatsApp"} ke ${recipients}. Hasilnya muncul di Kirim pesan.`;
}

/**
 * The toast after "Kirim" (ADR-069): no confirm dialog before sending, and "Batalkan" for exactly as
 * long as it works. It polls the send until the system claims the first message (undo is then gone),
 * whatever time that takes; then it says the promo has started going out and goes away.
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
      if (result.state === "sent") setToast({ kind: "done", text: startedText(promoRecipientsText(result.recipients || toast.audience || 0, toast.tests), toast.channel) });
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

  const cancel = (campaignId: string, audience: number | null, tests: number, channel: Channel) =>
    start(async () => {
      const result = await cancelReadySend(slug, campaignId);
      setToast(result.ok ? { kind: "done", text: CANCELLED } : { kind: "sending", campaignId, audience, tests, channel, error: result.error });
    });

  const element = toast && (
    <CrmToast className="crm-ready-toast">
      {toast.kind === "sending" ? (
        <>
          <span>
            {toast.audience === null ? "Mengirim…" : `Mengirim ke ${promoRecipientsText(toast.audience, toast.tests)}…`}
            <small>{toast.error ?? "Bisa dibatalkan sampai pesan diambil sistem"}</small>
          </span>
          <button type="button" onClick={() => cancel(toast.campaignId, toast.audience, toast.tests, toast.channel)} disabled={pending}>
            Batalkan
          </button>
        </>
      ) : (
        <span>{toast.text}</span>
      )}
    </CrmToast>
  );

  return {
    element,
    sending: (campaignId: string, audience: number | null, tests = 0, channel: Channel = "whatsapp") => setToast({ kind: "sending", campaignId, audience, tests, channel }),
    done: (text: string) => setToast({ kind: "done", text }),
  };
}
