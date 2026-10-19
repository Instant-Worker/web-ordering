"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { CounterApiError } from "@/lib/counter/api";
import { useCounter } from "./CounterProvider";
import { DayCloseButton } from "./DayClose";
import { IconMark } from "./icons";
import { parseRupiah, rupiah } from "./format";

function Gate({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <main className="c-gate">
      <div className="c-gate-card">
        <div className="c-gate-mark">
          <IconMark />
          Servana Counter
        </div>
        <h1>{title}</h1>
        <p>{lead}</p>
        {children}
      </div>
    </main>
  );
}

function messageOf(error: unknown): string {
  if (error instanceof CounterApiError) {
    if (error.code === "unauthorized") return error.message || "Tidak dikenali.";
    return error.message;
  }
  return "Terjadi kesalahan. Coba lagi.";
}

export function PairScreen() {
  const { pair } = useCounter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!code.trim()) {
      setError("Isi kode pasang dari Servana Studio.");
      // Back to the field that needs filling, not left on the button (#456).
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await pair(code);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Gate title="Hubungkan perangkat ini" lead="Masukkan kode pasang dari Servana Studio › Cabang › (nama cabang) › Perangkat & printer. Kode hanya berlaku sekali.">
      <form className="c-gate-form" onSubmit={submit} noValidate>
        <label className="c-field">
          <span>Kode pasang</span>
          <input
            ref={input}
            className="c-input c-input-big"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "pair-error" : undefined}
            autoFocus
          />
        </label>
        {error ? (
          <p id="pair-error" className="c-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="c-btn c-btn-primary c-btn-block c-btn-xl" disabled={busy}>
          {busy ? <ServingSpinner /> : null}
          {busy ? "Menghubungkan…" : "Hubungkan"}
        </button>
      </form>
    </Gate>
  );
}

/**
 * What the sign-in says when it fails. Wrong credentials read the same whatever the server worded
 * them; a lockout is shown as the server sent it, with its wait time, so a cashier who has the right
 * password knows to wait instead of trying again (#381).
 */
export function signInError(error: unknown): string {
  if (error instanceof CounterApiError && error.code === "unauthorized" && error.details?.reason === "invalid") return "Email atau kata sandi salah.";
  return messageOf(error);
}

export function SignInScreen() {
  const { signIn } = useCounter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!email.trim() || !password) return setError("Isi email dan kata sandi.");
    setBusy(true);
    setError(null);
    try {
      await signIn(email, password);
    } catch (e) {
      setError(signInError(e));
      setBusy(false);
    }
  }

  return (
    <Gate title="Masuk sebagai kasir" lead="Pakai email dan kata sandi akun staf Anda sendiri, supaya penjualan tercatat atas nama Anda.">
      <form className="c-gate-form" onSubmit={submit} noValidate>
        <label className="c-field">
          <span>Email</span>
          <input className="c-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" inputMode="email" autoFocus />
        </label>
        <label className="c-field">
          <span>Kata sandi</span>
          <input className="c-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        {error ? (
          <p className="c-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="c-btn c-btn-primary c-btn-block c-btn-xl" disabled={busy}>
          {busy ? <ServingSpinner /> : null}
          {busy ? "Masuk…" : "Masuk"}
        </button>
      </form>
      <p className="c-gate-help">
        Belum punya akun? Minta pemilik toko mengundang Anda di Servana Studio › Staf dengan peran Kasir. Buka link undangannya untuk membuat
        password, lalu masuk di sini.
      </p>
    </Gate>
  );
}

const OPENING_PRESETS = [0, 100_000, 200_000, 500_000];

/** No open shift on this device: count the float in the drawer and open one. */
export function OpenShiftScreen() {
  const { client, attempt, refresh, notify, snapshot, signOut } = useCounter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // One shift id and key per amount, so a retry after a lost answer does not open a second shift, and a
  // corrected amount is sent as a new request instead of replaying the first one.
  const command = useRef<{ id: string; key: string; amount: number | null }>({ id: client.newId(), key: client.newId(), amount: null });
  const amount = parseRupiah(text);
  const canManage = snapshot?.cashier.permissions.includes("shift.manage") ?? false;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    if (command.current.amount !== null && command.current.amount !== amount) {
      command.current = { id: client.newId(), key: client.newId(), amount };
    }
    command.current.amount = amount;
    const done = await attempt(() => client.send("POST", "shifts", { id: command.current.id, openingCash: amount }, command.current.key));
    if (done) {
      notify("success", `Shift dibuka dengan kas awal ${rupiah(amount)}.`);
      await refresh().catch(() => undefined);
    }
    setBusy(false);
  }

  return (
    <div className="c-screen c-center">
      <form className="c-gate-card" onSubmit={submit}>
        <h1>Buka shift</h1>
        <p>Hitung uang di laci sebelum mulai berjualan. Jumlah ini jadi kas awal shift.</p>
        {canManage ? (
          <>
            <label className="c-field">
              <span>Kas awal</span>
              <input className="c-input c-input-big" inputMode="numeric" value={amount ? rupiah(amount) : text} placeholder="Rp 0" onChange={(e) => setText(e.target.value)} autoFocus />
            </label>
            <div className="c-quick" role="group" aria-label="Kas awal cepat">
              {OPENING_PRESETS.map((value) => (
                <button key={value} type="button" className="c-btn c-btn-ghost" onClick={() => setText(String(value))} aria-pressed={amount === value && text !== ""}>
                  {rupiah(value)}
                </button>
              ))}
            </div>
            <button type="submit" className="c-btn c-btn-primary c-btn-block c-btn-xl" disabled={busy}>
              {busy ? <ServingSpinner /> : null}
              Buka shift
            </button>
          </>
        ) : (
          <>
            <p className="c-error" role="alert">
              Akun Anda tidak punya izin membuka shift. Minta supervisor membuka shift di perangkat ini.
            </p>
            <button type="button" className="c-btn c-btn-ghost c-btn-block" onClick={() => void signOut()}>
              Ganti akun
            </button>
          </>
        )}
      </form>
      <DayCloseButton />
    </div>
  );
}
