"use client";

import { useEffect, useId, useRef, useState } from "react";
import { WaCodeSection } from "./WaCodeSection";
import { normalizeMobilePhone } from "@/lib/contact";
import { CounterApiError } from "@/lib/counter/api";
import { memberPanelText, type LoyaltyMode } from "@/lib/counter/member-copy";
import { nationalPhone } from "@/lib/counter/receipt";
import { rupiah } from "./format";

/*
 * "Pelanggan" on the pay sheet (#403, ADR-077). The cashier types the guest's number and sees a masked
 * name and level; the order collects points with nothing more: "Cari" keeps the number on the order
 * (`order.customer_phone`), or, for a cart not yet an order, hands it to the sheet for the order it
 * makes (#608). To show points and vouchers and use one,
 * the guest proves the number: a WhatsApp code they read out, or the member QR from "Poin saya" scanned
 * (a barcode scanner types it into the field, or the camera reads it where the browser can). The server
 * keeps the proof for this order for 10 minutes and decides everything; this panel only asks.
 *
 * A voucher with a code takes four taps: Cari, Kirim kode WA, Cek kode, Pakai. With the QR, two:
 * Pindai QR member (the scanner ends with Enter), Pakai. Each step moves the focus to the next one, so
 * a scanner's keys and a keyboard land where they belong (QA B1 and M1 on #607).
 */

export type CustomerLookup =
  | { state: "off" }
  | { state: "new"; phone: string }
  | { state: "member"; phone: string; name: string; tier: { name: string; color: string } | null; mode: LoyaltyMode };

/** Whether the order can take it now, and why not in the cashier's words (M5 on #607); absent on older servers. */
interface Usable {
  usable?: boolean;
  why?: string | null;
}

export interface MemberVoucher extends Usable {
  code: string;
  name: string;
  discountType: string;
  value: number;
  maxDiscount: number | null;
  minSpend: number;
  expiresAt: string;
}

export interface AppliedVoucher {
  discountId: string;
  /** The order it sits on: on a table bill, one of its orders (#611). Absent on older servers. */
  orderId?: string;
  name: string;
  amount: number;
  removable: boolean;
}

/** On a table bill (#611): what the bill's number earns on, and the orders keeping a number of their own. */
export interface BillNote {
  amount: number;
  ownNumber: number;
  /** Stamp mode: the bill earns one stamp only from this amount (QA #655). */
  stampMinSpend?: number;
}

export type MemberView = (
  | { verified: false; phone?: string | null; applied?: AppliedVoucher | null }
  | { verified: true; phone: string; member: null }
  | {
      verified: true;
      phone: string;
      expiresAt: string;
      member: {
        name: string;
        mode: LoyaltyMode;
        points: number;
        tier: { name: string; color: string } | null;
        stampCard: { filled: number; perCard: number } | null;
        vouchers: MemberVoucher[];
        rewards: ({ programId: string; name: string; pointsCost: number; affordable: boolean } & Usable)[];
      };
      applied: AppliedVoucher | null;
    }
) & { bill?: BillNote };

/** What the panel needs of the Counter client: the same `get` and `send` as `useCounter().client`. */
export interface MemberApi {
  get<T>(path: string): Promise<T>;
  send<T>(method: "POST" | "DELETE", path: string, body?: unknown, key?: string): Promise<T>;
  newId(): string;
}

/** A voucher's value in a few words, from what Studio saved; nothing is made up. */
export function voucherValue(v: Pick<MemberVoucher, "discountType" | "value" | "maxDiscount" | "minSpend" | "name">): string {
  const parts = [v.discountType === "percent" ? `Diskon ${v.value}%` : v.discountType === "amount" ? `Potongan ${rupiah(v.value)}` : v.name];
  if (v.discountType === "percent" && v.maxDiscount) parts.push(`maks. ${rupiah(v.maxDiscount)}`);
  if (v.minSpend > 0) parts.push(`min. belanja ${rupiah(v.minSpend)}`);
  return parts.join(" · ");
}

const time = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });

