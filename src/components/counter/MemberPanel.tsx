"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CounterApiError } from "@/lib/counter/api";
import { rupiah } from "./format";

/*
 * "Pelanggan" on the pay sheet (#403, ADR-077). The cashier types the guest's number and sees a masked
 * name and level; the order collects points with nothing more. To show points and vouchers and use one,
 * the guest proves the number: a WhatsApp code they read out, or the member QR from "Poin saya" scanned
 * (a barcode scanner types it into the field, or the camera reads it where the browser can). The server
 * keeps the proof for this order for 10 minutes and decides everything; this panel only asks.
 *
 * A voucher with a code takes four taps: Cari, Kirim kode WA, Cek kode, Pakai. With the QR, two:
 * Pindai QR member (the scanner ends with Enter), Pakai.
 */

export type CustomerLookup =
  | { state: "off" }
  | { state: "new"; phone: string }
  | { state: "member"; phone: string; name: string; tier: { name: string; color: string } | null; mode: "points" | "stamps" };

export interface MemberVoucher {
  code: string;
  name: string;
  discountType: string;
  value: number;
  maxDiscount: number | null;
  minSpend: number;
  expiresAt: string;
}

export type MemberView =
  | { verified: false }
  | { verified: true; phone: string; member: null }
  | {
      verified: true;
      phone: string;
      expiresAt: string;
      member: {
        name: string;
        mode: "points" | "stamps";
        points: number;
        tier: { name: string; color: string } | null;
        stampCard: { filled: number; perCard: number } | null;
        vouchers: MemberVoucher[];
        rewards: { programId: string; name: string; pointsCost: number; affordable: boolean }[];
      };
      applied: { discountId: string; name: string; amount: number; removable: boolean } | null;
    };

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
}) {
  const id = useId();
  const [phone, setPhone] = useState(initialPhone ?? "");
  const [lookup, setLookup] = useState<CustomerLookup | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [proof, setProof] = useState<"code" | "qr" | null>(null);
  const [codeNote, setCodeNote] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [view, setView] = useState<MemberView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  // One key per voucher or reward until the server answers, so a tap after a lost answer is the same command.
  const keys = useRef(new Map<string, { key: string; purchase: string }>());
  const cameraSupported = typeof window !== "undefined" && "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);
  const disabled = busy || locked || !online;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      // The proof ran out between two taps: back to proving the number.
      if (e instanceof CounterApiError && e.details?.reason === "verification_required") setView(null);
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

  const find = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      setView(null);
      setProof(null);
      setCodeNote(null);
      setLookup(await api.get<CustomerLookup>(`customers/lookup?phone=${encodeURIComponent(phone.trim())}`));
    });
  };

  const sendCode = () =>
    run(async () => {
      const target = await order();
      const sent = await api.send<{ phone: string; expiresAt: string }>("POST", `orders/${target}/member/code`, { phone: phone.trim() }, api.newId());
      setProof("code");
      setCode("");
      setCodeNote(`Kode dikirim ke WhatsApp ${sent.phone}, berlaku sampai ${time(sent.expiresAt)}.`);
    });

  const verify = (body: { phone?: string; code?: string; memberToken?: string }) =>
    run(async () => {
      const target = await order();
      const answer = await api.send<MemberView>("POST", `orders/${target}/member/verify`, body, api.newId());
      setView(answer);
      setProof(null);
      setCamera(false);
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

  const refresh = async (target: string) => setView(await api.get<MemberView>(`orders/${target}/member`));

  const command = (name: string, path: string, body: (purchase: string) => unknown) =>
    run(async () => {
      const target = await order();
      const entry = keys.current.get(name) ?? { key: api.newId(), purchase: api.newId() };
      keys.current.set(name, entry);
      try {
        onOrder(await api.send<{ outstanding: number }>("POST", `orders/${target}/${path}`, body(entry.purchase), entry.key));
        keys.current.delete(name);
      } catch (e) {
        // Refused (not lost): the next tap is a new command.
        if (!(e instanceof CounterApiError && e.isNetwork)) keys.current.delete(name);
        throw e;
      }
      await refresh(target);
    });

  const remove = (discountId: string) =>
    run(async () => {
      const target = await order();
      onOrder(await api.send<{ outstanding: number }>("DELETE", `orders/${target}/discounts/${discountId}`, undefined, api.newId()));
      await refresh(target);
    });

  const member = view?.verified && view.member ? view : null;

  return (
    <section className="c-member" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="c-member-title">
        Pelanggan
      </h3>

      {!member ? (
        <form className="c-member-row" onSubmit={find}>
          <label className="c-member-label" htmlFor={`${id}-phone`}>
            No. HP pelanggan
          </label>
          <input
            id={`${id}-phone`}
            className="c-input"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            maxLength={20}
            placeholder="No. HP, misalnya 0812 3456 7890"
            value={phone}
            disabled={busy || locked}
            onChange={(e) => {
              setPhone(e.target.value);
              setLookup(null);
              setView(null);
              setProof(null);
            }}
          />
          <button type="submit" className="c-btn c-btn-ghost" disabled={disabled || phone.trim().length < 8}>
            Cari
          </button>
        </form>
      ) : null}

      {lookup && !member ? (
        <p className="c-member-note" role="status">
          {lookup.state === "off"
            ? "Program poin sedang tidak aktif."
            : lookup.state === "new"
              ? "Belum ada poin di nomor ini. Poin masuk ke nomor ini setelah pesanan."
              : `${lookup.name}${lookup.tier ? ` · ${lookup.tier.name}` : ""}. Poin pesanan ini masuk ke nomor ini.`}
        </p>
      ) : null}

      {lookup?.state === "member" && !view ? <p className="c-member-hint">Untuk melihat poin dan memakai voucher, minta tamu membuktikan nomornya.</p> : null}

      {!view && lookup?.state !== "off" ? (
        <div className="c-member-actions">
          {lookup?.state === "member" && codeAvailable ? (
            <button type="button" className="c-btn c-btn-ghost" disabled={disabled} onClick={sendCode}>
              Kirim kode WA
            </button>
          ) : null}
          {/* The QR needs no number typed: the guest's phone carries it. */}
          <button
            type="button"
            className="c-btn c-btn-ghost"
            disabled={disabled}
            aria-pressed={proof === "qr"}
            onClick={() => {
              setProof("qr");
              setToken("");
            }}
          >
            Pindai QR member
          </button>
        </div>
      ) : null}

      {proof === "code" && !view ? (
        <form className="c-member-row" onSubmit={checkCode}>
          <label className="c-member-label" htmlFor={`${id}-code`}>
            Kode dari WhatsApp tamu
          </label>
          <input
            id={`${id}-code`}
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

      {proof === "qr" && !view ? (
        <form
          className="c-member-row"
          onSubmit={(e) => {
            e.preventDefault();
            checkToken(token);
          }}
        >
          <label className="c-member-label" htmlFor={`${id}-qr`}>
            QR member dari HP tamu
          </label>
          <input
            id={`${id}-qr`}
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
          {camera ? <QrCamera onValue={checkToken} onError={(text) => (setCamera(false), setError(text))} /> : null}
        </form>
      ) : null}

      {view?.verified && !view.member ? (
        <p className="c-member-note" role="status">
          Nomor {view.phone} terverifikasi. Belum ada poin atau voucher; poin pesanan ini masuk ke nomor ini.
        </p>
      ) : null}

      {member?.member ? (
        <div className="c-member-card">
          <p className="c-member-who">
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

          {member.applied ? (
            <div className="c-member-item c-member-applied">
              <span>
                <strong>{member.applied.name}</strong>
                <small>Dipakai di pesanan ini · −{rupiah(member.applied.amount)}</small>
              </span>
              {member.applied.removable ? (
                <button type="button" className="c-btn c-btn-ghost" disabled={disabled} aria-label={`Hapus voucher ${member.applied.name}`} onClick={() => remove(member.applied!.discountId)}>
                  Hapus
                </button>
              ) : null}
            </div>
          ) : null}

          {member.member.vouchers.length ? (
            <ul className="c-member-list" aria-label="Voucher pelanggan">
              {member.member.vouchers.map((v) => (
                <li key={v.code} className="c-member-item">
                  <span>
                    <strong>{v.name}</strong>
                    <small>
                      {voucherValue(v)} · sampai {new Date(v.expiresAt).toLocaleDateString("id-ID", { day: "numeric", month: "short" })}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="c-btn c-btn-primary"
                    disabled={disabled || Boolean(member.applied)}
                    aria-label={`Pakai voucher ${v.name}`}
                    onClick={() => command(`voucher:${v.code}`, "member-voucher", () => ({ code: v.code }))}
                  >
                    Pakai
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="c-member-note">Belum ada voucher yang bisa dipakai di cabang ini.</p>
          )}

          {member.member.rewards.length ? (
            <ul className="c-member-list" aria-label="Tukar poin">
              {member.member.rewards.map((r) => (
                <li key={r.programId} className="c-member-item">
                  <span>
                    <strong>{r.name}</strong>
                    <small>{r.pointsCost.toLocaleString("id-ID")} poin</small>
                  </span>
                  <button
                    type="button"
                    className="c-btn c-btn-ghost"
                    disabled={disabled || Boolean(member.applied) || !r.affordable}
                    aria-label={`Tukar ${r.pointsCost} poin untuk ${r.name}`}
                    onClick={() => command(`reward:${r.programId}`, "member-reward", (purchase) => ({ id: purchase, programId: r.programId }))}
                  >
                    {r.affordable ? "Tukar" : "Poin kurang"}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {member.applied ? <p className="c-member-note">Satu voucher per pesanan. Hapus dulu untuk ganti.</p> : null}
          <p className="c-member-note">Bukti nomor berlaku sampai {time(member.expiresAt)}.</p>
        </div>
      ) : null}

      {!online ? <p className="c-member-note">Perlu internet untuk memakai poin dan voucher.</p> : null}
      <p className="c-field-error" role="alert">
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
