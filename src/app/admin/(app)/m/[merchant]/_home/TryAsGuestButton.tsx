"use client";

import { useState, useTransition } from "react";

/** "Coba": gets a test pass from the server, then opens the guest page with it as a full page load (ADR-058). */
export function TryAsGuestButton({ action }: { action: () => Promise<string | null> }) {
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <div className="setup-try">
      <button
        type="button"
        className="setup-go-quiet"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const url = await action();
            if (url) window.location.assign(url);
            else setFailed(true);
          })
        }
      >
        {pending ? "Membuka…" : "Coba"}
      </button>
      {failed && (
        <p className="admin-error" role="alert">
          Menu tamu belum bisa dibuka dari akun ini.
        </p>
      )}
    </div>
  );
}
