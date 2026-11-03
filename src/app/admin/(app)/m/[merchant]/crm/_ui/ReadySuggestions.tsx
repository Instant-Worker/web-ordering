"use client";

import Link from "next/link";
import { ResultMessage } from "./ResultMessage";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { sendReadySuggestion, switchOnReminder } from "../suggestion-actions";
import { useSendToast } from "./SendToast";
import { promoEmailWindowNote } from "../_lib/promo-send-block";
import { WhatsAppFilled } from "./WhatsAppText";

/** A piece of a message preview; `filled` pieces are highlighted. */
export interface PreviewPiece {
  text: string;
  filled: boolean;
}

export interface ReadySheet {
  title: string;
  to: string;
  toNote: string;
  reward: string;
  rewardNote: string;
  audience: number;
  filterNote: string;
  /**
   * "WhatsApp dan email" (#737, ADR-093): people counted once, and how many each channel carries.
   * Null while a channel cannot send (`ReadyCards.bothOff`).
   */
  both: { audience: number; whatsapp: number; email: number } | null;
  /** `email` is the same style's email text, with the subject that goes out; null when the style has none. */
  styles: { key: string; label: string; parts: PreviewPiece[]; ready: boolean; email: { subject: PreviewPiece[] | null; parts: PreviewPiece[] } | null }[];
}

export type ReadyCard =
  | { id: string; kind: "promo"; tag: string; title: string; detail: string; button: string; sheet: ReadySheet }
  | { id: string; kind: "remind" | "ratings"; tag: string; title: string; detail: string; button: string };

export interface ReadyCards {
  cards: ReadyCard[];
  /** False while no WhatsApp sender is set up: promos cannot be sent yet. */
  whatsAppReady: boolean;
  /** Why "WhatsApp dan email" cannot send now (a channel is not connected), or null. */
  bothOff: string | null;
  /** The hours promo email goes out (T5 of QA on #768), said on the sheet when email is chosen. */
  emailHours: { from: string; to: string };
  /** The feedback page filtered to the low ratings the ratings card counts. */
  feedbackHref: string;
}

const count = (n: number) => new Intl.NumberFormat("id-ID").format(n);
const NO_WHATSAPP = "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.";

/**
 * "Yang bisa Anda lakukan sekarang" (#400 unit 6, spec §10 A): at most three cards with one button
 * each. A ready promo is sent in two taps, "Kirim ajakan" then "Kirim ke N orang", with no confirm
 * dialog: the toast offers "Batalkan" until the system claims the messages, then says it is sent.
 */
