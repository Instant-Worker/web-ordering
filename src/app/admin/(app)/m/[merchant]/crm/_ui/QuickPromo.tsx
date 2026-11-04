"use client";

import Link from "next/link";
import { ResultMessage } from "./ResultMessage";
import { promoCapHref } from "../_lib/program-links";
import { EMAIL_INSTEAD, promoAudienceNote, promoChipLabel, promoConsentNote, promoEmailWindowNote, promoSendBlock, promoNoneBeforeEnd, promoSendWindowNote, promoSpreadNotes, promoRecipientsText, promoSendNowLabel, promoTestNote, promoUnconfirmedNote, promoBothNote } from "../_lib/promo-send-block";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { voucherVariables } from "@/lib/crm/reward-sentence";
import { withoutMissingVoucher, withoutRepeatedKak } from "@/lib/crm/fill-message";
import { NEUTRAL_PROMO_SUBJECT, outgoingPromoSubject, quotedWords, wordNoun } from "@/lib/crm/style-text";
import type { PromoScreen } from "../_lib/promo";
import { SHARED_NUMBER_NOTE } from "../_lib/campaign-status";
import { readPromoSentence, sendQuickPromo } from "../promo-actions";
import { useSendToast } from "./SendToast";
import { WhatsAppFilled } from "./WhatsAppText";

/** Shown in place of each customer's own voucher code. */
const CODE_MASK = "••••••";
const PERCENT = 10;

type Picked = { group?: boolean; reward?: boolean; validDays?: boolean; style?: boolean };

/** "dipilih AI" or "dipilih otomatis" (PM decision 2 of #400), next to what the sentence filled. */
function PickedTag({ by }: { by: "ai" | "keywords" }) {
  return <span className="crm-picked">{by === "ai" ? "dipilih AI" : "dipilih otomatis"}</span>;
}

type RewardChoice = "none" | "amount" | "percent" | "free_dish";
type Channel = "whatsapp" | "email" | "both";
const CHANNELS: { key: Channel; label: string }[] = [
  { key: "whatsapp", label: "WhatsApp" },
  { key: "email", label: "Email" },
  { key: "both", label: "WhatsApp dan email" },
];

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
  return withoutRepeatedKak(parts);
}

/** The preview's parts for the subject that will go out (`outgoingPromoSubject`): as written, the neutral one, or "Kabar dari <cabang>". */
function outgoingParts(
  subject: { text: string; filled: boolean }[],
  outgoing: { subject: string | null; word: string | null },
  vars: Record<string, string>,
) {
  if (outgoing.word === null) return subject;
  if (outgoing.subject === NEUTRAL_PROMO_SUBJECT) return [{ text: NEUTRAL_PROMO_SUBJECT, filled: false }];
  return pieces("Kabar dari {{cabang}}", vars);
}

