"use client";

import { useRef, useState } from "react";

interface Variable {
  key: string;
  label: string;
  example: string;
}

/**
 * The message body with its variables as buttons and a live preview, so staff see what a customer
 * will read while they type. The preview fills each {{variable}} with an example value.
 */
export function TemplateEditor({
  variables,
  defaultBody,
  defaultChannel,
  defaultSubject = "",
}: {
  variables: readonly Variable[];
  defaultBody: string;
  defaultChannel: "whatsapp" | "email";
  defaultSubject?: string;
}) {
  const [body, setBody] = useState(defaultBody);
  const [channel, setChannel] = useState(defaultChannel);
  const area = useRef<HTMLTextAreaElement>(null);
  const examples = new Map(variables.map((v) => [v.key, v.example]));
  const preview = body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key: string) => examples.get(key) ?? match);

  const insert = (key: string) => {
    const el = area.current;
    const token = `{{${key}}}`;
    if (!el) return setBody((b) => b + token);
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = body.slice(0, start) + token + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    <div className="crm-two crm-grid">
      <div className="crm-grid" style={{ gap: 8 }}>
        <label style={{ display: "grid", gap: 4 }}>
          <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>Saluran</span>
          <select name="channel" value={channel} onChange={(e) => setChannel(e.target.value as "whatsapp" | "email")}>
            <option value="whatsapp">WhatsApp</option>
            <option value="email">Email</option>
          </select>
        </label>
        {channel === "email" && (
          <label style={{ display: "grid", gap: 4 }}>
            <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>Subjek email</span>
            <input name="subject" maxLength={120} required defaultValue={defaultSubject} />
          </label>
        )}
        <label style={{ display: "grid", gap: 4 }}>
          <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>Isi pesan</span>
          <textarea ref={area} name="body" rows={6} maxLength={1024} required value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <small className="admin-muted">{body.length}/1024 karakter. Klik untuk menyisipkan:</small>
        <ul className="crm-vars">
          {variables.map((v) => (
            <li key={v.key}>
              <button type="button" onClick={() => insert(v.key)} title={v.label}>
                {`{{${v.key}}}`}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div aria-live="polite">
        <p style={{ margin: "0 0 6px", fontWeight: 600, fontSize: "0.88rem" }}>Pratinjau</p>
        <div className="crm-template-preview" data-channel={channel}>
          {channel === "whatsapp" ? <small>WhatsApp</small> : <small>Email</small>}
          {preview || <span className="admin-muted">Tulis pesannya di kiri.</span>}
        </div>
      </div>
    </div>
  );
}
