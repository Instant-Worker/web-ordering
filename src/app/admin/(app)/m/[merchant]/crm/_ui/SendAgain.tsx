"use client";

import { useState, useTransition } from "react";
import { sendPromoAgain } from "../promo-actions";
import { useSendToast } from "./SendToast";

/** "Kirim lagi" on a sent promo: one tap, then "Batalkan" on the toast until the first message is claimed. */
export function SendAgain({ slug, campaignId }: { slug: string; campaignId: string }) {
  const toast = useSendToast(slug);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // One key per tap that went through: a double tap is one promo (sendAgain's creation key).
  const [creationKey, setCreationKey] = useState(() => `lagi-${crypto.randomUUID()}`);
  const send = () =>
    start(async () => {
      setError(null);
      const result = await sendPromoAgain(slug, campaignId, creationKey);
      if (!result.ok) return setError(result.error);
      toast.sending(result.campaignId, result.audience);
      setCreationKey(`lagi-${crypto.randomUUID()}`);
    });
  return (
    <>
      <button type="button" className="admin-button admin-button-quiet" onClick={send} disabled={pending}>
        {pending ? "Menyiapkan…" : "Kirim lagi"}
      </button>
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      {toast.element}
    </>
  );
}
