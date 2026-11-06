"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
import { DOCUMENT_LANG } from "@/lib/document-lang";

/*
 * Last-resort screen when a page crashes outside every nearer error boundary, in any service. It
 * replaces the root layout, so it brings its own <html> and plain styles. The error goes to Sentry
 * (docs/TELEMETRY.md); the guest or staff member gets one clear way out.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang={DOCUMENT_LANG}>
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", padding: 24, fontFamily: "system-ui, sans-serif", background: "#faf7f2", color: "#1f1a17" }}>
        <main style={{ maxWidth: 360, textAlign: "center" }}>
          <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>Halaman ini gagal dimuat</h1>
          <p style={{ margin: "0 0 20px", lineHeight: 1.5, color: "#5b524b" }}>
            Coba muat ulang. Jika masih gagal, tunggu sebentar lalu coba lagi.
            {error.digest ? <><br /><small>Kode: {error.digest}</small></> : null}
          </p>
          <button
            type="button"
            onClick={reset}
            style={{ minHeight: 44, padding: "0 20px", borderRadius: 999, border: 0, background: "#1f1a17", color: "#fff", fontSize: 16, cursor: "pointer" }}
          >
            Muat ulang
          </button>
        </main>
      </body>
    </html>
  );
}
