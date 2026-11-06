"use client";

import { startTransition, useActionState, useEffect, useId, useRef, type ReactNode } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { CopyText } from "./CopyText";

export interface QueueScreenState {
  error?: string;
  saved?: number;
  /** The screen's link without the origin. Shown once: only the token's hash is kept (ADR-104). */
  link?: { path: string; name: string };
}

type Action = (state: QueueScreenState, formData: FormData) => Promise<QueueScreenState>;

/** A form whose server action pairs or re-keys a queue screen, and shows the screen's full link once, right under the form. */
export function QueueScreenForm({
  action,
  children,
  submitLabel,
  confirm,
  variant = "primary",
  resetOnSave,
  ...rest
}: {
  action: Action;
  children?: ReactNode;
  submitLabel: string;
  confirm?: string;
  variant?: "primary" | "quiet";
  resetOnSave?: boolean;
  "aria-label"?: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);
  const messageId = useId();
  useEffect(() => {
    if (resetOnSave && state.saved) formRef.current?.reset();
  }, [resetOnSave, state.saved]);
  return (
    <div>
      <form
        ref={formRef}
        aria-label={rest["aria-label"]}
        aria-busy={pending}
        aria-describedby={state.error ? messageId : undefined}
        className="admin-form studio-invite-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          if (confirm && !window.confirm(confirm)) return;
          const formData = new FormData(event.currentTarget);
          startTransition(() => formAction(formData));
        }}
      >
        {children}
        <div className="studio-form-actions">
          <button type="submit" className={`admin-button${variant === "quiet" ? " admin-button-quiet" : ""}`} disabled={pending}>
            {pending ? <ServingSpinner /> : null}
            {submitLabel}
          </button>
        </div>
        <p id={messageId} className={state.error ? "admin-error" : "admin-saved"} role="status" aria-live="polite">
          {state.error ?? ""}
        </p>
      </form>
      {state.link && (
        <div className="studio-invite-link" role="region" aria-label={`Tautan layar ${state.link.name}`}>
          <p>
            Tautan layar <strong>{state.link.name}</strong>. Buka di browser layar antrean. Tautan ini hanya tampil sekali; kalau hilang, buat tautan baru.
          </p>
          <CopyText key={state.saved} value={`${window.location.origin}${state.link.path}`} label={`Tautan layar ${state.link.name}`} />
        </div>
      )}
    </div>
  );
}