/** An email preview's filled text: plain words, what a variable filled marked (WhatsApp's *bold* does not apply). */
function Filled({ parts }: { parts: readonly { text: string; filled: boolean }[] }) {
  return (
    <>
      {parts.map((p, i) => (p.filled ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

/**
 * Kirim promo on one screen (#400 unit 5, design crm-6): Kepada siapa → Hadiah → Isi pesan → Kirim,
 * four taps from Kirim pesan. The message is one of the approved styles with its gaps filled in; it
 * cannot be typed, because WhatsApp only sends approved templates.
 */
export function QuickPromo({
  slug,
  screen,
  programHref,
  initialSentence = null,
}: {
  slug: string;
  screen: PromoScreen;
  programHref: string;
  /** A sentence typed on Hari ini or Ringkasan (#544): read once on load, as if "Siapkan" was tapped. */
  initialSentence?: string | null;
}) {
  // "Kirim lagi" shows the source promo's own group, fixed: never a chip it might not match (#593 review 5600304483).
  const again = screen.again;
  const firstGroup = screen.groups.find((g) => g.audience > 0) ?? screen.groups[0];
  const [groupKey, setGroupKey] = useState(firstGroup.key);
  // A send again goes by its source's channel (ADR-082). Switching keeps the group, reward and style (#605).
  const [channelValue, setChannel] = useState<Channel>(again?.channel ?? (!screen.whatsAppReady && !screen.emailOff ? "email" : "whatsapp"));
  const channel = again?.channel ?? channelValue;
  const [reward, setReward] = useState<RewardChoice>(screen.canReward ? "amount" : "none");
  const [dishId, setDishId] = useState(screen.dishes[0]?.id ?? "");
  const [styleKey, setStyleKey] = useState<string>(again?.style ?? "santai");
  const [measure, setMeasure] = useState(true);
  const [sendAt, setSendAt] = useState("");
  const [amountValue, setAmountValue] = useState(screen.suggested.amount);
  const [percentValue, setPercentValue] = useState(PERCENT);
  const [validDaysValue, setValidDaysValue] = useState(screen.suggested.validDays);
  const [sentence, setSentence] = useState(initialSentence ?? "");
  const [picked, setPicked] = useState<Picked>({});
  const [pickedBy, setPickedBy] = useState<"ai" | "keywords">("keywords");
  const [reading, startReading] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();
  const toast = useSendToast(slug);
  const ids = { group: useId(), reward: useId(), style: useId(), more: useId(), channel: useId() };

  const group = again ? again.group : (screen.groups.find((g) => g.key === groupKey) ?? firstGroup);
  const email = channel === "email";
  // "WhatsApp dan email": one promo on two channels (#540, ADR-088). Its texts are the email's and the WhatsApp's.
  const both = channel === "both";
  const showEmail = email || both;
  // Who the picked group reaches on the picked channel; the group's own fields are WhatsApp's.
  const reach = email ? group.email : group;
  const emailStyle = group.email.styles.find((s) => s.style === styleKey) ?? group.email.styles[0];
  const style = email ? emailStyle : (reach.styles.find((s) => s.style === styleKey) ?? reach.styles[0]);
  // People counted once, whatever the number of messages they get.
  const counts = both ? group.both : reach;
  const audience = measure ? counts.audience : counts.audience + counts.heldOut;
  const { minSpend } = screen.suggested;
  const amount = amountValue;
  const validDays = validDaysValue;
  const dish = screen.dishes.find((d) => d.id === dishId);
  // The server's "now" plus the chosen validity, so the preview's date matches the voucher's.
  const expires = new Date(new Date(screen.suggested.expiresAt).getTime() + (validDays - screen.suggested.validDays) * 86_400_000);
  const program =
    reward === "amount"
      ? { name: "", discountType: "amount", value: amount, maxDiscount: null, minSpend }
      : reward === "percent"
        ? { name: "", discountType: "percent", value: percentValue, maxDiscount: null, minSpend }
        : reward === "free_dish" && dish
          ? { name: `Gratis ${dish.name}`, discountType: "free_dish", value: 0, maxDiscount: null, minSpend }
          : null;
  // The same variables the send fills: with "Tanpa" there is no code, value or date, so their words go (#584).
  // The name comes from the picked group (#587 item 8).
  // Email shows the code in its code card, not in *bold* (#539).
  const varsFor = (bold: boolean) => ({ nama: group.sampleName ?? screen.sample.nama, cabang: screen.sample.cabang, ...voucherVariables(program, program ? { code: CODE_MASK, expiresAt: expires } : null, { bold }) });
  const vars = varsFor(!showEmail);
  const preview = pieces(withoutMissingVoucher(style.body, vars), vars);
  const emailVars = varsFor(false);
  // Nobody to email in "WhatsApp dan email": no email preview, subject or subject warning (#756).
  const hideEmailPreview = both && group.both.email === 0;
  const emailPreview = both ? pieces(withoutMissingVoucher(emailStyle.body, emailVars), emailVars) : preview;
  const subject = showEmail && emailStyle.subject ? pieces(emailStyle.subject, emailVars) : null;
  // The subject that goes out, not the one saved: a saved subject that names a reward is replaced at send (#676).
  const outgoing = subject ? outgoingPromoSubject(subject.map((p) => p.text).join(""), screen.sample.cabang) : null;

  // The promo's own life: its voucher, or the no-voucher limit (#593 review 5600790556).
  // Only WhatsApp has a daily limit; email keeps the hours alone (ADR-082).
  const spread = screen.sendWindow && !email
    ? {
        // Test copies take the number's daily slots too (ADR-079). With both, only the WhatsApp side is limited.
        recipients: (both ? group.both.whatsapp + (measure ? 0 : group.both.heldOut) : audience) + counts.tests,
        backlog: screen.sendWindow.backlog,
        capacity: screen.sendWindow.capacity,
        promoEndsAt: program ? expires : new Date(screen.noVoucherEndsAt),
        voucher: Boolean(program),
      }
    : null;
  const blocked = promoSendBlock({
    whatsAppReady: email || screen.whatsAppReady,
    channelOff: showEmail ? screen.emailOff : null,
    styleReady: style.ready && (!both || emailStyle.ready),
    // Only test customers is QA's own test, not a send to nobody (the server's `reachRefusal` agrees).
    audience: audience + counts.tests,
    scheduled: Boolean(sendAt),
    freeDishMissing: reward === "free_dish" && !dish,
    again: Boolean(again),
    noneBeforeEnd: spread ? promoNoneBeforeEnd(spread) : null,
  });
  const spreadNotes = spread && !sendAt ? promoSpreadNotes(spread) : [];
  // The number's daily limit cannot carry all of it: the same promo can go by email (#605).
  const offerEmail = channel === "whatsapp" && !again && !sent && !screen.emailOff && (spreadNotes.length > 0 || (spread !== null && !sendAt && promoNoneBeforeEnd(spread) !== null));

  const send = () =>
    start(async () => {
      setError(null);
      const result = await sendQuickPromo(slug, {
        group: group.key,
        reward:
          reward === "amount"
            ? { kind: "amount", amount }
            : reward === "percent"
              ? { kind: "percent", percent: percentValue }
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
        // Always the source on a send again: the server reads its group from that promo (#593 review 5600304483).
        sourceCampaignId: again?.campaignId ?? null,
        channel,
      });
      if (!result.ok) return setError(result.error);
      setSent(true);
      // No guest matches: the toast names the test copies, never "0 orang" (ADR-079).
      if (sendAt) toast.done(`Promo dijadwalkan untuk ${promoRecipientsText(result.audience, result.tests)}. Bisa dibatalkan di Kirim pesan sebelum waktunya.`);
      else toast.sending(result.campaignId, result.audience, result.tests, channel);
    });

  const read = (text = sentence) =>
    startReading(async () => {
      setError(null);
      const result = await readPromoSentence(slug, text);
      if (!result.ok) return setError(result.error);
      const { intent } = result;
      const next: Picked = {};
      // A send again keeps its own group; the sentence fills only the reward, days and style.
      if (!again && intent.group && screen.groups.some((g) => g.key === intent.group)) {
        setGroupKey(intent.group);
        next.group = true;
      }
      if (intent.reward && (screen.canReward || intent.reward.kind === "none")) {
        const r = intent.reward;
        if (r.kind === "amount") setAmountValue(r.amount);
        if (r.kind === "percent") setPercentValue(r.percent);
        if (r.kind === "free_dish") setDishId(r.dishId);
        setReward(r.kind);
        next.reward = true;
      }
      let missing: string | null = null;
      if (!next.reward && intent.missingDish !== null && screen.canReward && screen.dishes.length) {
        // "gratis croissant" without croissant on the menu: ask for an item instead of keeping Rp10.000.
        setReward("free_dish");
        setDishId("");
        next.reward = true;
        const name = intent.missingDish.trim();
        missing = `${name ? `${name[0].toUpperCase()}${name.slice(1)}` : "Item itu"} tidak ada di menu. Pilih item yang digratiskan.`;
      }
      if (intent.validDays) {
        setValidDaysValue(intent.validDays);
        next.validDays = true;
      }
      if (intent.style) {
        setStyleKey(intent.style);
        next.style = true;
      }
      setPicked(next);
      setPickedBy(result.by);
      if (missing) setError(missing);
      else if (!next.group && !next.reward && !next.validDays && !next.style) setError("Belum ada yang bisa dipilih dari kalimat itu. Pilih sendiri di bawah.");
    });

  // Once per load, even under React's double effect in development.
  const readOnLoad = useRef(Boolean(initialSentence?.trim()));
  useEffect(() => {
    if (!readOnLoad.current) return;
    readOnLoad.current = false;
    read(initialSentence!);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the sentence the page was opened with
  }, []);

  const rewards: { key: RewardChoice; label: string }[] = screen.canReward
    ? [
        { key: "none", label: "Tanpa" },
        { key: "amount", label: formatIdr(amount) },
        { key: "percent", label: `${percentValue}%` },
        ...(screen.dishes.length ? [{ key: "free_dish" as const, label: "Gratis 1 item" }] : []),
      ]
    : [{ key: "none", label: "Tanpa" }];

  return (
    <div className="crm-promo">
      {!email && !screen.whatsAppReady && (
        <p className="crm-promo-warn" role="note">
          Pesan belum bisa terkirim: WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.
        </p>
      )}

      {!email && screen.sharedNumber && (
        <p className="crm-hint" role="note">
          {SHARED_NUMBER_NOTE}
        </p>
      )}

      <form
        className="crm-card crm-promo-ask"
        onSubmit={(event) => {
          event.preventDefault();
          read();
        }}
      >
        <label htmlFor={ids.more + "-ask"}>Mau kirim apa?</label>
        <div>
          <input
            id={ids.more + "-ask"}
            value={sentence}
            onChange={(e) => setSentence(e.target.value)}
            maxLength={300}
            placeholder="Contoh: voucher 10 ribu buat yang sebulan nggak datang"
            disabled={sent}
          />
          <button type="submit" className="admin-button" disabled={reading || sent || !sentence.trim()}>
            {reading ? "Membaca…" : "Siapkan"}
          </button>
        </div>
        <small className="admin-muted">Pilihan yang terisi dari kalimat Anda diberi tanda. Periksa sebelum mengirim.</small>
      </form>

      <fieldset className="crm-card crm-promo-step" aria-describedby={ids.channel}>
        <legend>Kirim lewat</legend>
        {again ? (
          <p className="crm-promo-fixed">
            <strong>{CHANNELS.find((c) => c.key === again.channel)?.label}</strong>
          </p>
        ) : (
          <div className="crm-chips">
            {CHANNELS.map((c) => (
              <label key={c.key} className={c.key === channel ? "is-on" : undefined}>
                <input type="radio" name="kanal" value={c.key} checked={c.key === channel} onChange={() => setChannel(c.key)} disabled={sent} />
                {c.label}
              </label>
            ))}
          </div>
        )}
        <p id={ids.channel} className="admin-muted">
          {both
            ? "Satu promo, satu voucher untuk dua kanal. Pelanggan yang setuju kedua kanal dapat dua pesan; yang setuju satu kanal dapat kanal itu saja; tanpa izin keduanya dilewati. Dihitung satu promo untuk batas promo."
            : email
            ? "Hanya ke email yang sudah dikonfirmasi pelanggan di Poin saya. Batas promo dihitung bersama WhatsApp."
            : again
              ? "Promo ini dikirim lagi lewat kanal yang sama."
              : "Ke nomor yang setuju terima promo lewat WhatsApp."}
        </p>
      </fieldset>

      <fieldset className="crm-card crm-promo-step" aria-describedby={ids.group}>
        <legend>Kepada siapa {picked.group && <PickedTag by={pickedBy} />}</legend>
        {screen.againRefusal && (
          <p className="crm-hint" role="note">
            {screen.againRefusal}
          </p>
        )}
        {again ? (
          <p className="crm-promo-fixed">
            <strong>{promoChipLabel({ label: group.label, ...counts }, { measure, scheduled: Boolean(sendAt) })}</strong>
          </p>
        ) : (
          <div className="crm-chips">
            {screen.groups.map((g) => (
              <label key={g.key} className={g.key === group.key ? "is-on" : undefined}>
                <input type="radio" name="kelompok" value={g.key} checked={g.key === group.key} onChange={() => setGroupKey(g.key)} disabled={sent} />
                {promoChipLabel({ label: g.label, ...(both ? g.both : email ? g.email : g) }, { measure, scheduled: Boolean(sendAt) })}
              </label>
            ))}
          </div>
        )}
        <p id={ids.group} className="admin-muted">
          {group.note}
          {again && !sent && (
            <>
              .{" "}
              <Link href={`/admin/m/${slug}/crm/messages/promo`}>Kirim ke kelompok lain sebagai promo baru</Link>
            </>
          )}
        </p>
        {!both && promoConsentNote(reach.noConsent, screen.canRecordConsent, channel) && (
          <p className="crm-hint">
            {promoConsentNote(reach.noConsent, screen.canRecordConsent, channel)}
            {/* Email consent comes only from the guest (ADR-080): no Studio button to send staff to. */}
            {!email && (
              <>
                {" "}
                <Link href={`/admin/m/${slug}/crm/customers`}>Buka Daftar pelanggan</Link>
              </>
            )}
          </p>
        )}
        {/* Said apart from consent, and in the words of the promo's result (PM CRM on #673). Nothing here emails them to confirm. */}
        {email && !both && promoUnconfirmedNote(reach.unconfirmed) && <p className="crm-hint">{promoUnconfirmedNote(reach.unconfirmed)}</p>}
      </fieldset>

      <fieldset className="crm-card crm-promo-step" aria-describedby={ids.reward}>
        <legend>Hadiah {picked.reward && <PickedTag by={pickedBy} />}</legend>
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
            <select
              value={dishId}
              onChange={(e) => {
                setDishId(e.target.value);
                setError(null);
              }}
              disabled={sent}
            >
              <option value="" disabled>
                Pilih item dari menu
              </option>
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
              : (
                <>
                  Voucher pribadi, belanja minimal {formatIdr(minSpend)}, berlaku {validDays} hari.{" "}
                  {picked.validDays && <PickedTag by={pickedBy} />}
                </>
              )}
        </p>
      </fieldset>

      <fieldset className="crm-card crm-promo-step" aria-describedby={ids.style}>
        <legend>Isi pesan {picked.style && <PickedTag by={pickedBy} />}</legend>
        <div className="crm-chips">
          {reach.styles.map((s) => (
            <label key={s.style} className={s.style === style.style ? "is-on" : undefined}>
              <input type="radio" name="gaya" value={s.style} checked={s.style === style.style} onChange={() => setStyleKey(s.style)} disabled={sent} />
              {s.label}
              {!s.ready && <small> · belum disetujui</small>}
            </label>
          ))}
        </div>
        <div className="crm-sheet-preview">
          {/* Nobody to greet: no "Halo Kak Agus" for an empty group (#587 item 8). */}
          {audience === 0 && counts.tests === 0 && !sendAt ? (
            <p className="crm-sheet-bubble crm-sheet-bubble-empty">Belum ada penerima.</p>
          ) : showEmail ? (
            <>
              {/* "WhatsApp dan email": the same words and one voucher on both, each as its channel shows them. */}
              {both && (
                <>
                  <p className="admin-muted crm-sheet-note">Lewat WhatsApp</p>
                  {group.both.whatsapp === 0 ? (
                    <p className="crm-sheet-bubble crm-sheet-bubble-empty">Tidak ada penerima WhatsApp.</p>
                  ) : (
                    <p className="crm-sheet-bubble">
                      <WhatsAppFilled parts={preview} />
                    </p>
                  )}
                  <p className="admin-muted crm-sheet-note">Lewat email</p>
                </>
              )}
              {/* Nobody to email: no preview or subject, which would read as if an email goes out (#756). */}
              {hideEmailPreview ? (
                <p className="crm-sheet-bubble crm-sheet-bubble-empty">Tidak ada penerima email.</p>
              ) : (
                /* The email's words; the merchant's layout, code card and unsubscribe footer are added at send (#539, ADR-076). */
                <div className="crm-sheet-bubble">
                  {subject && outgoing && (
                    <p>
                      <strong>
                        Subjek: <Filled parts={outgoingParts(subject, outgoing, emailVars)} />
                      </strong>
                    </p>
                  )}
                  <p>
                    <Filled parts={emailPreview} />
                  </p>
                </div>
              )}
            </>
          ) : (
            // Bold is found across the filled pieces, so *{{kode_voucher}}* shows bold, not starred (#599 S4).
            <p className="crm-sheet-bubble">
              <WhatsAppFilled parts={preview} />
            </p>
          )}
        </div>
        {showEmail && !hideEmailPreview && outgoing?.word != null && (
          <p className="admin-warning crm-sheet-note" role="note">
            {outgoing.bySender ? "Nama pengirim" : "Subjek tersimpan"} menyebut {quotedWords(outgoing.words)}, jadi subjek di atas diganti saat dikirim; nama cabangnya mengikuti cabang terakhir tiap pelanggan. Ganti {wordNoun(outgoing.words)} itu di Isi pesan.
          </p>
        )}
        <p id={ids.style} className="admin-muted">
          Nama, cabang, hadiah, dan tanggal terisi otomatis. Kata-katanya bisa diubah di Isi pesan.
        </p>
      </fieldset>

      <details className="crm-card crm-promo-more">
        <summary>Pengaturan lanjutan</summary>
        <p>
          Batas promo: paling banyak 1 promo per {screen.capDays} hari per pelanggan.{" "}
          <Link href={promoCapHref(programHref)}>Ubah di {screen.programLabel}</Link>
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

      {/* Guests only; the owner's test customers on their own line, which alone speaks when no guest matches (ADR-079). */}
      {!(counts.tests > 0 && audience === 0 && !sendAt) && (
        <p className="admin-muted crm-sheet-note">
          {promoAudienceNote({ audience, heldOut: counts.heldOut, capDays: screen.capDays, measure, scheduled: Boolean(sendAt), channel })}
        </p>
      )}
      {both && audience > 0 && !sendAt && <p className="admin-muted crm-sheet-note">{promoBothNote(group.both)}</p>}
      {counts.tests > 0 && <p className="admin-muted crm-sheet-note">{promoTestNote(counts.tests, audience)}</p>}
      {showEmail && <p className="admin-muted crm-sheet-note">{promoEmailWindowNote(screen.emailHours)}</p>}
      {!email && screen.sendWindow && <p className="admin-muted crm-sheet-note">{promoSendWindowNote(screen.sendWindow)}</p>}
      {/* Spread over days by the daily limit: said, never blocked (#593, PM CRM). Counted for a send now. */}
      {spreadNotes.map((note) => (
        <p key={note} className="admin-warning crm-sheet-note">
          {note}
        </p>
      ))}
      {(error || (!sent && blocked)) && (
        <ResultMessage reveal={Boolean(error)} className="admin-error" role="alert">
          {error ?? blocked}
        </ResultMessage>
      )}
      {offerEmail && (
        <button type="button" className="admin-link-button crm-sheet-note" onClick={() => setChannel("email")}>
          {EMAIL_INSTEAD}
        </button>
      )}
      {sent ? (
        <Link href={`/admin/m/${slug}/crm/messages`} className="admin-button admin-button-link crm-sheet-send">
          Lihat hasil di Kirim pesan
        </Link>
      ) : (
        <button type="button" className="admin-button crm-sheet-send" onClick={send} disabled={pending || blocked !== null}>
          {pending
            ? "Mengirim…"
            : sendAt
              ? "Jadwalkan"
              : promoSendNowLabel(audience, counts.tests)}
        </button>
      )}
      {toast.element}
    </div>
  );
}
