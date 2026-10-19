"use client";

import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { formatDateId, rewardSentence } from "@/lib/crm/reward-sentence";
import type { PromoScreen } from "../_lib/promo";
import { sendQuickPromo } from "../promo-actions";
import { useSendToast } from "./SendToast";

const count = (n: number) => new Intl.NumberFormat("id-ID").format(n);
/** Shown in place of each customer's own voucher code. */
const CODE_MASK = "••••••";
const PERCENT = 10;

type RewardChoice = "none" | "amount" | "percent" | "free_dish";

/** The body split so filled-in parts can be highlighted; an unknown variable stays visible. */
function pieces(body: string, vars: Record<string, string>) {
  const parts: { text: string; filled: boolean }[] = [];
  let last = 0;
  for (const m of body.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)) {
    if (m.index > last) parts.push({ text: body.slice(last, m.index), filled: false });
    parts.push(m[1] in vars ? { text: vars[m[1]], filled: true } : { text: m[0], filled: false });
    last = m.index + m[0].length;
  }
  if (last < body.length) parts.push({ text: body.slice(last), filled: false });
  return parts;
}

/**
 * Kirim promo on one screen (#400 unit 5, design crm-6): Kepada siapa → Hadiah → Isi pesan → Kirim,
 * four taps from Kirim pesan. The message is one of the approved styles with its gaps filled in; it
 * cannot be typed, because WhatsApp only sends approved templates.
 */
