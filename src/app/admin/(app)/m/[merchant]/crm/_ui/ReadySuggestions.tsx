"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { cancelReadySend, readySendState, sendReadySuggestion, switchOnReminder } from "../suggestion-actions";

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
  styles: { key: string; label: string; parts: PreviewPiece[]; ready: boolean }[];
}

export type ReadyCard =
  | { id: string; kind: "promo"; tag: string; title: string; detail: string; button: string; sheet: ReadySheet }
  | { id: string; kind: "remind" | "ratings"; tag: string; title: string; detail: string; button: string };

export interface ReadyCards {
  cards: ReadyCard[];
  /** False while no WhatsApp sender is set up: promos cannot be sent yet. */
  whatsAppReady: boolean;
  /** The feedback page filtered to the low ratings the ratings card counts. */
  feedbackHref: string;
}

const count = (n: number) => new Intl.NumberFormat("id-ID").format(n);
const POLL_MS = 2_500;
const DONE_MS = 6_000;
const NO_WHATSAPP = "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.";

type Toast = { kind: "sending"; campaignId: string; audience: number; error?: string } | { kind: "done"; text: string };

/**
 * "Yang bisa Anda lakukan sekarang" (#400 unit 6, spec §10 A): at most three cards with one button
 * each. A ready promo is sent in two taps, "Kirim ajakan" then "Kirim ke N orang", with no confirm
 * dialog: the toast offers "Batalkan" until the system claims the messages, then says it is sent.
 */
export function ReadySuggestions({ slug, data, heading = "Yang bisa Anda lakukan sekarang" }: { slug: string; data: ReadyCards; heading?: string }) {
  const [open, setOpen] = useState<Extract<ReadyCard, { kind: "promo" }> | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const headingId = useId();

  // Polls the send until the system claims it: "Batalkan" is offered exactly as long as it works.
  useEffect(() => {
    if (toast?.kind !== "sending") return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      const result = await readySendState(slug, toast.campaignId);
      if (stopped || !result.ok) return;
      if (result.state === "sent")
        setToast({ kind: "done", text: `Terkirim ke ${count(result.recipients || toast.audience)} orang. Hasilnya muncul di Kirim pesan.` });
      if (result.state === "cancelled") setToast({ kind: "done", text: "Dibatalkan. Tidak ada pesan yang terkirim." });
    }, POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [slug, toast]);

  useEffect(() => {
    if (toast?.kind !== "done") return;
    const timer = window.setTimeout(() => setToast(null), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  if (!data.cards.length) return null;

  const remind = (id: string) =>
    start(async () => {
      setError(null);
      const result = await switchOnReminder(slug, id);
      if (!result.ok) setError(result.error);
      else setToast({ kind: "done", text: "Pengingat poin menyala. Pelanggan diingatkan 7 hari sebelum poinnya hangus." });
    });

  const cancel = (campaignId: string, audience: number) =>
    start(async () => {
      const result = await cancelReadySend(slug, campaignId);
      setToast(
        result.ok ? { kind: "done", text: "Dibatalkan. Tidak ada pesan yang terkirim." } : { kind: "sending", campaignId, audience, error: result.error },
      );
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
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <PreviewSheet
          slug={slug}
          card={open}
          whatsAppReady={data.whatsAppReady}
          onClose={() => setOpen(null)}
          onSent={(campaignId, audience) => {
            setOpen(null);
            setToast({ kind: "sending", campaignId, audience });
          }}
        />
      )}
      {toast && (
        <div className="crm-ready-toast" role="status" aria-live="polite">
          {toast.kind === "sending" ? (
            <>
              <span>
                Mengirim ke {count(toast.audience)} orang…
                <small>{toast.error ?? "Bisa dibatalkan sampai pesan diambil sistem"}</small>
              </span>
              <button type="button" onClick={() => cancel(toast.campaignId, toast.audience)} disabled={pending}>
                Batalkan
              </button>
            </>
          ) : (
            <span>{toast.text}</span>
          )}
        </div>
      )}
    </section>
  );
}

function PreviewSheet({
  slug,
  card,
  whatsAppReady,
  onClose,
  onSent,
}: {
  slug: string;
  card: Extract<ReadyCard, { kind: "promo" }>;
  whatsAppReady: boolean;
  onClose: () => void;
  onSent: (campaignId: string, audience: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const sheet = card.sheet;
  const [style, setStyle] = useState(() => (sheet.styles.find((s) => s.ready) ?? sheet.styles[0]).key);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // One key per opening: a double tap on "Kirim" is one promo (createQuickPromo's creation key).
  const [creationKey] = useState(() => `saran-${crypto.randomUUID()}`);
  const chosen = sheet.styles.find((s) => s.key === style) ?? sheet.styles[0];
  const blocked = !whatsAppReady ? NO_WHATSAPP : !chosen.ready ? "Gaya ini belum disetujui WhatsApp. Pilih gaya lain." : null;

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, []);

  const send = () =>
    start(async () => {
      setError(null);
      const result = await sendReadySuggestion(slug, { suggestionId: card.id, style: chosen.key.split(".").pop()!, creationKey });
      if (result.ok) onSent(result.campaignId, result.audience);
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
        <div className="crm-sheet-preview">
          <p className="crm-sheet-bubble">
            {chosen.parts.map((part, i) => (part.filled ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
          </p>
        </div>
        <p className="admin-muted crm-sheet-note">{sheet.filterNote}</p>
        {(error || blocked) && (
          <p className="admin-error" role="alert">
            {error ?? blocked}
          </p>
        )}
        <button type="button" className="admin-button crm-sheet-send" onClick={send} disabled={pending || blocked !== null}>
          {pending ? "Mengirim…" : `Kirim ke ${count(sheet.audience)} orang`}
        </button>
      </div>
    </dialog>
  );
}