export function ReadySuggestions({ slug, data, heading = "Yang bisa Anda lakukan sekarang" }: { slug: string; data: ReadyCards; heading?: string }) {
  const [open, setOpen] = useState<Extract<ReadyCard, { kind: "promo" }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const headingId = useId();
  const toast = useSendToast(slug);

  // The toast outlives the card it came from: sending the only card empties the list, and "Batalkan" must stay (QA T2 on #768).
  if (!data.cards.length) return <>{toast.element}</>;

  const remind = (id: string) =>
    start(async () => {
      setError(null);
      const result = await switchOnReminder(slug, id);
      if (!result.ok) setError(result.error);
      else toast.done("Pengingat poin menyala. Pelanggan diingatkan 7 hari sebelum poinnya hangus.");
    });

  return (
    <section className="crm-ready crm-rise" aria-labelledby={headingId}>
      <h2 id={headingId}>{heading}</h2>
      <ul className="crm-ready-list">
        {data.cards.map((card) => (
          <li key={card.id} className="crm-card crm-ready-card">
            <span className="crm-ready-tag">{card.tag}</span>
            <strong>{card.title}</strong>
            <p className="admin-muted">
              {card.detail}
              {card.kind === "promo" && !data.whatsAppReady && " Menunggu WhatsApp tersambung."}
            </p>
            {card.kind === "ratings" ? (
              <Link href={data.feedbackHref} className="admin-button admin-button-link crm-ready-action">
                {card.button}
              </Link>
            ) : card.kind === "promo" ? (
              <button type="button" className="admin-button crm-ready-action" onClick={() => setOpen(card)}>
                {card.button}
              </button>
            ) : (
              <button type="button" className="admin-button crm-ready-action" onClick={() => remind(card.id)} disabled={pending}>
                {card.button}
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <ResultMessage reveal className="admin-error" role="alert">
          {error}
        </ResultMessage>
      )}
      {open && (
        <PreviewSheet
          slug={slug}
          card={open}
          whatsAppReady={data.whatsAppReady}
          bothOff={data.bothOff}
          emailHours={data.emailHours}
          onClose={() => setOpen(null)}
          onSent={(campaignId, audience, channel) => {
            setOpen(null);
            toast.sending(campaignId, audience, 0, channel);
          }}
        />
      )}
      {toast.element}
    </section>
  );
}

/** An email preview's filled text: plain words, what a variable filled marked (WhatsApp's *bold* does not apply). */
function EmailFilled({ parts }: { parts: readonly PreviewPiece[] }) {
  return (
    <>
      {parts.map((p, i) => (p.filled ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

function PreviewSheet({
  slug,
  card,
  whatsAppReady,
  bothOff,
  emailHours,
  onClose,
  onSent,
}: {
  slug: string;
  card: Extract<ReadyCard, { kind: "promo" }>;
  whatsAppReady: boolean;
  bothOff: string | null;
  emailHours: { from: string; to: string };
  onClose: () => void;
  onSent: (campaignId: string, audience: number, channel: "whatsapp" | "both") => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sheet = card.sheet;
  const [style, setStyle] = useState(() => (sheet.styles.find((s) => s.ready) ?? sheet.styles[0]).key);
  const [channel, setChannel] = useState<"whatsapp" | "both">("whatsapp");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // One key per opening: a double tap on "Kirim" is one promo (createQuickPromo's creation key).
  const [creationKey] = useState(() => `saran-${crypto.randomUUID()}`);
  const chosen = sheet.styles.find((s) => s.key === style) ?? sheet.styles[0];
  const both = channel === "both" && sheet.both !== null;
  const people = both ? sheet.both!.audience : sheet.audience;
  const blocked = both
    ? bothOff ?? (!chosen.email ? "Gaya ini belum punya teks email. Pilih gaya lain." : !chosen.ready ? "Gaya ini belum disetujui WhatsApp. Pilih gaya lain." : null)
    : !whatsAppReady
      ? NO_WHATSAPP
      : !chosen.ready
        ? "Gaya ini belum disetujui WhatsApp. Pilih gaya lain."
        : null;

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, []);

  const send = () =>
    start(async () => {
      setError(null);
      const result = await sendReadySuggestion(slug, { suggestionId: card.id, style: chosen.key.split(".").pop()!, creationKey, channel: both ? "both" : "whatsapp" });
      if (result.ok) onSent(result.campaignId, result.audience, both ? "both" : "whatsapp");
      else setError(result.error);
    });

  return (
    <dialog
      ref={dialog}
      className="crm-sheet"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        // A tap on the backdrop closes the sheet.
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      <div className="crm-sheet-body">
        <header>
          <h2 id={titleId}>{sheet.title}</h2>
          <button type="button" className="crm-sheet-close" aria-label="Tutup" onClick={() => dialog.current?.close()}>
            ✕
          </button>
        </header>
        <p className="admin-muted">Semua sudah terisi. Pilih gaya pesan, lalu kirim.</p>
        <dl className="crm-sheet-facts">
          <div>
            <dt>Kepada</dt>
            <dd>
              <b>{sheet.to}</b> <span className="admin-muted">{sheet.toNote}</span>
            </dd>
          </div>
          <div>
            <dt>Hadiah</dt>
            <dd>
              <b>{sheet.reward}</b> <span className="admin-muted">{sheet.rewardNote}</span>
            </dd>
          </div>
        </dl>
        <fieldset className="crm-sheet-styles">
          <legend>Gaya pesan</legend>
          {sheet.styles.map((s) => (
            <label key={s.key} className={s.key === style ? "is-on" : undefined}>
              <input type="radio" name={`gaya-${card.id}`} value={s.key} checked={s.key === style} onChange={() => setStyle(s.key)} />
              {s.label}
              {!s.ready && <small> · belum disetujui</small>}
            </label>
          ))}
        </fieldset>
        {sheet.both && (
          <fieldset className="crm-sheet-styles">
            <legend>Kirim lewat</legend>
            <label className={!both ? "is-on" : undefined}>
              <input type="radio" name={`kanal-${card.id}`} checked={!both} onChange={() => setChannel("whatsapp")} />
              WhatsApp
            </label>
            <label className={both ? "is-on" : undefined}>
              <input type="radio" name={`kanal-${card.id}`} checked={both} onChange={() => setChannel("both")} />
              WhatsApp dan email
            </label>
          </fieldset>
        )}
        {!sheet.both && bothOff && (
          <p className="admin-muted crm-sheet-note">Kirim lewat WhatsApp dan email belum tersedia. {bothOff}</p>
        )}
        <div className="crm-sheet-preview">
          {both && <p className="admin-muted crm-sheet-note">Lewat WhatsApp</p>}
          {both && sheet.both!.whatsapp === 0 ? (
            <p className="crm-sheet-bubble crm-sheet-bubble-empty">Tidak ada penerima WhatsApp.</p>
          ) : (
            <p className="crm-sheet-bubble">
              <WhatsAppFilled parts={chosen.parts} />
            </p>
          )}
          {both && (
            <>
              <p className="admin-muted crm-sheet-note">Lewat email</p>
              {/* No email goes to nobody: the preview would read as if one would (#756). */}
              {sheet.both!.email === 0 || !chosen.email ? (
                <p className="crm-sheet-bubble crm-sheet-bubble-empty">Tidak ada penerima email.</p>
              ) : (
                <div className="crm-sheet-bubble">
                  {chosen.email.subject && (
                    <p>
                      <strong>
                        Subjek: <EmailFilled parts={chosen.email.subject} />
                      </strong>
                    </p>
                  )}
                  <p>
                    <EmailFilled parts={chosen.email.parts} />
                  </p>
                </div>
              )}
            </>
          )}
        </div>
        {both && (
          <p className="admin-muted crm-sheet-note">
            Lewat WhatsApp {count(sheet.both!.whatsapp)} orang, lewat email {count(sheet.both!.email)} orang. Pelanggan yang punya kedua izin dapat pesan di kedua kanal (kode voucher sama). {promoEmailWindowNote(emailHours)}
          </p>
        )}
        {/* The note counts WhatsApp's way (a number); "WhatsApp dan email" has its own count above. */}
        {!both && <p className="admin-muted crm-sheet-note">{sheet.filterNote}</p>}
        {(error || blocked) && (
          <ResultMessage reveal={Boolean(error)} className="admin-error" role="alert">
            {error ?? blocked}
          </ResultMessage>
        )}
        <button type="button" className="admin-button crm-sheet-send" onClick={send} disabled={pending || blocked !== null}>
          {pending ? "Mengirim…" : `Kirim ke ${count(people)} orang`}
        </button>
      </div>
    </dialog>
  );
}
