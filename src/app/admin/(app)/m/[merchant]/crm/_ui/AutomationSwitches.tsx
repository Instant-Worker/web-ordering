"use client";

import { useOptimistic, useState, useTransition } from "react";
import type { AutomationSwitch } from "@/server/crm/automation-switches";
import { switchAutomationAction } from "../automation-actions";

/** Each {{variable}} shown as what fills it, so the owner reads a message, not code. */
const VARIABLE_WORDS: Record<string, string> = {
  nama: "[nama]",
  cabang: "[nama cabang]",
  hadiah: "[hadiah]",
  poin_hangus: "[jumlah poin]",
  berlaku_sampai: "[tanggal]",
  tier: "[level]",
};
const readable = (body: string) => body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, key: string) => VARIABLE_WORDS[key] ?? m);

/**
 * "Pesan otomatis" as five switches (#544 point 4, #549; spec §6): one tap switches one on, before
 * WhatsApp is connected too. The note says nothing goes out until it is.
 */
export function AutomationSwitches({
  slug,
  switches,
  canSend,
  whatsAppReady,
}: {
  slug: string;
  switches: AutomationSwitch[];
  canSend: boolean;
  whatsAppReady: boolean;
}) {
  const [shown, setShown] = useOptimistic(switches, (state, next: { trigger: string; on: boolean }) =>
    state.map((s) => (s.trigger === next.trigger ? { ...s, on: next.on } : s)),
  );
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();

  const flip = (trigger: string, on: boolean) =>
    start(async () => {
      setError(null);
      setShown({ trigger, on });
      const result = await switchAutomationAction(slug, trigger, on);
      if (!result.ok) setError(result.error);
    });

  return (
    <>
      {!whatsAppReady && (
        <p className="crm-hint">Bisa dinyalakan sekarang. Pesan mulai terkirim setelah WhatsApp tersambung.</p>
      )}
      <ul className="crm-auto-list">
        {shown.map((s) => (
          <li key={s.trigger} className="crm-card">
            <label className="studio-switch crm-auto-switch">
              <input type="checkbox" role="switch" checked={s.on} onChange={(e) => flip(s.trigger, e.target.checked)} disabled={!canSend} />
              <span className="studio-switch-track" aria-hidden="true" />
              <span>
                {s.name}
                <span className="studio-switch-help">
                  {s.when}
                  {s.on && !whatsAppReady && " Menyala, menunggu WhatsApp tersambung."}
                </span>
              </span>
            </label>
            <p className="crm-auto-body">{readable(s.body)}</p>
          </li>
        ))}
      </ul>
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
