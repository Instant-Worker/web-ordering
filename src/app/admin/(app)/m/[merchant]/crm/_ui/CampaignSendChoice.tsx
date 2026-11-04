"use client";

import { useState } from "react";
import { promoSenderOffText } from "../_lib/campaign-status";

const CHANNEL_NAME: Record<string, string> = { whatsapp: "WhatsApp", email: "Email" };

/**
 * The old promo form's message and "Kirim" choice (#544 point 6, review of #559). "Sekarang" and
 * "Jadwalkan" are off only while the chosen message's own channel has no sender, and the note names
 * that channel, so an email promo can still go out while WhatsApp is not connected. The server action
 * refuses the same case (`saveCampaignAction`).
 */
export function CampaignSendChoice({
  templates,
  offChannels,
}: {
  templates: readonly { id: string; name: string; channel: string }[];
  offChannels: readonly string[];
}) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [emailTemplateId, setEmailTemplateId] = useState("");
  const [when, setWhen] = useState("draft");
  const channel = templates.find((t) => t.id === templateId)?.channel ?? "";
  // "WhatsApp dan email" (#737, ADR-093): a WhatsApp text plus one of the merchant's email promo texts.
  const emailTemplates = templates.filter((t) => t.channel === "email");
  const both = channel === "whatsapp" && emailTemplateId !== "";
  // The channel that cannot send, if any: with both, either one stops "Sekarang" and "Jadwalkan".
  const offChannel = [channel, ...(both ? ["email"] : [])].find((c) => offChannels.includes(c)) ?? "";
  const off = offChannel !== "";
  const chosen = off ? "draft" : when;
  return (
    <>
      <div className="crm-fields">
        <label>
          <span>Isi pesan</span>
          <select name="templateId" required value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {CHANNEL_NAME[t.channel] ?? t.channel}
              </option>
            ))}
          </select>
        </label>
        {channel === "whatsapp" && emailTemplates.length > 0 && (
          <label>
            <span>Kirim juga lewat email</span>
            <select name="emailTemplateId" value={emailTemplateId} onChange={(e) => setEmailTemplateId(e.target.value)}>
              <option value="">Tidak, WhatsApp saja</option>
              {emailTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {both && (
        <p className="admin-muted">
          Pelanggan dinilai per kanal: yang setuju kedua kanal dapat dua pesan dengan kode voucher yang sama, yang setuju satu kanal dapat kanal itu saja. Dihitung satu promo untuk batas promo.
        </p>
      )}
      <fieldset className="crm-choices" aria-describedby={off ? "campaign-sender-off" : undefined}>
        <legend>Kirim</legend>
        <label>
          <input type="radio" name="when" value="draft" checked={chosen === "draft"} onChange={() => setWhen("draft")} /> Simpan draf
        </label>
        <label>
          <input type="radio" name="when" value="now" disabled={off} checked={chosen === "now"} onChange={() => setWhen("now")} /> Sekarang
        </label>
        <label>
          <input type="radio" name="when" value="later" disabled={off} checked={chosen === "later"} onChange={() => setWhen("later")} /> Jadwalkan
        </label>
        <label>
          <input type="datetime-local" name="scheduledAt" aria-label="Tanggal dan jam kirim (WIB)" />
        </label>
      </fieldset>
      {off && (
        <p id="campaign-sender-off" className="admin-muted">
          {promoSenderOffText(offChannel)}
        </p>
      )}
    </>
  );
}
