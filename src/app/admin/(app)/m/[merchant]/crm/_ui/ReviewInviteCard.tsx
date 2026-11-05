"use client";

import { Check, TriangleAlert } from "lucide-react";
import { useContext, useId, useRef, useState } from "react";
import { ActionForm, ActionStateContext } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";

/** The card's stores, with the review link each one has saved. */
export interface ReviewCardStore {
  id: string;
  name: string;
  link: string | null;
}

export interface ReviewInviteTestResult {
  error?: string;
  sent?: string;
}

interface Props {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  sendTest: (input: { storeId: string; nonce: string }) => Promise<ReviewInviteTestResult>;
  enabled: boolean;
  audience: string;
  stores: ReviewCardStore[];
  /** The invite text with {{cabang}} and {{link}} left open, without the stop line. */
  template: string;
  /** The line the pipeline adds after the invite (`withStopLine`), shown under it in the bubble. */
  stopLine: string;
  /** Invites that went out this month: the count next to the switch. */
  sentThisMonth: number;
  canEdit: boolean;
}

const PLACEHOLDER_LINK = "https://g.page/r/…/review";
const AUDIENCES = [
  { value: "satisfied", label: "Nilai 4-5 saja" },
  { value: "all", label: "Semua yang menilai" },
];

/**
 * The "Ulasan Google" card of Penilaian tamu (#406, #878): a switch, a chip per branch to pick whose review link shows,
 * "Ajak siapa" as a segment, and the invite as the guest gets it. It saves when a choice is made or a link is left, as the design
 * shows ("Tersimpan"), and a refusal says why under the link while the switch goes back to what is saved.
 */
export function ReviewInviteCard(props: Props) {
  return (
    <section className="crm-card feedback-review" aria-labelledby="review-invite-title">
      <ActionForm action={props.action} className="admin-form" announceSaved={false} aria-label="Ulasan Google">
        <Fields {...props} />
      </ActionForm>
    </section>
  );
}

