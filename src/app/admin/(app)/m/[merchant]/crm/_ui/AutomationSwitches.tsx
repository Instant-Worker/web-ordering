"use client";

import { useOptimistic, useState, useTransition } from "react";
import { ResultMessage } from "./ResultMessage";
import type { AutomationSwitch } from "@/server/crm/automation-switches";
import { switchAutomationAction } from "../automation-actions";
import { CHANNEL_NAME } from "../_lib/campaign-status";
import { WhatsAppText } from "./WhatsAppText";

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
 * its sender is connected too. The note names the channel each one waits for (review of 559).
 */
export function AutomationSwitches({
  slug,
  switches,
  canSend,
  offChannels,
}: {
  slug: string;
  switches: AutomationSwitch[];
  canSend: boolean;
  /** Channels with no sender yet; each switch waits for its own message's channel (review of #559). */
  offChannels: readonly string[];
}) {
  const waitsFor = (channel: string) => offChannels.includes(channel);
  const waiting = [...new Set(switches.map((s) => s.channel).filter(waitsFor))].map((c) => CHANNEL_NAME[c] ?? c);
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
      {waiting.length > 0 && (
        <p className="crm-hint">Bisa dinyalakan sekarang. Pesan mulai terkirim setelah {waiting.join(" dan ")} tersambung.</p>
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
                  {s.on && waitsFor(s.channel) && ` Menyala, menunggu ${CHANNEL_NAME[s.channel] ?? s.channel} tersambung.`}
                </span>
              </span>
            </label>
            <p className="crm-auto-body">
              <WhatsAppText text={readable(s.body)} />
            </p>
          </li>
        ))}
      </ul>
      {error && (
        <ResultMessage reveal className="admin-error" role="alert">
          {error}
        </ResultMessage>
      )}
    </>
  );
}
