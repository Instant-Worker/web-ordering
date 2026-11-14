"use client";

import { createContext, startTransition, useActionState, useContext, useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const PendingContext = createContext(false);
/** The last answer of the form's action; exported for tests. */
export const ActionStateContext = createContext<ActionState>({});

interface ActionFormProps {
  action: Action;
  /** Passed as a createElement argument, not as a prop (react/no-children-prop). */
  children?: ReactNode;
  className?: string;
  /** Asks before submitting, for deletes. The question shows in the page, not in a browser dialog that a phone, a webview or a test runner may swallow (#1467). */
  confirm?: string;
  /**
   * Asks only when a field matches, for a question that some values need and others do not. It is data, not a function,
   * because a server page cannot pass a function to this client component.
   */
  confirmIf?: { field: string; pattern: string; message: string };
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
  confirmIf,
  resetOnSave = false,
  announceSaved = true,
  ...rest
}: ActionFormProps) {
  const [state, formAction, pending] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);
  const messageId = useId();
  // What was typed when staff pressed the button, held while the question is on screen.
  const [asking, setAsking] = useState<FormData | null>(null);
  const yesRef = useRef<HTMLButtonElement>(null);
  const question = (data: FormData) => confirm ?? (confirmIf && new RegExp(confirmIf.pattern).test(String(data.get(confirmIf.field) ?? "").trim()) ? confirmIf.message : null);

  useEffect(() => {
    if (asking) yesRef.current?.focus();
  }, [asking]);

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
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const formData = new FormData(event.currentTarget, submitter);
        if (question(formData)) {
          setAsking(formData);
          return;
        }
        startTransition(() => formAction(formData));
      }}
    >
      <PendingContext.Provider value={pending}>
        <ActionStateContext.Provider value={state}>{children}</ActionStateContext.Provider>
      </PendingContext.Provider>
      {asking && question(asking) ? (
        <div role="group" aria-label="Konfirmasi" className="admin-confirm" onKeyDown={(event) => event.key === "Escape" && setAsking(null)}>
          <p>{question(asking)}</p>
          <span className="studio-form-actions">
            <button
              ref={yesRef}
              type="button"
              className="admin-button admin-button-danger"
              onClick={() => {
                const formData = asking;
                setAsking(null);
                startTransition(() => formAction(formData));
              }}
            >
              Ya, lanjutkan
            </button>
            <button type="button" className="admin-button admin-button-quiet" onClick={() => setAsking(null)}>
              Batal
            </button>
          </span>
        </div>
      ) : null}
      {/* An error about one field shows on that field; this line still announces it. */}
      <p id={messageId} className={state.error ? (state.field ? "admin-error admin-visually-hidden" : "admin-error") : "admin-saved"} role="status" aria-live="polite">
        {state.error ?? (announceSaved && state.saved ? (state.notice ?? "Tersimpan.") : "")}
      </p>
    </form>
  );
}

interface ActionFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "name" | "aria-invalid" | "aria-describedby"> {
  name: string;
  label: string;
  /** Always shown under the input, such as the range it takes. */
  hint: string;
}

/** A labelled input inside an ActionForm that shows the action's error when the error is about it. */
export function ActionField({ name, label, hint, ...input }: ActionFieldProps) {
  const state = useContext(ActionStateContext);
  const hintId = useId();
  const errorId = useId();
  const error = state.error && state.field === name ? state.error : null;
  return (
    <label>
      {label}
      <input {...input} name={name} aria-invalid={error ? true : undefined} aria-describedby={error ? `${errorId} ${hintId}` : hintId} />
      <small id={hintId} className="admin-muted">
        {hint}
      </small>
      {error ? (
        <small id={errorId} className="admin-field-error">
          {error}
        </small>
      ) : null}
    </label>
  );
}

interface SubmitButtonProps {
  children?: ReactNode;
  variant?: "primary" | "quiet" | "danger";
  name?: string;
  value?: string;
  "aria-label"?: string;
  /** Off until the form can be sent; the label should then say what is missing. */
  disabled?: boolean;
}

export function SubmitButton({ children, variant = "primary", disabled = false, ...rest }: SubmitButtonProps) {
  const pending = useContext(PendingContext);
  const variantClass = variant === "primary" ? "" : ` admin-button-${variant}`;
  return (
    <button type="submit" className={`admin-button${variantClass}`} disabled={pending || disabled} {...rest}>
      {pending ? <ServingSpinner /> : null}
      {children}
    </button>
  );
}
