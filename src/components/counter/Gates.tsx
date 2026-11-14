"use client";

import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { CounterApiError } from "@/lib/counter/api";
import { enrollErrorMessage, type EnrollStart } from "@/lib/counter/enroll";
import { useCounter } from "./CounterProvider";
import { DayCloseButton } from "./DayClose";
import { IconMark } from "./icons";
import { openingCashAmount } from "@/lib/counter/cash";
import { rupiah } from "./format";
import { PrinterSetup } from "./PrinterSetup";

function Gate({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <main className="c-gate">
      <div className="c-gate-card">
        <div className="c-gate-mark">
          <IconMark />
          Servana Kasir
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

/**
 * A device that is not paired yet (KSR-11, ADR-110): sign in with the account of a manager or the owner,
 * then pick the store and name the device. No code from Studio. An account that may not pair devices is
 * told to ask a manager. [A: follows the Counter gate pattern; the PASANG frames of the Counter sheet were
 * not available to the build, check them against this screen.]
 */
export function PairScreen() {
  const { startEnroll, finishEnroll, cancelEnroll } = useCounter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [started, setStarted] = useState<EnrollStart | null>(null);
  const [storeId, setStoreId] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailField = useRef<HTMLInputElement>(null);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    if (!email.trim() || !password) {
      setError("Isi email dan kata sandi.");
      emailField.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await startEnroll(email, password);
      setStarted(result);
      setStoreId(result.stores.length === 1 ? result.stores[0].id : "");
      setPassword("");
    } catch (e) {
      setError(enrollErrorMessage(e instanceof CounterApiError ? e : null));
    } finally {
      setBusy(false);
    }
  }

  async function pair(event: FormEvent) {
    event.preventDefault();
    if (!storeId) return setError("Pilih cabang untuk perangkat ini.");
    setBusy(true);
    setError(null);
    try {
      await finishEnroll({ storeId, name });
    } catch (e) {
      // The pairing sign-in lasts 10 minutes: past it, start again from the sign-in.
      if (e instanceof CounterApiError && e.code === "unauthorized") setStarted(null);
      setError(enrollErrorMessage(e instanceof CounterApiError ? e : null));
      setBusy(false);
    }
  }

  async function otherAccount() {
    setStarted(null);
    setError(null);
    await cancelEnroll();
  }

  if (started) {
    return (
      <Gate title="Pasang perangkat ini" lead={`Masuk sebagai ${started.account.name}. Pilih cabang dan beri nama perangkat ini supaya mudah dikenali di Servana Studio.`}>
        <form className="c-gate-form" onSubmit={pair} noValidate>
          {started.stores.length > 1 ? (
            <fieldset className="c-field" aria-describedby={error ? "pair-error" : undefined}>
              <legend>Cabang</legend>
              {started.stores.map((store) => (
                <label key={store.id} className="c-switch">
                  <input type="radio" name="store" value={store.id} checked={storeId === store.id} onChange={() => setStoreId(store.id)} />
                  <span>
                    {store.name}
                    <small className="c-muted">{store.merchantName}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p>
              Cabang: <strong>{started.stores[0].name}</strong>
            </p>
          )}
          <label className="c-field">
            <span>Nama perangkat (boleh dikosongkan)</span>
            <input className="c-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Kasir depan" autoComplete="off" />
          </label>
          {error ? (
            <p id="pair-error" className="c-error" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="c-btn c-btn-primary c-btn-block c-btn-xl" disabled={busy}>
            {busy ? <ServingSpinner /> : null}
            {busy ? "Memasang…" : "Pasang perangkat"}
          </button>
          <button type="button" className="c-btn c-btn-ghost c-btn-block" onClick={() => void otherAccount()} disabled={busy}>
            Ganti akun
          </button>
        </form>
      </Gate>
    );
  }

  return (
    <Gate title="Pasang perangkat ini" lead="Perangkat ini belum dipasang. Masuk dengan akun manajer atau pemilik toko untuk memasangnya ke cabang.">
      <form className="c-gate-form" onSubmit={signIn} noValidate>
        <label className="c-field">
          <span>Email</span>
          <input
            ref={emailField}
            className="c-input"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            inputMode="email"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "pair-error" : undefined}
            autoFocus
          />
        </label>
        <label className="c-field">
          <span>Kata sandi</span>
          <input className="c-input" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        <button type="button" className="c-btn c-btn-quiet" aria-pressed={showPassword} onClick={() => setShowPassword((v) => !v)}>
          {showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
        </button>
        {error ? (
          <p id="pair-error" className="c-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="c-btn c-btn-primary c-btn-block c-btn-xl" disabled={busy}>
          {busy ? <ServingSpinner /> : null}
          {busy ? "Masuk…" : "Masuk"}
        </button>
      </form>
      <p className="c-gate-help">Kasir tidak bisa memasang perangkat. Bila Anda kasir, minta manajer atau pemilik toko memasang perangkat ini, lalu masuk dengan akun Anda sendiri.</p>
    </Gate>
  );
}

/** Right after pairing: the manager picks the stations and printers of this device, or leaves it for later. */
export function SetupScreen() {
  const { finishSetup, snapshot } = useCounter();
  return (
    <main className="c-gate c-gate-wide">
      <div className="c-gate-card">
        <div className="c-gate-mark">
          <IconMark />
          Servana Counter
        </div>
        <h1>Atur cetak perangkat ini</h1>
        <p>
          Perangkat {snapshot?.device.code} terpasang di {snapshot?.store.name}. Pilih station yang dicetak di sini dan printernya. Bisa diubah kapan saja di Pengaturan.
        </p>
        <PrinterSetup onDone={finishSetup} />
      </div>
    </main>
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
  const typed = openingCashAmount(text);
  const amount = typed ?? 0;
  const canManage = snapshot?.cashier.permissions.includes("shift.manage") ?? false;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (typed === null) return;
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
              <input className="c-input c-input-big" inputMode="numeric" value={typed === null ? "" : rupiah(typed)} placeholder="Rp 0" onChange={(e) => setText(e.target.value.replace(/\D/g, ""))} autoFocus />
            </label>
            <div className="c-quick" role="group" aria-label="Kas awal cepat">
              {OPENING_PRESETS.map((value) => (
                <button key={value} type="button" className="c-btn c-btn-ghost" onClick={() => setText(String(value))} aria-pressed={typed === value}>
                  {rupiah(value)}
                </button>
              ))}
            </div>
            {typed === null ? <p className="c-muted">Isi kas awal dengan angka, atau pilih Rp 0 kalau laci kosong.</p> : null}
            <button type="submit" className="c-btn c-btn-primary c-btn-block c-btn-xl" disabled={busy || typed === null}>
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
