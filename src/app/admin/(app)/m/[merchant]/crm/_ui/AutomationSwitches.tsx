"use client";

import { useOptimistic, useState, useTransition } from "react";
import { ResultMessage } from "./ResultMessage";
import type { AutomationSwitch } from "@/server/crm/automation-switches";
import { ACCOUNT_TRIGGERS, sendByChannels, type AutomationSendBy } from "@/lib/crm/send-by";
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

/** "Kirim lewat" on each switch (#540): one tap, the same chips as Kirim promo; the help line is PM CRM's on #685. */
const SEND_BY: { key: AutomationSendBy; label: string }[] = [
  { key: "whatsapp", label: "WhatsApp" },
  { key: "email", label: "Email" },
  { key: "whatsapp_then_email", label: "WhatsApp, lalu email" },
];

/**
 * What each choice means, true to the send: a promo (birthday, win-back) needs the guest's promo consent
 * on either channel; an account message needs none on WhatsApp but a number the guest proved, and still
 * the email consent by email (ADR-084; PM CRM, 29 Oct).
 */
const note = (s: AutomationSwitch) => {
  const account = ACCOUNT_TRIGGERS.has(s.trigger);
  if (s.sendBy === "whatsapp") return account ? "Dikirim hanya lewat WhatsApp ke nomor yang sudah dikonfirmasi pelanggan." : "Dikirim hanya lewat WhatsApp ke pelanggan yang setuju promo WhatsApp.";
  if (s.sendBy === "email") return `Hanya pelanggan yang sudah konfirmasi email dan setuju ${account ? "menerima email" : "promo"}.`;
  return "Email hanya dikirim kalau WhatsApp tidak bisa menjangkau pelanggan.";
};

/** Why a switch with the owner's own text has no chips (PM CRM on #685): the text exists on its one channel. */
const ownTextNote = (s: AutomationSwitch) =>
  s.sendBy === "email"
    ? "Teks ini buatan Anda dan hanya ada di email. Pilih gaya bawaan kalau mau lewat WhatsApp."
    : "Teks ini buatan Anda dan hanya ada di WhatsApp. Pilih gaya bawaan kalau mau lewat email."

/** What a switch waits for when none of its channels can send yet: "WhatsApp" or "WhatsApp atau Email". */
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
  emailPaused = false,
}: {
  slug: string;
  switches: AutomationSwitch[];
  canSend: boolean;
  /** Channels with no sender yet; each switch waits for its own message's channel (review of #559). */
  offChannels: readonly string[];
  /** The merchant's email promos are paused (#678), and automatic emails wait with them (ADR-084). */
  emailPaused?: boolean;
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
      {/* One line, only while a switch that is on may send email (PM CRM on #685). */}
      {emailPaused && shown.some((s) => s.on && s.sendBy !== "whatsapp") && (
        <p className="crm-hint" role="status">
          Email otomatis sedang dijeda: terlalu banyak email gagal. Pesan yang belum terkirim tidak hilang.
        </p>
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
              <fieldset className="crm-auto-channel" aria-describedby={`kirim-lewat-${s.trigger}`}>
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
                <p id={`kirim-lewat-${s.trigger}`} className="admin-muted">
                  {note(s)}
                </p>
              </fieldset>
            )}
            {!s.canChooseChannel && <p className="admin-muted crm-auto-note">{ownTextNote(s)}</p>}
            <Preview s={s} />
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

/**
 * The words the guest gets, on the channel the switch goes by (#540): the email's subject and text for
 * "Email", both for "WhatsApp, lalu email", each under its channel's name.
 */
function Preview({ s }: { s: AutomationSwitch }) {
  const email = s.sendBy !== "whatsapp" ? s.email : null;
  const whatsapp = s.sendBy !== "email" || !email ? s.body : null;
  const both = Boolean(email && whatsapp);
  return (
    <>
      {whatsapp !== null && (
        <div className="crm-auto-body" data-channel="whatsapp">
          {both && <p className="crm-auto-body-label">Lewat WhatsApp</p>}
          <p>
            <WhatsAppText text={readable(whatsapp)} />
          </p>
        </div>
      )}
      {email && (
        <div className="crm-auto-body" data-channel="email">
          {both && <p className="crm-auto-body-label">Kalau lewat email</p>}
          {email.subject && <p className="crm-auto-subject">Subjek: {readable(email.subject)}</p>}
          <p>
            <WhatsAppText text={readable(email.body)} />
          </p>
        </div>
      )}
    </>
  );
}