export function QuickPromo({ slug, screen, programHref }: { slug: string; screen: PromoScreen; programHref: string }) {
  const firstGroup = screen.groups.find((g) => g.audience > 0) ?? screen.groups[0];
  const [groupKey, setGroupKey] = useState(firstGroup.key);
  const [reward, setReward] = useState<RewardChoice>(screen.canReward ? "amount" : "none");
  const [dishId, setDishId] = useState(screen.dishes[0]?.id ?? "");
  const [styleKey, setStyleKey] = useState<string>("santai");
  const [measure, setMeasure] = useState(true);
  const [sendAt, setSendAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();
  const toast = useSendToast(slug);
  const ids = { group: useId(), reward: useId(), style: useId(), more: useId() };

  const group = screen.groups.find((g) => g.key === groupKey) ?? firstGroup;
  const style = group.styles.find((s) => s.style === styleKey) ?? group.styles[0];
  const audience = measure ? group.audience : group.audience + group.heldOut;
  const { amount, minSpend, validDays } = screen.suggested;
  const dish = screen.dishes.find((d) => d.id === dishId);
  const expires = new Date(screen.suggested.expiresAt);
  const program =
    reward === "amount"
      ? { name: "", discountType: "amount", value: amount, maxDiscount: null, minSpend }
      : reward === "percent"
        ? { name: "", discountType: "percent", value: PERCENT, maxDiscount: null, minSpend }
        : reward === "free_dish" && dish
          ? { name: `Gratis ${dish.name}`, discountType: "free_dish", value: 0, maxDiscount: null, minSpend }
          : null;
  const hadiah = rewardSentence(program, program ? { code: CODE_MASK, expiresAt: expires } : null);
  const preview = pieces(style.body, { nama: screen.sample.nama, cabang: screen.sample.cabang, hadiah, berlaku_sampai: formatDateId(expires) });

  const blocked = !screen.whatsAppReady
    ? "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya."
    : !style.ready
      ? "Gaya ini belum disetujui WhatsApp. Pilih gaya lain."
      : audience === 0
        ? "Belum ada pelanggan di kelompok ini yang bisa dikirimi."
        : reward === "free_dish" && !dish
          ? "Pilih item menu yang digratiskan."
          : null;

  const send = () =>
    start(async () => {
      setError(null);
      const result = await sendQuickPromo(slug, {
        group: group.key,
        reward:
          reward === "amount"
            ? { kind: "amount", amount }
            : reward === "percent"
              ? { kind: "percent", percent: PERCENT }
              : reward === "free_dish"
                ? { kind: "free_dish", dishId }
                : { kind: "none" },
        minSpend,
        validDays,
        style: style.style,
        measure,
        sendAt: sendAt ? new Date(`${sendAt}:00+07:00`).toISOString() : null,
        creationKey: screen.creationKey,
        holdoutSeed: screen.holdoutSeed,
      });
      if (!result.ok) return setError(result.error);
      setSent(true);
      if (sendAt) toast.done(`Promo dijadwalkan untuk ${count(result.audience)} orang. Bisa dibatalkan di Kirim pesan sebelum waktunya.`);
      else toast.sending(result.campaignId, result.audience);
    });

  const rewards: { key: RewardChoice; label: string }[] = screen.canReward
    ? [
        { key: "none", label: "Tanpa" },
        { key: "amount", label: formatIdr(amount) },
        { key: "percent", label: `${PERCENT}%` },
        ...(screen.dishes.length ? [{ key: "free_dish" as const, label: "Gratis 1 item" }] : []),
      ]
    : [{ key: "none", label: "Tanpa" }];

  return (
    <div className="crm-promo">
      {!screen.whatsAppReady && (
        <p className="crm-promo-warn" role="note">
          Pesan belum bisa terkirim: WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.
        </p>
      )}

      <fieldset className="crm-card crm-promo-step" aria-describedby={ids.group}>
        <legend>Kepada siapa</legend>
        <div className="crm-chips">
          {screen.groups.map((g) => (
            <label key={g.key} className={g.key === group.key ? "is-on" : undefined}>
              <input type="radio" name="kelompok" value={g.key} checked={g.key === group.key} onChange={() => setGroupKey(g.key)} disabled={sent} />
              {g.label} · {count(measure ? g.audience : g.audience + g.heldOut)}
            </label>
          ))}
        </div>
        <p id={ids.group} className="admin-muted">
          {group.note}
        </p>
      </fieldset>

      <fieldset className="crm-card crm-promo-step" aria-describedby={ids.reward}>
        <legend>Hadiah</legend>
        <div className="crm-chips">
          {rewards.map((r) => (
            <label key={r.key} className={r.key === reward ? "is-on" : undefined}>
              <input type="radio" name="hadiah" value={r.key} checked={r.key === reward} onChange={() => setReward(r.key)} disabled={sent} />
              {r.label}
            </label>
          ))}
        </div>
        {reward === "free_dish" && (
          <label className="crm-promo-dish">
            <span>Item yang digratiskan</span>
            <select value={dishId} onChange={(e) => setDishId(e.target.value)} disabled={sent}>
              {screen.dishes.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <p id={ids.reward} className="admin-muted">
          {!screen.canReward
            ? "Hadiah butuh izin voucher dari owner."
            : reward === "none"
              ? "Pesan tanpa voucher."
              : `Voucher pribadi, belanja minimal ${formatIdr(minSpend)}, berlaku ${validDays} hari.`}
        </p>
      </fieldset>

      <fieldset className="crm-card crm-promo-step" aria-describedby={ids.style}>
        <legend>Isi pesan</legend>
        <div className="crm-chips">
          {group.styles.map((s) => (
            <label key={s.style} className={s.style === style.style ? "is-on" : undefined}>
              <input type="radio" name="gaya" value={s.style} checked={s.style === style.style} onChange={() => setStyleKey(s.style)} disabled={sent} />
              {s.label}
              {!s.ready && <small> · belum disetujui</small>}
            </label>
          ))}
        </div>
        <div className="crm-sheet-preview">
          <p className="crm-sheet-bubble">{preview.map((p, i) => (p.filled ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</p>
        </div>
        <p id={ids.style} className="admin-muted">
          Nama, cabang, hadiah, dan tanggal terisi otomatis. Gaya pesan sudah disetujui WhatsApp, jadi tidak bisa diketik bebas.
        </p>
      </fieldset>

      <details className="crm-card crm-promo-more">
        <summary>Pengaturan lanjutan</summary>
        <p>
          Batas promo: paling banyak 1 promo per {screen.capDays} hari per pelanggan. <Link href={programHref}>Ubah</Link>
        </p>
        <label className="admin-check">
          <input type="checkbox" checked={measure} onChange={(e) => setMeasure(e.target.checked)} disabled={sent} /> Ukur hasilnya: {screen.holdoutPercent}% pelanggan sengaja
          tidak dikirimi, hasil dihitung 14 hari.
        </label>
        <label className="crm-promo-when">
          <span>Jadwalkan (kosongkan untuk kirim sekarang)</span>
          <input type="datetime-local" value={sendAt} onChange={(e) => setSendAt(e.target.value)} disabled={sent} />
        </label>
      </details>

      <p className="admin-muted crm-sheet-note">
        {count(audience)} orang sudah disaring: setuju terima promo, punya nomor
        {screen.capDays > 0 ? `, belum dapat promo ${screen.capDays} hari terakhir` : ""}.
        {measure && group.heldOut > 0 ? ` ${count(group.heldOut)} orang lagi sengaja tidak dikirimi untuk mengukur hasil.` : ""}
      </p>
      {(error || (!sent && blocked)) && (
        <p className="admin-error" role="alert">
          {error ?? blocked}
        </p>
      )}
      {sent ? (
        <Link href={`/admin/m/${slug}/crm/messages`} className="admin-button admin-button-link crm-sheet-send">
          Lihat hasil di Kirim pesan
        </Link>
      ) : (
        <button type="button" className="admin-button crm-sheet-send" onClick={send} disabled={pending || blocked !== null}>
          {pending ? "Mengirim…" : sendAt ? `Jadwalkan untuk ${count(audience)} orang` : `Kirim sekarang ke ${count(audience)} orang`}
        </button>
      )}
      {toast.element}
    </div>
  );
}
