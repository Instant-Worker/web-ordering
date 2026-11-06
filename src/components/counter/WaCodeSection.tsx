"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CounterApiError } from "@/lib/counter/api";
import type { MemberApi } from "./MemberPanel";

/*
 * A redeem code the guest made over WhatsApp (#745 part d2, board f2-counter-tukar). The cashier sees that
 * a live code exists, its reward, cost and time left, and never the code: the guest reads it out, the
 * cashier types it and "Pakai tukar ini" sends it (2 taps). Points leave on that tap, the server reading
 * the balance again. A manager (order.discount) may ask to see the code, which the server audits. The
 * manual field is the fallback when the number is not found or the guest uses another number.
 */

/** A redeem code is 8 characters (32^8 space, server side). */
const CODE_LENGTH = 8;

export type WaCodeAnswer =
  | { state: "off" }
  | { state: "none" }
  | { state: "code"; code?: string; reward: string; pointsCost: number; expiresAt: string; expired: false; serverNow: string }
  | { state: "code"; expired: true; expiresAt: string; serverNow: string };

const clock = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }).replace(":", ".");
const countdown = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** The board's sentences (f2-counter-tukar), in one place so the test can hold them. */
export const waCodeText = {
  active: (reward: string, cost: number) => `Ada kode tukar aktif: ${reward}, ${cost.toLocaleString("id-ID")} poin`,
  remaining: (left: string) => `sisa ${left}`,
  hidden: "Kode tidak ditampilkan di sini. Minta tamu menunjukkan kode dari WhatsApp.",
  recheck: (cost: number) => `Saldo poin dicek ulang saat Anda menekan tombol. Berkurang ${cost.toLocaleString("id-ID")} poin saat dipakai.`,
  guestCode: "Kode tukar dari tamu (8 huruf atau angka)",
  use: "Pakai tukar ini",
  managerNote: "Manajer bisa melihat kodenya.",
  reveal: "Tampilkan kode",
  revealed: (code: string) => `Kode: ${code}`,
  revealedNote: "Hanya manajer (izin diskon) yang bisa melihat kode.",
  none: "Tidak ada kode tukar aktif untuk nomor ini. Tamu bisa kirim TUKAR ke WhatsApp Servana untuk membuat kode.",
  expired: (at: string) => `Kode tukar sudah berakhir pukul ${at}. Poin tidak berubah. Minta tamu kirim TUKAR lagi di WhatsApp untuk kode baru.`,
  wrong: (until: string | null) => `Kode tidak cocok. Periksa lagi dengan tamu.${until ? ` Kode lama tetap berlaku sampai ${until}.` : ""}`,
  changed: (why: string, until: string | null) => `Tidak bisa dipakai. ${why} Poin berubah sejak kode dibuat.${until ? ` Kode tetap berlaku sampai ${until}.` : ""}`,
  done: (reward: string, spent: number) => `Tukar dipakai. ${reward}. Poin berkurang ${spent.toLocaleString("id-ID")}. Tercatat atas nama Anda. Kode tukar sudah tidak berlaku lagi.`,
  manualAsk: "Tamu menyebut kode?",
  manualHint: "Cadangan bila nomor tidak ketemu atau tamu memakai nomor lain.",
  manualOpen: "Ketik kode manual",
  manualLabel: "Kode tukar dari tamu",
  manualCheck: "Pakai kode ini",
  manualNote: "Cadangan. Kode dicek ke server, tetap berlaku 15 menit sejak dibuat.",
  otherStore: "Kode ini dibuat untuk cabang lain. Minta tamu mengirim TUKAR dari cabang ini.",
};

