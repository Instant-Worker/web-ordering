"use client";

import { useOptimistic, useState, useTransition } from "react";
import { ResultMessage } from "./ResultMessage";
import type { AutomationSwitch } from "@/server/crm/automation-switches";
import { sendByChannels, type AutomationSendBy } from "@/lib/crm/send-by";
import { setAutomationSendByAction, switchAutomationAction } from "../automation-actions";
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

/** "Kirim lewat" on each switch (#540): one tap, the same chips as Kirim promo. */
const SEND_BY: { key: AutomationSendBy; label: string; note: string | null }[] = [
  { key: "whatsapp", label: "WhatsApp", note: null },
  { key: "email", label: "Email", note: "Hanya ke email yang sudah dikonfirmasi dan setuju terima promo, jam 09.00 sampai 20.00." },
  {
    key: "whatsapp_then_email",
    label: "WhatsApp, lalu email",
    note: "Satu pesan per pelanggan. Email hanya bila WhatsApp tidak bisa, dan hanya ke email yang sudah dikonfirmasi dan setuju terima promo.",
  },
];

/** What a switch waits for when none of its channels can send yet: "WhatsApp" or "WhatsApp atau Email". */
const note = (s: AutomationSwitch) => SEND_BY.find((c) => c.key === s.sendBy)?.note ?? null;

const waitingFor = (s: AutomationSwitch) => sendByChannels(s.sendBy).map((c) => CHANNEL_NAME[c] ?? c).join(" atau ");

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
  const waits = (s: AutomationSwitch) => sendByChannels(s.sendBy).every((c) => offChannels.includes(c));
  const waiting = [...new Set(switches.filter(waits).map(waitingFor))];
  const [shown, setShown] = useOptimistic(switches, (state, next: { trigger: string; on?: boolean; sendBy?: AutomationSendBy }) =>
    state.map((s) => (s.trigger === next.trigger ? { ...s, ...next, trigger: s.trigger } : s)),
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

  const pick = (trigger: string, sendBy: AutomationSendBy) =>
    start(async () => {
      setError(null);
      setShown({ trigger, sendBy });
      const result = await setAutomationSendByAction(slug, trigger, sendBy);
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
                  {s.on && waits(s) && ` Menyala, menunggu ${waitingFor(s)} tersambung.`}
                </span>
              </span>
            </label>
            {s.canChooseChannel && (
              <fieldset className="crm-auto-channel" aria-describedby={note(s) ? `kirim-lewat-${s.trigger}` : undefined}>
                <legend>Kirim lewat</legend>
                <div className="crm-chips">
                  {SEND_BY.map((c) => (
                    <label key={c.key} className={c.key === s.sendBy ? "is-on" : undefined}>
                      <input
                        type="radio"
                        name={`kirim-lewat-${s.trigger}`}
                        value={c.key}
                        checked={c.key === s.sendBy}
                        onChange={() => pick(s.trigger, c.key)}
                        disabled={!canSend}
                      />
                      {c.label}
                    </label>
                  ))}
                </div>
                {note(s) && (
                  <p id={`kirim-lewat-${s.trigger}`} className="admin-muted">
                    {note(s)}
                  </p>
                )}
              </fieldset>
            )}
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