/** The member QR as the guest's phone shows it (src/server/crm/members.ts). */
const MEMBER_TOKEN = /svm_[A-Za-z0-9_-]{32}/;

function message(error: unknown): string {
  if (error instanceof CounterApiError && error.isNetwork) return "Koneksi terputus sebelum ada jawaban. Tekan lagi; voucher tidak akan terpakai dua kali.";
  if (error instanceof CounterApiError && error.details?.reason === "code_wrong" && typeof error.details.attemptsLeft === "number") {
    return `Kodenya belum cocok. Sisa ${error.details.attemptsLeft} kali coba.`;
  }
  return error instanceof Error ? error.message : "Belum berhasil. Coba lagi.";
}

export function MemberPanel({
  api,
  online,
  codeAvailable,
  initialPhone,
  locked,
  ensureOrder,
  onOrder,
  mode = "points",
  orderId: knownOrder = null,
  orderNow = null,
  onNumber,
  billId = null,
  canReveal = false,
}: {
  api: MemberApi;
  online: boolean;
  /** WhatsApp can send a code; without it only the member QR proves the number. */
  codeAvailable: boolean;
  /** The cart's "No. HP pelanggan (poin)", if the cashier typed one. */
  initialPhone: string | null;
  /** A payment was taken or is being taken: the bill cannot change any more. */
  locked: boolean;
  /** The order this sheet pays, made from the cart if it is not yet one. Null when it could not. */
  ensureOrder: () => Promise<string | null>;
  /** The order after a voucher went on or came off, for the amount due. */
  onOrder: (order: { outstanding: number }) => void;
  /** The programme's unit, from the snapshot: stempel for a stamp card (M2 on #607). */
  mode?: LoyaltyMode;
  /**
   * An order that already exists, paid from Pesanan: the panel opens with its number (masked) and the
   * member voucher already on it, or the member still proved (M3 on #607).
   */
  orderId?: string | null;
  /**
   * The number the order collects on now (#608): `{ phone }` with the looked-up number while the cart
   * is not yet an order, so the sheet makes the order with it; `{ phone: null }` once the order itself
   * holds it (kept by "Cari" on an order, or proved), so the receipt reads it from the order; null when
   * the cashier changed the field after "Cari" on a cart, so the cart's own number counts again.
   */
  onNumber?: (number: { phone: string | null } | null) => void;
  /**
   * The order the sheet pays now, when it has one: a cart becomes one at the first payment try, also
   * one the total change stopped (#608). "Cari" puts the number on it rather than handing it on.
   */
  orderNow?: string | null;
  /**
   * A table bill the sheet pays (#611, ADR-081): the panel works on the bill, whose number goes on its
   * orders with no number of their own once it is paid, with one voucher for the whole bill.
   */
  billId?: string | null;
  /** The cashier holds order.discount: the WhatsApp redeem code can be shown to them (audited by the server). */
  canReveal?: boolean;
}) {
  const id = useId();
  const ids = {
    phone: `${id}-phone`,
    send: `${id}-send`,
    scan: `${id}-scan`,
    code: `${id}-code`,
    qr: `${id}-qr`,
    who: `${id}-who`,
    verified: `${id}-verified`,
    applied: `${id}-applied`,
    replace: `${id}-replace`,
  };
  const [phone, setPhone] = useState(initialPhone ?? "");
  const [lookup, setLookup] = useState<CustomerLookup | null>(null);
  // On a bill the bill's id stands where the order's would: the routes take one or the other.
  const [orderId, setOrderId] = useState<string | null>(knownOrder ?? billId);
  const [proof, setProof] = useState<"code" | "qr" | null>(null);
  const [codeNote, setCodeNote] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [view, setView] = useState<MemberView | null>(null);
  const [busy, setBusy] = useState(false);
  const [waDone, setWaDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The answer sits under the panel; on a bill its sentence pushes it below the sheet's fold (QA #654), so
  // an error scrolls into view where the cashier can read it.
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
  const [camera, setCamera] = useState(false);
  /**
   * QA M1 on #610: the order carries another number already. `confirm`: an unproven one, replaced only
   * after "Ganti nomor" (one tap); `proven`: the guest proved it, so only a proof of the new number does.
   */
  const [held, setHeld] = useState<{ kind: "confirm"; phone: string; current: string; found: CustomerLookup } | { kind: "proven"; current: string } | null>(null);
  // One key per voucher or reward until the server answers, so a tap after a lost answer is the same command.
  const keys = useRef(new Map<string, { key: string; purchase: string }>());
  // Where the focus goes once the step's answer is drawn, and where it came from (B1, M1 on #607): a
  // button that turns disabled while busy drops the focus to the page, so it is put back on purpose.
  const focusNext = useRef<string | null>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  const cameraSupported = typeof window !== "undefined" && "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);
  const disabled = busy || locked || !online;
  const text = memberPanelText(mode, Boolean(billId));
  /** The panel's routes: the order's, or the bill's. */
  const pathOf = (target: string) => (billId ? `table-sessions/${billId}` : `orders/${target}`);
  /** The typed number as the server keeps it, or null while it cannot be one yet. */
  const typedInFull = normalizeMobilePhone(phone.trim());

  useEffect(() => {
    if (busy) return;
    const wanted = focusNext.current ? document.getElementById(focusNext.current) : null;
    if (wanted) {
      if ((wanted as HTMLButtonElement).disabled) return;
      focusNext.current = null;
      cameFrom.current = null;
      wanted.focus();
      return;
    }
    const back = cameFrom.current;
    if (!back || focusNext.current) return;
    cameFrom.current = null;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost && back.isConnected && !(back as HTMLButtonElement).disabled) back.focus();
  });

  // Paying an order that exists already (M3 on #607): what the server knows of its guest, once.
  const opened = useRef(false);
  useEffect(() => {
    const known = billId ? `table-sessions/${billId}` : knownOrder ? `orders/${knownOrder}` : null;
    if (opened.current || !known || !online) return;
    opened.current = true;
    void api
      .get<MemberView>(`${known}/member`)
      .then(setView)
      .catch(() => undefined);
  }, [api, knownOrder, billId, online]);

  async function run(action: () => Promise<void>) {
    cameFrom.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      focusNext.current = null;
      // The proof ran out between two taps: back to proving the number.
      if (e instanceof CounterApiError && e.details?.reason === "verification_required") {
        setView(null);
        focusNext.current = ids.scan;
      }
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function order(): Promise<string> {
    if (orderId) return orderId;
    const made = await ensureOrder();
    if (!made) throw new Error("Pesanan belum bisa dibuat. Periksa keranjang lalu coba lagi.");
    setOrderId(made);
    return made;
  }

  /** Puts the number on the order that exists; then shows what the server knows of the order now. */
  async function keep(target: string, typed: string, replace: boolean) {
    try {
      await api.send("POST", `${pathOf(target)}/customer-phone`, replace ? { phone: typed, replace: true } : { phone: typed }, api.newId());
    } catch (e) {
      // Said as what happened to the number, not to a voucher.
      if (e instanceof CounterApiError && e.isNetwork) throw new Error(`Koneksi terputus sebelum nomor tersimpan di ${billId ? "bill" : "pesanan"}. Tekan Cari lagi.`);
      throw e;
    }
    onNumber?.({ phone: null });
    // The order's number and voucher as they are now, masked (its voucher row stays on screen).
    setView(await api.get<MemberView>(`${pathOf(target)}/member`).catch(() => null));
  }

  const focusAfter = (found: CustomerLookup) =>
    (focusNext.current = found.state === "off" ? ids.phone : found.state === "member" && codeAvailable ? ids.send : ids.scan);

  const find = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      setProof(null);
      setCodeNote(null);
      setHeld(null);
      const found = await api.get<CustomerLookup>(`customers/lookup?phone=${encodeURIComponent(phone.trim())}`);
      // "Poin pesanan ini masuk ke nomor ini" must be true when it shows (#608): the number goes on the
      // order before the answer is drawn. A refusal shows instead, and no promise does; the order's own
      // number and voucher stay on screen (QA m1 on #610).
      const typed = found.state === "off" ? null : normalizeMobilePhone(phone.trim());
      const existing = orderId ?? orderNow;
      if (typed && existing) {
        try {
          await keep(existing, typed, false);
        } catch (e) {
          const reason = e instanceof CounterApiError ? e.details?.reason : undefined;
          if (reason === "replace_confirm" && e instanceof CounterApiError) {
            setHeld({ kind: "confirm", phone: typed, current: String(e.details?.current ?? ""), found });
            focusNext.current = ids.replace;
            return;
          }
          if (reason === "proven_number") {
            // The lookup shows, so the cashier can ask the new number's owner for a proof.
            setHeld({ kind: "proven", current: String(e instanceof CounterApiError ? e.details?.current ?? "" : "") });
            setLookup(found);
            focusAfter(found);
            return;
          }
          throw e;
        }
      } else if (typed) {
        onNumber?.({ phone: typed });
      }
      if (!existing) setView(null);
      setLookup(found);
      focusAfter(found);
    });
  };

  /** "Ganti nomor": the one tap that replaces an unproven number already on the order. */
  const replaceNumber = () =>
    run(async () => {
      if (held?.kind !== "confirm") return;
      const existing = orderId ?? orderNow;
      if (!existing) return;
      await keep(existing, held.phone, true);
      setLookup(held.found);
      setHeld(null);
      focusAfter(held.found);
    });

  const sendCode = () =>
    run(async () => {
      const target = await order();
      const sent = await api.send<{ phone: string; expiresAt: string }>("POST", `${pathOf(target)}/member/code`, { phone: phone.trim() }, api.newId());
      setProof("code");
      setCode("");
      setCodeNote(`Kode dikirim ke WhatsApp ${sent.phone}, berlaku sampai ${time(sent.expiresAt)}.`);
      focusNext.current = ids.code;
    });

  const verify = (body: { phone?: string; code?: string; memberToken?: string }) =>
    run(async () => {
      const target = await order();
      const answer = await api.send<MemberView>("POST", `${pathOf(target)}/member/verify`, body, api.newId());
      // The proved number is the order's now (a member QR's is one the till never sees).
      onNumber?.({ phone: null });
      setView(answer);
      setProof(null);
      setCamera(false);
      focusNext.current = answer.verified && answer.member ? ids.who : ids.verified;
    });

  const checkCode = (event: React.FormEvent) => {
    event.preventDefault();
    void verify({ phone: phone.trim(), code: code.trim() });
  };

  const checkToken = (value: string) => {
    const found = value.match(MEMBER_TOKEN)?.[0];
    if (!found) return setError("Ini bukan QR member. Minta tamu membuka Poin saya.");
    void verify({ memberToken: found });
  };

  const refresh = async (target: string) => setView(await api.get<MemberView>(`${pathOf(target)}/member`));

  const command = (name: string, path: string, body: (purchase: string) => unknown) =>
    run(async () => {
      const target = await order();
      const entry = keys.current.get(name) ?? { key: api.newId(), purchase: api.newId() };
      keys.current.set(name, entry);
      try {
        onOrder(await api.send<{ outstanding: number }>("POST", `${pathOf(target)}/${path}`, body(entry.purchase), entry.key));
        keys.current.delete(name);
      } catch (e) {
        // Refused (not lost): the next tap is a new command.
        if (!(e instanceof CounterApiError && e.isNetwork)) keys.current.delete(name);
        throw e;
      }
      await refresh(target);
      focusNext.current = ids.applied;
    });

  const remove = (applied: AppliedVoucher) =>
    run(async () => {
      const target = await order();
      // A bill's voucher sits on one of its orders (#611); the amount due is the bill's.
      const removed = await api.send<{ outstanding: number }>("DELETE", `orders/${applied.orderId ?? target}/discounts/${applied.discountId}`, undefined, api.newId());
      onOrder(billId ? await api.get<{ outstanding: number }>(`table-sessions/${billId}`) : removed);
      await refresh(target);
      focusNext.current = ids.who;
    });

  const member = view?.verified && view.member ? view : null;
  // An order paid from Pesanan with no live proof: its number and voucher, without the member (M3).
  const onOrderOnly = view && !view.verified ? view : null;
  const shownApplied = member?.applied ?? onOrderOnly?.applied ?? null;
  const proving = !view || Boolean(onOrderOnly);
  /** What the bill's number earns on (PM rule 8 on #611), once the server said. */
  const short = view?.bill?.stampMinSpend !== undefined && view.bill.amount < view.bill.stampMinSpend ? rupiah(view.bill.stampMinSpend) : undefined;
  const earns = view?.bill ? text.billEarns(rupiah(view.bill.amount), view.bill.ownNumber, short) : null;

  const appliedRow = shownApplied ? (
    <div id={ids.applied} tabIndex={-1} className="c-member-item c-member-applied">
      <span>
        <strong>{shownApplied.name}</strong>
        <small>
          {text.usedHere} · −{rupiah(shownApplied.amount)}
        </small>
      </span>
      {shownApplied.removable ? (
        <button type="button" className="c-btn c-btn-ghost" disabled={disabled} aria-label={`Hapus voucher ${shownApplied.name}`} onClick={() => remove(shownApplied)}>
          Hapus
        </button>
      ) : null}
    </div>
  ) : null;

  return (
    <section className="c-member" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="c-member-title">
        Pelanggan
      </h3>

      {onOrderOnly?.phone && !lookup ? (
        <p className="c-member-note" role="status">
          {text.orderPhone(onOrderOnly.phone)}
        </p>
      ) : null}
      {!member && appliedRow ? <div className="c-member-card">{appliedRow}</div> : null}

      {!member ? (
        <form className="c-member-row" onSubmit={find}>
          <label className="c-member-label" htmlFor={ids.phone}>
            No. HP pelanggan
          </label>
          <input
            id={ids.phone}
            className="c-input"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            maxLength={20}
            placeholder="No. HP, misalnya 0812 3456 7890"
            value={phone}
            disabled={busy || locked}
            aria-describedby={typedInFull && !lookup ? `${id}-full` : undefined}
            onChange={(e) => {
              setPhone(e.target.value);
              setLookup(null);
              setHeld(null);
              setWaDone(null);
              // A number not looked up promises nothing: a cart goes back to its own number (#608).
              if (!(orderId ?? orderNow)) onNumber?.(null);
              if (!onOrderOnly) setView(null);
              setProof(null);
            }}
          />
          <button type="submit" className="c-btn c-btn-ghost" disabled={disabled || phone.trim().length < 8}>
            Cari
          </button>
          {/* In full before "Cari" keeps it on the order, so the cashier reads it back (PM on #610); once
              looked up, the answer above names it, so one number shows, not two (Hermes delta 2). */}
          {typedInFull && !lookup ? (
            <p id={`${id}-full`} className="c-member-note">
              {text.readBack(nationalPhone(typedInFull))}
            </p>
          ) : null}
        </form>
      ) : null}

      {held?.kind === "confirm" && !member ? (
        <div className="c-member-row">
          <p className="c-member-note" role="status">
            {text.replaceAsk(held.current)}
          </p>
          <button id={ids.replace} type="button" className="c-btn c-btn-primary" disabled={disabled} onClick={replaceNumber}>
            Ganti nomor
          </button>
        </div>
      ) : null}

      {lookup && !member ? (
        <p className="c-member-note" role="status">
          {held?.kind === "proven"
            ? `${lookup.state === "member" ? `${lookup.name}. ` : ""}${text.provenHeld}${held.current ? ` ${text.heldNumber(held.current)}` : ""}`
            : lookup.state === "off"
              ? text.off
              : lookup.state === "new"
                ? text.newNumber
                : text.member(`${lookup.name}${lookup.tier ? ` · ${lookup.tier.name}` : ""}`)}
          {earns && held?.kind !== "proven" && lookup.state !== "off" ? ` ${earns}` : ""}
        </p>
      ) : null}

      {lookup?.state === "member" && proving ? <p className="c-member-hint">{text.proveHint}</p> : null}

      {proving && lookup?.state !== "off" ? (
        <div className="c-member-actions">
          {lookup?.state === "member" && codeAvailable ? (
            <button id={ids.send} type="button" className="c-btn c-btn-ghost" disabled={disabled} onClick={sendCode}>
              Kirim kode WA
            </button>
          ) : null}
          {/* The QR needs no number typed: the guest's phone carries it. */}
          <button
            id={ids.scan}
            type="button"
            className="c-btn c-btn-ghost"
            disabled={disabled}
            aria-pressed={proof === "qr"}
            onClick={() => {
              setProof("qr");
              setToken("");
              setError(null);
              // The scanner types into whatever has the focus, then Enter: the field must have it (B1).
              focusNext.current = ids.qr;
            }}
          >
            Pindai QR member
          </button>
        </div>
      ) : null}

      {/* A guest's WhatsApp redeem code (#745 part d2): orders only, points programme, online. */}
      {proving && lookup && lookup.state !== "off" && !billId && mode === "points" && online && !locked ? (
        <WaCodeSection
          api={api}
          phone={phone}
          known={lookup.state === "member"}
          canReveal={canReveal}
          disabled={disabled}
          ensureOrder={order}
          onUsed={(target, outstanding, summary) => {
            onOrder({ outstanding });
            setWaDone(summary);
            void refresh(target).catch(() => undefined);
          }}
        />
      ) : null}
      {waDone ? (
        <p className="c-member-note" role="status">
          {waDone}
        </p>
      ) : null}

      {proof === "code" && proving ? (
        <form className="c-member-row" onSubmit={checkCode}>
          <label className="c-member-label" htmlFor={ids.code}>
            Kode dari WhatsApp tamu
          </label>
          <input
            id={ids.code}
            className="c-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="6 angka dari tamu"
            value={code}
            disabled={busy || locked}
            aria-describedby={`${id}-code-note`}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
          <button type="submit" className="c-btn c-btn-primary" disabled={disabled || code.length !== 6}>
            Cek kode
          </button>
          <p id={`${id}-code-note`} className="c-member-note">
            {codeNote}
          </p>
        </form>
      ) : null}

      {proof === "qr" && proving ? (
        <form
          className="c-member-row"
          onSubmit={(e) => {
            e.preventDefault();
            checkToken(token);
          }}
        >
          <label className="c-member-label" htmlFor={ids.qr}>
            QR member dari HP tamu
          </label>
          <input
            id={ids.qr}
            className="c-input"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Pindai QR di Poin saya"
            value={token}
            disabled={busy || locked}
            onChange={(e) => setToken(e.target.value.trim())}
          />
          <button type="submit" className="c-btn c-btn-primary" disabled={disabled || !token}>
            Cek QR
          </button>
          {cameraSupported ? (
            <button type="button" className="c-btn c-btn-ghost" disabled={disabled} aria-pressed={camera} onClick={() => setCamera((on) => !on)}>
              {camera ? "Tutup kamera" : "Pakai kamera"}
            </button>
          ) : null}
          {camera ? <QrCamera onValue={checkToken} onError={(problem) => (setCamera(false), setError(problem))} /> : null}
        </form>
      ) : null}

      {view?.verified && !view.member ? (
        <p id={ids.verified} tabIndex={-1} className="c-member-note" role="status">
          {text.verifiedNoMember(view.phone)}
          {earns ? ` ${earns}` : ""}
        </p>
      ) : null}

      {member?.member ? (
        <div className="c-member-card">
          <p id={ids.who} tabIndex={-1} className="c-member-who">
            <strong>{member.member.name}</strong>
            <span>
              {member.phone}
              {member.member.tier ? ` · ${member.member.tier.name}` : ""}
            </span>
          </p>
          <p className="c-member-balance">
            {member.member.mode === "stamps" && member.member.stampCard
              ? `${member.member.stampCard.filled} dari ${member.member.stampCard.perCard} stempel`
              : `${member.member.points.toLocaleString("id-ID")} poin`}
          </p>
          {earns ? <p className="c-member-note">{earns}</p> : null}

          {appliedRow}

          {member.member.vouchers.length ? (
            <ul className="c-member-list" aria-label="Voucher pelanggan">
              {member.member.vouchers.map((v, i) => {
                const why = v.usable === false ? (v.why ?? "Voucher ini belum bisa dipakai di pesanan ini.") : null;
                return (
                  <li key={v.code} className="c-member-item">
                    <span>
                      <strong>{v.name}</strong>
                      <small>
                        {voucherValue(v)} · sampai {new Date(v.expiresAt).toLocaleDateString("id-ID", { day: "numeric", month: "short" })}
                      </small>
                      {why ? <small id={`${id}-why-v${i}`}>{why}</small> : null}
                    </span>
                    <button
                      type="button"
                      className="c-btn c-btn-primary"
                      disabled={disabled || Boolean(member.applied) || Boolean(why)}
                      aria-label={`Pakai voucher ${v.name}`}
                      aria-describedby={why ? `${id}-why-v${i}` : undefined}
                      onClick={() => command(`voucher:${v.code}`, "member-voucher", () => ({ code: v.code }))}
                    >
                      Pakai
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="c-member-note">Belum ada voucher yang bisa dipakai di cabang ini.</p>
          )}

          {member.member.rewards.length ? (
            <ul className="c-member-list" aria-label={text.rewardsLabel}>
              {member.member.rewards.map((r, i) => {
                const why = r.affordable && r.usable === false ? (r.why ?? "Hadiah ini belum bisa dipakai di pesanan ini.") : null;
                return (
                  <li key={r.programId} className="c-member-item">
                    <span>
                      <strong>{r.name}</strong>
                      <small>{text.rewardCost(r.pointsCost)}</small>
                      {why ? <small id={`${id}-why-r${i}`}>{why}</small> : null}
                    </span>
                    <button
                      type="button"
                      className="c-btn c-btn-ghost"
                      disabled={disabled || Boolean(member.applied) || !r.affordable || Boolean(why)}
                      aria-label={text.rewardAria(r.name, r.pointsCost, r.affordable)}
                      aria-describedby={why ? `${id}-why-r${i}` : undefined}
                      onClick={() => command(`reward:${r.programId}`, "member-reward", (purchase) => ({ id: purchase, programId: r.programId }))}
                    >
                      {r.affordable ? "Tukar" : text.rewardShort}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {/* "Hapus dulu" only beside a Hapus the till shows: not for the guest's own voucher, nor while they pay online (QA N1 on #607). */}
          {member.applied ? <p className="c-member-note">{member.applied.removable ? `${text.onePer} Hapus dulu untuk ganti.` : text.onePer}</p> : null}
          <p className="c-member-note">Bukti nomor berlaku sampai {time(member.expiresAt)}.</p>
        </div>
      ) : null}

      {!online ? <p className="c-member-note">{text.offline}</p> : null}
      <p ref={errorRef} className="c-field-error" role="alert">
        {error ?? ""}
      </p>
    </section>
  );
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

/** The camera, read for a QR code a few times a second, where the browser has BarcodeDetector. */
function QrCamera({ onValue, onError }: { onValue: (value: string) => void; onError: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const done = useRef(onValue);
  const failed = useRef(onError);
  useEffect(() => {
    done.current = onValue;
    failed.current = onError;
  });

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let live = true;
    const Detector = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then(async (s) => {
        stream = s;
        if (!live || !video.current) return s.getTracks().forEach((t) => t.stop());
        video.current.srcObject = s;
        await video.current.play().catch(() => undefined);
        const detector = new Detector({ formats: ["qr_code"] });
        timer = setInterval(() => {
          if (!video.current) return;
          void detector
            .detect(video.current)
            .then((codes) => {
              const value = codes.find((c) => MEMBER_TOKEN.test(c.rawValue))?.rawValue;
              if (value && live) {
                live = false;
                done.current(value);
              }
            })
            .catch(() => undefined);
        }, 300);
      })
      .catch(() => failed.current("Kamera tidak bisa dibuka. Pakai pemindai atau ketik kodenya."));
    return () => {
      live = false;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return <video ref={video} className="c-member-camera" muted playsInline aria-label="Kamera untuk QR member" />;
}
