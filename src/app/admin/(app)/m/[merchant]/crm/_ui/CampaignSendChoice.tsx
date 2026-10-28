"use client";

import { useState } from "react";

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
  const [when, setWhen] = useState("draft");
  const channel = templates.find((t) => t.id === templateId)?.channel ?? "";
  const off = offChannels.includes(channel);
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
      </div>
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
          {CHANNEL_NAME[channel] ?? channel} belum tersambung. Hubungi tim Servana untuk menyambungkannya. Sementara itu promo bisa disimpan sebagai draf.
        </p>
      )}
    </>
  );
}
