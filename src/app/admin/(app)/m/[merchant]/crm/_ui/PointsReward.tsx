"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { canAddReward, initialRewardForm } from "../_lib/reward-form";
import { addReward } from "../reward-actions";
import { formatIdr, formatNumber } from "./format";

/** The points reward that is on: its name and cost, and the date it starts when that is still ahead. */
export interface ExistingReward {
  name: string;
  pointsCost: number;
  startsOn: string | null;
}

/** What the voucher the card makes allows (`perCustomerLimit: 1`, `validDays`), said the same way in the card and the toast. */
export const validity = (days: number) => `Berlaku ${days} hari setelah ditukar, satu kali per pelanggan`;

/** The card as the server reads it (`_lib/reward.ts`). */
export interface RewardCard {
  /** The chips: the most ordered dishes, the first one picked. */
  choices: { id: string; name: string }[];
  /** "Item lain…": the whole active menu. */
  dishes: { id: string; name: string }[];
  /** The points the field starts with: the Paket awal reward's. */
  pointsCost: number;
  /** How long the voucher lasts after a guest trades points for it. */
  validDays: number;
  spendPerPoint: number;
}

/**
 * "Tambah hadiah" (#558): a free item for points in three taps or fewer. The first most ordered dish
 * and the Paket awal points are already filled in, so the usual case is one tap on "Tambah hadiah";
 * another chip is two, and "Item lain…" with its list is three. The component stays mounted after the
 * page refreshes without the card, so the confirmation stays on screen.
 */
export function PointsReward({
  slug,
  card,
  existing = null,
  vouchersHref,
  canWrite = false,
}: {
  slug: string;
  /** Adding needs crm.write at every store; the server action refuses anyone else. */
  canWrite?: boolean;
  card: RewardCard | null;
  /** The points reward that is on already (or saved to start later), for anyone who may read the page. */
  existing?: ExistingReward | null;
  vouchersHref: string;
}) {
  const headingId = useId();
  const [dishId, setDishId] = useState(() => initialRewardForm(card).dishId);
  const [other, setOther] = useState(false);
  const [points, setPoints] = useState(() => initialRewardForm(card).points);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const statusRef = useRef<HTMLElement>(null);

  // The card gives way to this line once the page refreshes. Keep the line in view where the card was,
  // instead of leaving the page scrolled somewhere below it on a phone (#638 item 3).
  // Asked again when the rise animation ends: the page below it changes while the card slides in, and
  // the first scroll can land before it settles. The card's scroll-margin keeps it clear of the sticky header.
  const bringIntoView = () => statusRef.current?.scrollIntoView?.({ block: "nearest" });
  useEffect(() => {
    if (done) bringIntoView();
  }, [done]);

  const add = () =>
    start(async () => {
      if (!card) return;
      setError(null);
      const result = await addReward(slug, { dishId, pointsCost: points });
      if (result.ok) setDone(`Hadiah tersimpan: ${result.name} untuk ${formatNumber(result.pointsCost)} poin. ${validity(card.validDays)}.`);
      else setError(result.error);
    });

  // Someone who can only read gets no form to fill in, only the reward that is on.
  if (card && !canWrite) return null;
  // Shown at once and kept after the refresh takes the card away, in the same place (#638 item 3).
  if (done) {
    return (
      <section ref={statusRef} className="crm-card crm-rise" aria-label="Hadiah poin" onAnimationEnd={bringIntoView}>
        <p role="status">
          {done} <Link href={vouchersHref}>Ubah di Voucher</Link>
        </p>
      </section>
    );
  }
  if (!card) {
    if (!existing) return null;
    return (
      <section className="crm-card crm-rise" aria-label="Hadiah poin">
        <p>
          Hadiah poin: {existing.name} untuk {formatNumber(existing.pointsCost)} poin{existing.startsOn ? `, dijadwalkan mulai ${existing.startsOn}` : ""}.{" "}
          <Link href={vouchersHref}>{canWrite ? "Ubah di Voucher" : "Lihat di Voucher"}</Link>
        </p>
      </section>
    );
  }

  const spend = Number(points) > 0 ? Number(points) * card.spendPerPoint : 0;
  return (
    <section className="crm-card crm-starter crm-rise" aria-labelledby={headingId}>
      <h2 id={headingId}>Tambah hadiah</h2>
      <p className="admin-muted">Tamu menukar poinnya dengan satu item gratis. Pilih itemnya, lalu tambahkan.</p>
      <div>
        <span id={`${headingId}-item`}>Item gratis:</span>
        <div className="crm-starter-chips" role="radiogroup" aria-labelledby={`${headingId}-item`}>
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
              />
              {dish.name}
            </label>
          ))}
          <label className={other ? "is-on" : undefined}>
            <input type="radio" name={`${headingId}-dish`} checked={other} onChange={() => setOther(true)} />
            Item lain…
          </label>
        </div>
        {other && (
          <label className="crm-starter-other">
            <span>Item gratis</span>
            <select value={dishId} onChange={(event) => setDishId(event.target.value)}>
              <option value="" disabled>
                Pilih dari menu
              </option>
              {card.dishes.map((dish) => (
                <option key={dish.id} value={dish.id}>
                  {dish.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label className="crm-starter-other">
        <span>Ditukar dengan (poin)</span>
        <input name="pointsCost" inputMode="numeric" value={points} onChange={(event) => setPoints(event.target.value)} aria-describedby={`${headingId}-help`} />
      </label>
      <p id={`${headingId}-help`} className="admin-muted crm-starter-note">
        {spend > 0 ? `Dengan aturan sekarang, ${formatNumber(Number(points))} poin kira-kira dari belanja ${formatIdr(spend)}. ` : ""}{validity(card.validDays)}.
      </p>
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="admin-button crm-starter-apply" onClick={add} disabled={!canAddReward(dishId, pending)}>
        {pending ? "Menyimpan…" : "Tambah hadiah"}
      </button>
    </section>
  );
}
