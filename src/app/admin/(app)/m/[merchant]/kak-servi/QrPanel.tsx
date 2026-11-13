"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { QrView } from "@/server/whatsapp/merchant-session";
import { pollWaNumberAction } from "./actions";

const POLL_MS = 3000;

/**
 * The QR code to scan, kept fresh while it is on screen (WhatsApp changes it every few seconds until it is scanned).
 * It asks the server for the status and the picture; when the status moves on, the page reloads its card.
 */
export function QrPanel({ slug, status }: { slug: string; status: string }) {
  const router = useRouter();
  const [view, setView] = useState<QrView | null>(null);

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      try {
        const next = await pollWaNumberAction(slug);
        if (stopped || !next) return;
        setView(next);
        if (next.status !== status && !next.wrongPhone) router.refresh();
      } catch {
        // A missed poll is not an error to show: the next one tries again.
      }
    };
    void tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [slug, status, router]);

  return (
    <div className="order-wa-qr" role="region" aria-label="Kode QR untuk menautkan WhatsApp toko" aria-live="polite">
      {view?.wrongPhone ? (
        <>
          <p role="alert">Nomor yang dipindai bukan nomor yang Anda isi. Pakai HP dengan nomor itu, lalu buat kode QR lagi.</p>
          <button type="button" className="admin-button admin-button-quiet" onClick={() => router.refresh()}>
            Buat kode QR lagi
          </button>
        </>
      ) : view?.qr ? (
        // eslint-disable-next-line @next/next/no-img-element -- a data URL from the server; next/image has nothing to optimise
        <img src={view.qr} width={240} height={240} alt="Kode QR WhatsApp. Pindai dari WhatsApp di HP pemilik nomor." />
      ) : (
        <p className="admin-muted">Menyiapkan kode QR…</p>
      )}
    </div>
  );
}
