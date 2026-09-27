"use client";

import { createContext, startTransition, useActionState, useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const PendingContext = createContext(false);

interface ActionFormProps {
  action: Action;
  children: ReactNode;
  className?: string;
  /** Asks before submitting, for deletes. */
  confirm?: string;
  /** Clears the fields after a successful save, for "add" forms. */
  resetOnSave?: boolean;
  /** Shows "Tersimpan" after a successful save. Off for small buttons such as move up/down. */
  announceSaved?: boolean;
  "aria-label"?: string;
}

/**
 * A form for one server action, with its error or "saved" message announced to screen readers.
 * It submits through a transition instead of `<form action>`, because React resets a form after
 * every action and staff would lose what they typed when the server refuses it.
 */
export function ActionForm({
  action,
  children,
  className,
  confirm,
  resetOnSave = false,
  announceSaved = true,
  ...rest
}: ActionFormProps) {
  const [state, formAction, pending] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);
  const messageId = useId();

  useEffect(() => {
    if (resetOnSave && state.saved) formRef.current?.reset();
  }, [resetOnSave, state.saved]);

  return (
    <form
      ref={formRef}
      className={className}
      aria-label={rest["aria-label"]}
      aria-busy={pending}
      aria-describedby={state.error ? messageId : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        if (confirm && !window.confirm(confirm)) return;
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const formData = new FormData(event.currentTarget, submitter);
        startTransition(() => formAction(formData));
      }}
    >
      <PendingContext.Provider value={pending}>{children}</PendingContext.Provider>
      <p id={messageId} className={state.error ? "admin-error" : "admin-saved"} role="status" aria-live="polite">
        {state.error ?? (announceSaved && state.saved ? "Tersimpan." : "")}
      </p>
    </form>
  );
}

interface SubmitButtonProps {
  children: ReactNode;
  variant?: "primary" | "quiet" | "danger";
  name?: string;
  value?: string;
  "aria-label"?: string;
}

export function SubmitButton({ children, variant = "primary", ...rest }: SubmitButtonProps) {
  const pending = useContext(PendingContext);
  const variantClass = variant === "primary" ? "" : ` admin-button-${variant}`;
  return (
    <button type="submit" className={`admin-button${variantClass}`} disabled={pending} {...rest}>
      {pending ? <ServingSpinner /> : null}
      {children}
    </button>
  );
}
