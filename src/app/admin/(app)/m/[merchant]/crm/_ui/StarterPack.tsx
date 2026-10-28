"use client";

import Link from "next/link";
import { ResultMessage, useBringIntoView } from "./ResultMessage";
import { useEffect, useId, useState, useTransition } from "react";
import { starterMessagesDone } from "@/lib/crm/starter-copy";
import { applyStarter, undoStarter } from "../starter-actions";

/** The card as the server reads it from the preset of the programme's mode (src/server/crm/starter.ts). */
export interface StarterCard {
  mode: string;
  programLine: string;
  rewardLine: string;
  /** The automatic WhatsApp messages the tap switches on, or null when it switches on none (#587 item 2). */
  messagesLine: string | null;
  /** The toast after the tap; {item} is the dish picked. */
  doneLine: string;
  waitLine: string;
  ownLine: string;
  /** The chips: the merchant's most ordered dishes, the first one picked. */
  choices: { id: string; name: string }[];
  /** "Item lain…": the whole active menu; `blocked` says why an item cannot be the reward now (T-31). */
  dishes: { id: string; name: string; blocked?: string | null }[];
  /** True while some automatic message cannot reach WhatsApp yet. */
  messagesWaiting: boolean;
  canApply: boolean;
  creationKey: string;
}

export interface StarterHistory {
  id: string;
  text: string;
  undone: string | null;
  canUndo: boolean;
}

const UNDO_MS = 6_000;
/** How many runs Riwayat lists (`listSetupRuns`'s default). */
const SHOWN_RUNS = 5;
const OTHER = "";

/**
 * "Pakai pengaturan yang disarankan" (#400 unit 8, spec §10 D): one tap, plus one when the owner
 * swaps the reward dish. "Batalkan" stays on the toast for 6 seconds, then in Riwayat. The component
 * stays mounted after the page refreshes without the card, so the toast survives the refresh.
 */