export function WaCodeSection({
  api,
  phone,
  known,
  canReveal,
  disabled,
  ensureOrder,
  onUsed,
}: {
  api: MemberApi;
  /** The number the cashier typed and looked up. */
  phone: string;
  /** True when the lookup found a member; false shows only the manual field. */
  known: boolean;
  /** The cashier holds order.discount: "Tampilkan kode" is offered. */
  canReveal: boolean;
  disabled: boolean;
  /** The order this sheet pays; made from the cart when it is not yet one. */
  ensureOrder: () => Promise<string>;
  /** The order after the reward went on it. */
  onUsed: (orderId: string, outstanding: number, summary: string) => void;
}) {
  const id = useId();
  const [answer, setAnswer] = useState<WaCodeAnswer | null>(null);
  const [typed, setTyped] = useState("");
  const [manual, setManual] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Server time minus this tablet's clock when the answer came, so the countdown does not trust the tablet's clock (as pinFree.until). */
  const skew = useRef(0);
  const keys = useRef(new Map<string, string>());

  useEffect(() => {
    let cancelled = false;
    setAnswer(null);
    setShown(null);
    setProblem(null);
    if (!known) return;
    api
      .get<WaCodeAnswer>(`customers/wa-code?phone=${encodeURIComponent(phone.trim())}`)
      // A lookup that fails shows no section state; the manual field stays.
      .then((a) => {
        if (cancelled) return;
        skew.current = a.state === "code" ? new Date(a.serverNow).getTime() - Date.now() : 0;
        setNow(Date.now() + skew.current);
        setAnswer(a);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, phone, known]);

  const live = answer?.state === "code" && !answer.expired ? answer : null;
  const expiresAt = answer?.state === "code" ? answer.expiresAt : null;
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now() + skew.current), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  const until = expiresAt ? clock(expiresAt) : null;
  const lapsed = answer?.state === "code" && (answer.expired || new Date(answer.expiresAt).getTime() <= now);

  async function reveal() {
    setBusy(true);
    setProblem(null);
    try {
      const a = await api.get<WaCodeAnswer>(`customers/wa-code?phone=${encodeURIComponent(phone.trim())}&reveal=1`);
      if (a.state === "code" && !a.expired && a.code) setShown(a.code);
    } catch (e) {
      setProblem(e instanceof CounterApiError && e.status === 403 ? "Akun ini tidak punya izin melihat kode." : "Belum berhasil. Coba lagi.");
    } finally {
      setBusy(false);
    }
  }

  async function use(event: React.FormEvent) {
    event.preventDefault();
    const code = typed.trim().toUpperCase();
    if (!code) return;
    setBusy(true);
    setProblem(null);
    try {
      const target = await ensureOrder();
      // One UUID per typed code: a repeat after a lost answer is the same command, and the server's purchase key comes from the code.
      const key = keys.current.get(code) ?? api.newId();
      keys.current.set(code, key);
      const done = await api.send<{ outstanding: number; pointsSpent: number; discounts?: { name: string; memberVoucher?: boolean }[] }>("POST", `orders/${target}/wa-code`, { code }, key);
      const applied = done.discounts?.find((d) => d.memberVoucher)?.name;
      onUsed(target, done.outstanding, waCodeText.done(applied ?? live?.reward ?? "Hadiah", done.pointsSpent));
      setTyped("");
      setAnswer(null);
    } catch (e) {
      if (e instanceof CounterApiError) {
        const reason = e.details?.reason;
        if (reason === "wa_code_unknown" || reason === "wa_code_used" || reason === "wa_code_cancelled") setProblem(reason === "wa_code_unknown" ? waCodeText.wrong(until) : e.message);
        else if (reason === "wa_code_expired") setProblem(waCodeText.expired(until ?? ""));
        else if (reason === "wa_code_other_store") setProblem(waCodeText.otherStore);
        else if (reason === "points") setProblem(waCodeText.changed(e.message, until));
        else setProblem(e.isNetwork ? "Koneksi terputus sebelum ada jawaban. Tekan lagi; poin tidak akan terpotong dua kali." : e.message);
      } else {
        setProblem(e instanceof Error ? e.message : "Belum berhasil. Coba lagi.");
      }
    } finally {
      setBusy(false);
    }
  }

  const inputId = `${id}-code`;
  const form = (label: string, submit: string, note: string | null) => (
    <form className="c-member-row" onSubmit={use}>
      <label className="c-member-label" htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        className="c-input"
        autoComplete="off"
        autoCapitalize="characters"
        maxLength={CODE_LENGTH}
        value={typed}
        disabled={busy || disabled}
        aria-describedby={problem ? `${id}-problem` : undefined}
        onChange={(e) => setTyped(e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase())}
      />
      <button type="submit" className="c-btn c-btn-primary" disabled={busy || disabled || typed.trim().length < CODE_LENGTH}>
        {submit}
      </button>
      {note ? <p className="c-member-note">{note}</p> : null}
    </form>
  );

  return (
    <div className="c-member-card c-wa-code" role="group" aria-label="Kode tukar dari WhatsApp">
      {live && !lapsed ? (
        <>
          <p className="c-member-note">
            {/* Only the reward and its cost are a live region; the countdown ticks every second and stays outside it. */}
            <strong role="status">{waCodeText.active(live.reward, live.pointsCost)}</strong> · <span data-wa-countdown>{waCodeText.remaining(countdown(new Date(live.expiresAt).getTime() - now))}</span>
          </p>
          {shown ? (
            <p className="c-member-note">
              <strong>{waCodeText.revealed(shown)}</strong> {waCodeText.revealedNote}
            </p>
          ) : (
            <p className="c-member-note">{waCodeText.hidden}</p>
          )}
          {form(waCodeText.guestCode, waCodeText.use, waCodeText.recheck(live.pointsCost))}
          {canReveal && !shown ? (
            <div className="c-member-actions">
              <span className="c-member-note">{waCodeText.managerNote}</span>
              <button type="button" className="c-btn c-btn-ghost" disabled={busy || disabled} onClick={reveal}>
                {waCodeText.reveal}
              </button>
            </div>
          ) : null}
        </>
      ) : lapsed && until ? (
        <p className="c-member-note" role="status">
          {waCodeText.expired(until)}
        </p>
      ) : known && answer ? (
        <p className="c-member-note" role="status">
          {waCodeText.none}
        </p>
      ) : null}

      {manual || !known ? (
        form(waCodeText.manualLabel, waCodeText.manualCheck, waCodeText.manualNote)
      ) : !live || lapsed ? (
        <div className="c-member-actions">
          <span className="c-member-note">
            {waCodeText.manualAsk} {waCodeText.manualHint}
          </span>
          <button type="button" className="c-btn c-btn-ghost" disabled={busy || disabled} onClick={() => setManual(true)}>
            {waCodeText.manualOpen}
          </button>
        </div>
      ) : null}

      {problem ? (
        <p id={`${id}-problem`} className="c-field-error" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

