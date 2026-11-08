"use client";

import { startTransition, useActionState, useId } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { CopyText } from "./CopyText";
import type { InviteLinkState } from "./InviteLink";

type Action = (state: InviteLinkState, formData: FormData) => Promise<InviteLinkState>;

/** Per manager, per hour (`staff_reset_link`, `src/server/limits.ts`): the help text says the number. */
export const RESET_LINKS_PER_HOUR = 10;

function formatUntil(iso: string): string {
  return new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }).format(
    new Date(iso),
  );
}

/**
 * «Kirim tautan atur ulang kata sandi» for one staff member (KSR-12). The link is made on the server,
 * shown once and copied by hand: Servana sends nothing, so the manager passes it on in person or in a chat.
 * A new link stops the one before it, so the button asks first.
 */
export function StaffResetLink({ action, membershipId, name }: { action: Action; membershipId: string; name: string }) {
  const [state, formAction, pending] = useActionState(action, {});
  const helpId = useId();
  const messageId = useId();
  return (
    <div className="studio-reset-link">
      <form
        aria-label={`Tautan atur ulang kata sandi ${name}`}
        aria-busy={pending}
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          if (!window.confirm(`Buat tautan atur ulang kata sandi untuk ${name}? Tautan yang dibuat sebelumnya langsung berhenti.`)) return;
          const formData = new FormData(event.currentTarget);
          startTransition(() => formAction(formData));
        }}
      >
        <input type="hidden" name="membershipId" value={membershipId} />
        <button type="submit" className="admin-button admin-button-quiet" disabled={pending} aria-describedby={`${helpId} ${messageId}`}>
          {pending ? (
            <>
              <ServingSpinner />
              Membuat tautan…
            </>
          ) : (
            "Kirim tautan atur ulang kata sandi"
          )}
        </button>
        <p id={messageId} className={state.error ? "admin-error" : "admin-saved"} role="status" aria-live="polite">
          {state.error ?? ""}
        </p>
      </form>
      <small id={helpId} className="studio-muted">
        Servana tidak mengirim apa pun: tautan muncul di sini, salin lalu kirim sendiri ke {name} lewat WhatsApp atau langsung. Berlaku 2 jam dan hanya bisa dipakai
        sekali. Anda bisa membuat {RESET_LINKS_PER_HOUR} tautan per jam.
      </small>
      {state.link && <ResetPanel key={state.saved} link={state.link} name={name} />}
    </div>
  );
}

/** The link only exists after the action ran in the browser, so the origin is read at render. */
function ResetPanel({ link, name }: { link: NonNullable<InviteLinkState["link"]>; name: string }) {
  const url = `${window.location.origin}${link.path}`;
  return (
    <div className="studio-invite-link" role="region" aria-label={`Tautan atur ulang untuk ${name}`}>
      <p>
        Tautan untuk <strong>{name}</strong> ({link.email}). Tampil sekali ini saja dan berlaku sampai {formatUntil(link.expiresAt)}. Setelah {name} membuat kata
        sandi baru, akunnya keluar dari semua perangkat.
      </p>
      <CopyText value={url} label={`Tautan atur ulang kata sandi ${name}`} />
    </div>
  );
}