export function StarterPack({ slug, card, settingsHref }: { slug: string; card: StarterCard | null; settingsHref: string }) {
  const messagesHref = `/admin/m/${slug}/crm/messages#pesan-otomatis`;
  const headingId = useId();
  const [dishId, setDishId] = useState(card?.choices[0]?.id ?? "");
  const [other, setOther] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ runId: string | null; text: string; messages?: boolean } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const dishName = card?.dishes.find((d) => d.id === dishId)?.name ?? "";

  const apply = () =>
    start(async () => {
      if (!card) return;
      setError(null);
      const result = await applyStarter(slug, { mode: card.mode, dishId, creationKey: card.creationKey });
      if (result.ok) {
        // The toast names the automatic messages the tap switched on, with a way to switch them off (#587 item 2).
        const messages = starterMessagesDone(result.triggers ?? []);
        setToast({ runId: result.runId, text: [card.doneLine.replace("{item}", dishName), messages].filter(Boolean).join(" "), messages: Boolean(messages) });
      }
      else setError(result.error);
    });

  const undo = (runId: string) =>
    start(async () => {
      const result = await undoStarter(slug, runId);
      setToast(result.ok ? { runId: null, text: "Dibatalkan. Pengaturan kembali seperti sebelumnya." } : null);
      if (!result.ok) setError(result.error);
    });

  return (
    <>
      {card && (
        <section className="crm-card crm-starter crm-rise" aria-labelledby={headingId}>
          <h2 id={headingId}>Ajak tamu datang lagi</h2>
          {card.canApply && <p className="admin-muted">Satu ketukan menyalakan pengaturan yang disarankan. Semua bisa diubah atau dimatikan satu per satu.</p>}
          <ul className="crm-starter-lines">
            <li>{card.programLine}</li>
            <li>
              <span id={`${headingId}-reward`}>{card.rewardLine}</span>
              <div className="crm-starter-chips" role="radiogroup" aria-labelledby={`${headingId}-reward`}>
                {card.choices.map((dish) => (
                  <label key={dish.id} className={!other && dishId === dish.id ? "is-on" : undefined}>
                    <input
                      type="radio"
                      name={`${headingId}-dish`}
                      checked={!other && dishId === dish.id}
                      onChange={() => {
                        setOther(false);
                        setDishId(dish.id);
                      }}
                      disabled={!card.canApply}
                    />
                    {dish.name}
                  </label>
                ))}
                <label className={other ? "is-on" : undefined}>
                  <input type="radio" name={`${headingId}-dish`} checked={other} onChange={() => setOther(true)} disabled={!card.canApply} />
                  Item lain…
                </label>
              </div>
              {other && (
                <label className="crm-starter-other">
                  <span>Item hadiah</span>
                  <select value={dishId} onChange={(event) => setDishId(event.target.value)}>
                    <option value={OTHER} disabled>
                      Pilih dari menu
                    </option>
                    {card.dishes.map((dish) => (
                      <option key={dish.id} value={dish.id} disabled={Boolean(dish.blocked)}>
                        {dish.blocked ? `${dish.name} (${dish.blocked})` : dish.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </li>
            {card.messagesLine && <li>{card.messagesLine}</li>}
            {card.messagesWaiting && (
              <li className="crm-starter-wait">{card.waitLine}</li>
            )}
          </ul>
          {error && (
            <ResultMessage reveal className="admin-error" role="alert">
              {error}
            </ResultMessage>
          )}
          {card.canApply ? (
            <>
              <button type="button" className="admin-button crm-starter-apply" onClick={apply} disabled={pending || !dishId}>
                {pending ? "Menyalakan…" : "Pakai pengaturan yang disarankan"}
              </button>
              <p className="admin-muted crm-starter-note">Bisa dibatalkan 6 detik setelah diketuk, dan kapan saja dari Riwayat.</p>
            </>
          ) : (
            <p className="admin-muted">Hanya pemilik atau staf yang mengelola semua cabang yang bisa menyalakannya.</p>
          )}
          <p className="crm-starter-own">
            {/* Someone who can only read gets the way to the rules, not the invitation to set them. */}
            {card.canApply ? (
              <>
                {card.ownLine} <Link href={settingsHref}>Atur sendiri</Link>
              </>
            ) : (
              <Link href={settingsHref}>Lihat pengaturan</Link>
            )}
          </p>
        </section>
      )}
      {toast && (
        <div className="crm-starter-toast" role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.messages && <Link href={messagesHref}>Matikan</Link>}
          {toast.runId && (
            <button type="button" onClick={() => undo(toast.runId!)} disabled={pending}>
              Batalkan
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Riwayat: each run with "Batalkan" until it is undone. */
export function StarterRuns({ slug, runs }: { slug: string; runs: StarterHistory[] }) {
  const headingId = useId();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const doneView = useBringIntoView<HTMLParagraphElement>(done);
  if (!runs.length) return null;
  const undo = (runId: string) =>
    start(async () => {
      setError(null);
      setDone(null);
      const result = await undoStarter(slug, runId);
      // The persona test saw nothing change on screen after Batalkan here (#544, item 8).
      if (result.ok) setDone("Dibatalkan. Pengaturan kembali seperti sebelumnya.");
      else setError(result.error);
    });
  return (
    <section className="crm-card crm-section crm-starter-runs" aria-labelledby={headingId}>
      <header>
        <h2 id={headingId}>Riwayat</h2>
        {/* listSetupRuns returns the newest five; say so instead of letting older runs vanish (review of #503). */}
        {runs.length >= SHOWN_RUNS && <span className="admin-muted">{SHOWN_RUNS} pengaturan terakhir</span>}
      </header>
      <ul>
        {runs.map((run) => (
          <li key={run.id}>
            <span>{run.text}</span>
            {run.undone ? (
              <span className="admin-muted">{run.undone}</span>
            ) : (
              run.canUndo && (
                <button type="button" className="admin-button admin-button-quiet" onClick={() => undo(run.id)} disabled={pending}>
                  Batalkan
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      <p ref={doneView} className="admin-muted" role="status" aria-live="polite">
        {done}
      </p>
      {error && (
        <ResultMessage reveal className="admin-error" role="alert">
          {error}
        </ResultMessage>
      )}
    </section>
  );
}
