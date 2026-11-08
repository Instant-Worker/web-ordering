"use client";

import { useCallback, useState, type FormEvent } from "react";
import { KdsBoard, type AdvanceResult, type BoardState } from "./KdsBoard";

/** A paired kitchen screen: the board, reading and moving tickets through /api/kds with the screen's cookie. */
export function ScreenBoard({ initial, storeName, brandVars }: { initial: BoardState; storeName: string; brandVars?: Record<string, string> }) {
  const load = useCallback(async (): Promise<BoardState> => {
    const response = await fetch("/api/kds/board", { cache: "no-store" });
    // A disabled or re-paired screen goes back to the pairing page instead of retrying forever.
    if (response.status === 401) {
      window.location.reload();
      throw new Error("unauthorized");
    }
    if (!response.ok) throw new Error(`board ${response.status}`);
    return response.json();
  }, []);

  const advance = useCallback(async (orderId: string): Promise<AdvanceResult> => {
    const response = await fetch("/api/kds/advance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId }),
    });
    if (response.status === 401) {
      window.location.reload();
      return { ok: false, error: "Layar ini sudah tidak terdaftar. Minta kode baru di Studio, menu Dapur." };
    }
    if (!response.ok) return { ok: false, error: "Tiket belum berubah karena ada gangguan di server. Coba ketuk lagi." };
    return response.json();
  }, []);

  return <KdsBoard variant="screen" initial={initial} storeName={storeName} load={load} advance={advance} brandVars={brandVars} />;
}

/** The one-time pairing form of a tablet. On success the page reloads onto the board. */
export function PairForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const code = String(new FormData(event.currentTarget).get("code") ?? "");
    if (!code.trim()) {
      setError("Isi kode pasang dari Studio, menu Dapur.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/kds/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      if (response.ok) {
        window.location.reload();
        return;
      }
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? "Kode belum bisa diperiksa. Coba lagi sebentar lagi.");
    } catch {
      setError("Tablet tidak tersambung ke server. Cek wifi, lalu coba lagi.");
    }
    setPending(false);
  }

  return (
    <form onSubmit={submit} aria-busy={pending}>
      <label>
        Kode pasang
        <input name="code" autoComplete="off" autoCapitalize="characters" maxLength={20} required aria-invalid={error ? true : undefined} aria-describedby="kds-pair-hint kds-pair-error" />
        <small id="kds-pair-hint">8 huruf dan angka, tanpa spasi.</small>
      </label>
      <p id="kds-pair-error" role="alert" className="admin-field-error">
        {error}
      </p>
      <button type="submit" disabled={pending}>
        {pending ? "Memeriksa..." : "Pasang layar"}
      </button>
    </form>
  );
}
