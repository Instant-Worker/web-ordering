"use client";

import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import type { PayTestCheck, PayTestStart } from "@/app/admin/(app)/m/[merchant]/payments/pay/actions";

interface Props {
  start: () => Promise<PayTestStart>;
  check: (testId: string) => Promise<PayTestCheck>;
  disabled: boolean;
}

type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "waiting"; testId: string; qr: string | null; expiresAt: number }
  | { kind: "done"; result: "paid" | "wrong_amount" | "expired" | "failed" }
  | { kind: "error"; message: string };

const POLL_MS = 3_000;
const RESULT_TEXT = {
  paid: "Lulus. Gateway menerima Rp10.000 dan Servana Pay mengetahuinya. Gateway sekarang bisa dipakai untuk pembayaran tamu.",
  wrong_amount: "Gateway melaporkan jumlah yang berbeda dari Rp10.000. Uji belum lulus; ulangi dan bayar tepat Rp10.000.",
  expired: "Waktu uji habis sebelum ada pembayaran. Mulai uji baru.",
  failed: "Gateway menolak atau membatalkan uji. Mulai uji baru.",
} as const;

/** "Coba bayar Rp10.000": shows the QR and follows its status until paid, expired or failed. */
export function PayGatewayTest({ start, check, disabled }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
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
    const timer = setInterval(async () => {
      const answer = await check(testId).catch(() => null);
      if (!alive.current || !answer || "error" in answer) return;
      if (answer.state === "paid" || answer.state === "wrong_amount" || answer.state === "expired") {
        setPhase({ kind: "done", result: answer.state });
      } else if (answer.state === "failed" || answer.state === "cancelled" || answer.state === "not_found") {
        setPhase({ kind: "done", result: "failed" });
      } else if (Date.now() > expiresAt + POLL_MS) {
        setPhase({ kind: "done", result: "expired" });
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [testId, expiresAt, check]);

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
    if (alive.current) setPhase({ kind: "waiting", testId: test.test_id, qr, expiresAt: Date.parse(test.expires_at) });
  }

  return (
    <div>
      <button type="button" className="admin-button" disabled={disabled || phase.kind === "starting" || phase.kind === "waiting"} onClick={begin}>
        Coba bayar Rp10.000
      </button>
      <div aria-live="polite">
        {phase.kind === "waiting" ? (
          <div>
            {phase.qr ? (
              // eslint-disable-next-line @next/next/no-img-element -- a data: URL made in the browser
              <img src={phase.qr} width={280} height={280} alt="Kode QRIS uji Rp10.000. Pindai dengan aplikasi sandbox gateway." />
            ) : (
              <p className="admin-muted">Gateway tidak memberi kode QR untuk uji ini.</p>
            )}
            <p className="admin-muted">Menunggu pembayaran Rp10.000 dari akun sandbox. Halaman ini memeriksa tiap beberapa detik.</p>
          </div>
        ) : null}
        {phase.kind === "done" ? <p role="status">{RESULT_TEXT[phase.result]}</p> : null}
        {phase.kind === "error" ? (
          <p className="admin-error" role="alert">
            {phase.message}
          </p>
        ) : null}
      </div>
    </div>
  );
}
