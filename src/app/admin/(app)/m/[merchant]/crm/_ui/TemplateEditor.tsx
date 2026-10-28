"use client";

import { promoSubjectError } from "@/lib/crm/style-text";
import { useBringIntoView } from "./ResultMessage";
import { startTransition, useActionState, useEffect, useId, useRef, useState } from "react";

interface Variable {
  key: string;
  label: string;
  example: string;
}

interface DraftState {
  error?: string;
  subject?: string | null;
  body?: string;
  at?: number;
}

/**
 * The message body with its variables as buttons and a live preview, so staff see what a customer
 * will read while they type. The preview fills each {{variable}} with an example value. With
 * `draftAction`, staff can describe the message and have AI write a first draft into the editor;
 * nothing is saved until they press save.
 */
export function TemplateEditor({
  variables,
  defaultBody,
  defaultChannel,
  defaultSubject = "",
  defaultPurpose = "marketing",
  draftAction,
}: {
  variables: readonly Variable[];
  defaultBody: string;
  defaultChannel: "whatsapp" | "email";
  defaultSubject?: string;
  /** The form's "Tujuan" at first render, so the first paint (and the server's) already knows whether this is a promo. */
  defaultPurpose?: "marketing" | "transactional";
  draftAction?: (state: DraftState, formData: FormData) => Promise<DraftState>;
}) {
  const [body, setBody] = useState(defaultBody);
  const [subject, setSubject] = useState(defaultSubject);
  const [channel, setChannel] = useState(defaultChannel);
  // The form's own "Tujuan" select decides whether the subject is a promo's; read from the form, not copied (#676).
  const [promo, setPromo] = useState(defaultPurpose === "marketing");
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const subjectId = useId();
  const examples = new Map(variables.map((v) => [v.key, v.example]));
  const preview = body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key: string) => examples.get(key) ?? match);
  const [draft, runDraft, drafting] = useActionState<DraftState, FormData>(draftAction ?? (async (state) => state), {});
  const briefId = useId();
  const draftStatus = draft.error ?? (draft.body ? "Draf dari AI. Periksa isinya, ubah bila perlu, lalu simpan." : "");
  const draftView = useBringIntoView<HTMLParagraphElement>(draftStatus);

  useEffect(() => {
    if (!draft.body) return;
    // A fresh draft replaces what is in the editor; staff still review it before saving.
    const frame = requestAnimationFrame(() => {
      setBody(draft.body!);
      if (draft.subject) setSubject(draft.subject);
      area.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [draft.at, draft.body, draft.subject]);

  useEffect(() => {
    const form = root.current?.closest("form");
    const select = form?.elements.namedItem("purpose");
    if (!form || !(select instanceof HTMLSelectElement)) return;
    const read = () => setPromo(select.value === "marketing");
    read();
    select.addEventListener("change", read);
    return () => select.removeEventListener("change", read);
  }, []);
  // The server refuses a promo subject that names a reward; said while typing, with the same words.
  const subjectError = channel === "email" && promo ? promoSubjectError(subject) : null;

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
    <div ref={root} className="crm-two crm-grid">
      <div className="crm-grid" style={{ gap: 8 }}>
        <label style={{ display: "grid", gap: 4 }}>
          <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>Saluran</span>
          <select name="channel" value={channel} onChange={(e) => setChannel(e.target.value as "whatsapp" | "email")}>
            <option value="whatsapp">WhatsApp</option>
            <option value="email">Email</option>
          </select>
        </label>
        {draftAction && (
          <div className="admin-ai" style={{ display: "grid", gap: 4 }}>
            <label htmlFor={briefId} style={{ fontWeight: 600, fontSize: "0.88rem" }}>
              Minta draf ke AI <small className="admin-muted">(opsional)</small>
            </label>
            <textarea id={briefId} name="brief" rows={2} maxLength={500} placeholder="Contoh: ajak pelanggan yang lama tidak datang untuk mampir minggu ini" />
            {/* Sends this form's channel, purpose and brief to the draft action only; the template is not saved. */}
            <button
              type="button"
              className="admin-button admin-button-quiet"
              disabled={drafting}
              onClick={(event) => {
                const form = event.currentTarget.form;
                if (!form) return;
                const formData = new FormData(form);
                startTransition(() => runDraft(formData));
              }}
            >
              {drafting ? "AI sedang menulis…" : "Tulis draf dengan AI"}
            </button>
            <p ref={draftView} role="status" aria-live="polite" className={draft.error ? "admin-error" : "admin-muted"} style={{ margin: 0 }}>
              {draftStatus}
            </p>
          </div>
        )}
        {channel === "email" && (
          <label style={{ display: "grid", gap: 4 }}>
            <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>Subjek email</span>
            <input
              name="subject"
              maxLength={120}
              required
              value={subject}
              aria-invalid={subjectError ? true : undefined}
              aria-describedby={subjectError ? subjectId : undefined}
              onChange={(e) => setSubject(e.target.value)}
            />
            {subjectError && (
              <small id={subjectId} role="alert" className="admin-error">
                {subjectError}
              </small>
            )}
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
              {/* The owner reads the name; the {{token}} is what goes into the text (QA on #551: "Nama tier"). */}
              <button type="button" onClick={() => insert(v.key)} title={`{{${v.key}}}`}>
                {v.label}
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
