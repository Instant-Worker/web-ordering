"use client";

import { Check } from "lucide-react";
import QRCode from "qrcode";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PayTestCheck, PayTestStart } from "@/app/admin/(app)/m/[merchant]/payments/pay/actions";

interface Props {
  start: () => Promise<PayTestStart>;
  check: (testId: string) => Promise<PayTestCheck>;
  disabled: boolean;
  /** When the gateway last passed the test, from Pay; null when it has not. */
  passedAt: string | null;
}

type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "waiting"; testId: string; qr: string | null; expiresAt: number }
  | { kind: "passed"; at: number }
  | { kind: "failed" }
  | { kind: "error"; message: string };

const POLL_MS = 3_000;

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const dateText = (at: number) =>
  new Date(at).toLocaleString("id-ID", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });

/** "Coba bayar Rp10.000": shows the QR and follows its status until paid, expired or failed (design frames STUDIO SERVANA PAY 2 to 5). */
export function PayGatewayTest({ start, check, disabled, passedAt }: Props) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>(passedAt ? { kind: "passed", at: Date.parse(passedAt) } : { kind: "idle" });
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const waiting = phase.kind === "waiting" ? phase : null;
  const testId = waiting?.testId;
  const expiresAt = waiting?.expiresAt ?? 0;
  useEffect(() => {
    if (!testId) return;
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    const poll = setInterval(async () => {
      const answer = await check(testId).catch(() => null);
      if (!alive.current || !answer || "error" in answer) return;
      if (answer.state === "paid") {
        setPhase({ kind: "passed", at: Date.now() });
        router.refresh();
      } else if (answer.state === "pending") {
        if (Date.now() > expiresAt + POLL_MS) setPhase({ kind: "failed" });
      } else setPhase({ kind: "failed" });
    }, POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [testId, expiresAt, check, router]);

  async function begin() {
    setPhase({ kind: "starting" });
    const answer = await start().catch(() => null);
    if (!alive.current) return;
    if (!answer || "error" in answer) {
      setPhase({ kind: "error", message: answer?.error ?? "Uji tidak bisa dimulai. Coba lagi." });
      return;
    }
    const { test } = answer;
    const qr = test.instruction.kind === "qr_string" && test.instruction.value ? await QRCode.toDataURL(test.instruction.value, { margin: 1, width: 280, errorCorrectionLevel: "M" }).catch(() => null) : null;
    if (!alive.current) return;
    setNow(Date.now());
    setPhase({ kind: "waiting", testId: test.test_id, qr, expiresAt: Date.parse(test.expires_at) });
  }

  const busy = phase.kind === "starting" || phase.kind === "waiting";
  return (
    <div className="studio-pay-test">
      {phase.kind === "idle" || phase.kind === "starting" || phase.kind === "error" ? (
        <div className="studio-pay-test-row">
          <div>
            <h3>Uji pembayaran</h3>
            <p className="admin-muted">Buat tagihan Rp10.000 dan bayar sendiri. Uji berhasil membuat gateway ini siap dipakai.</p>
          </div>
          <button type="button" className="admin-button" disabled={disabled || busy} onClick={begin}>
            Coba bayar Rp10.000
          </button>
        </div>
      ) : null}

      <div aria-live="polite">
        {phase.kind === "waiting" ? (
          <div className="studio-pay-test-run">
            {phase.qr ? (
              // eslint-disable-next-line @next/next/no-img-element -- a data: URL made in the browser
              <img src={phase.qr} width={150} height={150} alt="Kode QRIS uji Rp10.000. Pindai dengan aplikasi sandbox gateway." />
            ) : (
              <p className="admin-muted">Gateway tidak memberi kode QR untuk uji ini.</p>
            )}
            <div>
              <p className="studio-pay-amount">Rp10.000</p>
              <p>
                <span className="studio-chip" data-tone="warning">Menunggu pembayaran</span>{" "}
                <span className="admin-muted">Kedaluwarsa dalam {clock(phase.expiresAt - now)}</span>
              </p>
              <p className="admin-muted">Pindai dengan aplikasi bank atau e-wallet sandbox, lalu bayar tepat Rp10.000. Status berubah sendiri di sini; tidak perlu muat ulang.</p>
              <button type="button" className="admin-button admin-button-quiet" onClick={() => setPhase({ kind: "idle" })}>
                Batalkan uji
              </button>
            </div>
          </div>
        ) : null}

        {phase.kind === "passed" ? (
          <div className="studio-pay-test-pass" role="status">
            <span className="studio-pay-test-tick" aria-hidden="true"><Check size={20} /></span>
            <div>
              <strong>Uji berhasil: Rp10.000 diterima</strong>
              <p className="admin-muted">{dateText(phase.at)}. Gateway ini siap dipakai untuk toko ini.</p>
            </div>
            <button type="button" className="admin-button admin-button-quiet" disabled={disabled} onClick={begin}>
              Uji lagi
            </button>
          </div>
        ) : null}

        {phase.kind === "failed" ? (
          <div className="studio-pay-test-fail" role="alert">
            <strong>Uji belum berhasil.</strong>
            <p>Tagihan kedaluwarsa sebelum dibayar, atau jumlah yang dibayar bukan tepat Rp10.000. Gateway tetap Draft. Coba lagi dan bayar tepat Rp10.000.</p>
            <button type="button" className="admin-button" disabled={disabled} onClick={begin}>
              Coba bayar Rp10.000
            </button>
          </div>
        ) : null}

        {phase.kind === "error" ? (
          <p className="admin-error" role="alert">
            {phase.message}
          </p>
        ) : null}
      </div>
    </div>
  );
}