function Fields({ sendTest, enabled, audience, stores, template, stopLine, sentThisMonth, canEdit }: Props) {
  const state = useContext(ActionStateContext);
  const [on, setOn] = useState(enabled);
  const [mode, setMode] = useState(audience);
  const [picked, setPicked] = useState(stores[0]?.id ?? "");
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(stores.map((store) => [store.id, store.link ?? ""])));
  const saveButton = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const errorId = useId();
  const store = stores.find((row) => row.id === picked) ?? stores[0];

  // The server is the truth: a save it refused puts the switch back, and a saved page shows what was saved.
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    // Adjusting state while rendering, as React documents for a value that changed.
    setSeen(state);
    if (state.error) {
      setOn(enabled);
      setMode(audience);
    }
  }

  const save = () => {
    // A tick later so React has put the picked value into the form.
    window.setTimeout(() => saveButton.current?.click(), 0);
  };
  const refused = state.error && state.field === "reviewLink" ? state.error : null;
  const savedLink = store?.link ?? "";
  const typedLink = store ? (typed[store.id] ?? "") : "";
  const isSaved = Boolean(typedLink) && typedLink.trim() === savedLink && !refused;
  const shownLink = savedLink || PLACEHOLDER_LINK;
  const body = template.replace("{{cabang}}", store?.name ?? "").replace("{{link}}", shownLink);

  return (
    <div>
      {/* The choices save through this button, so the form sends as it does for Enter in the link field. */}
      <button type="submit" ref={saveButton} hidden tabIndex={-1} aria-hidden="true">
        Simpan
      </button>
      <fieldset disabled={!canEdit} className="feedback-review-fields">
        <header className="feedback-review-head">
          <div>
            <h2 id="review-invite-title">Ulasan Google</h2>
            <p className="admin-muted">Ajak tamu menulis ulasan di Google Maps cabang Anda.</p>
          </div>
          <div className="feedback-review-switch">
            {on && sentThisMonth > 0 && (
              <span className="feedback-review-count" title="Ajakan terkirim bulan ini">
                {sentThisMonth}
                <span className="admin-visually-hidden"> ajakan terkirim bulan ini</span>
              </span>
            )}
            <label className="studio-switch">
              <input
                type="checkbox"
                role="switch"
                name="reviewInviteOn"
                checked={on}
                onChange={(event) => {
                  setOn(event.target.checked);
                  save();
                }}
              />
              <span className="studio-switch-track" aria-hidden="true" />
              <span className="admin-visually-hidden">Ajak tamu ulas di Google</span>
            </label>
          </div>
        </header>
        {!canEdit && <p className="admin-muted">Hanya owner yang bisa mengubah pengaturan ini.</p>}

        {stores.length > 1 && (
          <div className="feedback-chips" role="group" aria-label="Cabang">
            {stores.map((row) => (
              <button key={row.id} type="button" className="feedback-chip" aria-pressed={row.id === store?.id} onClick={() => setPicked(row.id)}>
                {row.name}
              </button>
            ))}
          </div>
        )}

        {/* Every branch's link stays in the form, so one save carries them all; only the picked one shows. */}
        {stores.map((row) => (
          <label key={row.id} hidden={row.id !== store?.id} className="feedback-link">
            <span>Link ulasan Google · {row.name}</span>
            <span className="feedback-link-box" data-state={refused && row.id === store?.id ? "bad" : isSaved && row.id === store?.id ? "saved" : undefined}>
              <input
                name={`link:${row.id}`}
                type="url"
                inputMode="url"
                value={typed[row.id] ?? ""}
                placeholder={PLACEHOLDER_LINK}
                maxLength={500}
                aria-invalid={refused && row.id === store?.id ? true : undefined}
                aria-describedby={refused ? errorId : hintId}
                onChange={(event) => setTyped((current) => ({ ...current, [row.id]: event.target.value }))}
                onBlur={() => {
                  if ((typed[row.id] ?? "").trim() !== (row.link ?? "")) save();
                }}
              />
              {isSaved && row.id === store?.id && (
                <span className="feedback-link-saved">
                  <Check size={16} aria-hidden="true" /> Tersimpan
                </span>
              )}
            </span>
          </label>
        ))}
        {refused ? (
          <div id={errorId} className="feedback-link-error" role="alert">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>{refused}</span>
          </div>
        ) : (
          <p id={hintId} className="admin-muted feedback-link-hint">
            Salin dari Google Business Profile, bagian Minta ulasan. Cabang tanpa link tidak mengajak.
          </p>
        )}
        {refused && <p className="admin-muted feedback-link-hint">Perubahan ini tidak disimpan. Saklar tetap seperti sebelumnya.</p>}

        <fieldset className="feedback-segment-set">
          <legend>Ajak siapa</legend>
          <div className="feedback-segment">
            {AUDIENCES.map((option) => (
              <label key={option.value}>
                <input
                  type="radio"
                  name="reviewAudience"
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => {
                    setMode(option.value);
                    save();
                  }}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <p className="admin-muted feedback-link-hint">
          Disarankan: ajak semua yang memberi penilaian, karena Google melarang mengajak hanya tamu yang puas. Nilai 1-3 tetap masuk &ldquo;Perlu ditindak&rdquo;.
        </p>

        <div className="feedback-message">
          <strong id="review-message-title">Pesan yang dikirim</strong>
          <div className="feedback-bubble" role="group" aria-labelledby="review-message-title">
            <p>{body}</p>
            <p className="feedback-bubble-stop">{stopLine}</p>
            <span className="feedback-bubble-time" aria-hidden="true">
              10.42
            </span>
          </div>
        </div>
        <SendTest sendTest={sendTest} storeId={store?.id ?? ""} hasLink={Boolean(savedLink)} />

        <p className="admin-muted feedback-link-hint">
          Dikirim 1-24 jam setelah penilaian. Dihitung sebagai promo: hanya untuk tamu yang setuju terima promo, paling banyak 1 per 7 hari, pukul 09.00-20.00. Satu ajakan per pesanan, paling banyak satu per tamu per 90
          hari. Tanpa hadiah untuk ulasan.
        </p>
      </fieldset>
    </div>
  );
}

/** "Kirim tes ke nomor uji": one click is one send, however often it is pressed until the server answers. */
function SendTest({ sendTest, storeId, hasLink }: { sendTest: Props["sendTest"]; storeId: string; hasLink: boolean }) {
  const [result, setResult] = useState<ReviewInviteTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const nonce = useRef<string | null>(null);
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setResult(null);
    nonce.current ??= crypto.randomUUID();
    try {
      const answer = await sendTest({ storeId, nonce: nonce.current });
      setResult(answer);
      // A new click after an answer is a new test.
      nonce.current = null;
    } catch {
      // Same nonce on the retry: if the first send did go out, the second is not counted twice.
      setResult({ error: "Tes belum terkirim: koneksi terputus. Coba lagi." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="feedback-test">
      <div className="feedback-test-row">
        <button type="button" className="admin-button admin-button-quiet" onClick={() => void send()} disabled={busy || !hasLink} aria-describedby="review-test-note">
          {busy ? "Mengirim…" : "Kirim tes ke nomor uji"}
        </button>
      </div>
      <p id="review-test-note" className="admin-muted feedback-link-hint">
        {hasLink ? "Tes dikirim ke nomor WhatsApp Anda yang sudah setuju di Ringkasan harian." : "Isi dan simpan link cabang ini dulu untuk mengirim tes."}
      </p>
      <p className={result?.error ? "admin-error" : "admin-saved"} role="status" aria-live="polite">
        {result?.error ?? result?.sent ?? ""}
      </p>
    </div>
  );
}
