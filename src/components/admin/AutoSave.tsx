"use client";

import { unstable_rethrow, useRouter } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, CloudOff, LoaderCircle, Undo2 } from "lucide-react";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/** One form's save, as the status line reports it. */
export type FormSave =
  | { kind: "saving" }
  | { kind: "saved"; at: number; undoable: boolean }
  | { kind: "error"; message: string; retry: () => void }
  | { kind: "invalid"; message: string };

/** What the status line says for all the editor's forms: a problem first, then a save in progress. */
export function overallSave(saves: FormSave[]): FormSave | null {
  return (
    saves.find((save) => save.kind === "error") ??
    saves.find((save) => save.kind === "invalid") ??
    saves.find((save) => save.kind === "saving") ??
    saves.filter((save): save is Extract<FormSave, { kind: "saved" }> => save.kind === "saved").sort((a, b) => b.at - a.at)[0] ??
    null
  );
}

interface AutoSaveContextValue {
  report: (formId: string, save: FormSave) => void;
  /** Bumped after an undo, so forms remount with the values the server sends back. */
  generation: number;
}

const AutoSaveContext = createContext<AutoSaveContextValue | null>(null);

/** How long "Batalkan" stays next to "Tersimpan" after a save (design rule: toast 6 detik). */
export const UNDO_MS = 6000;

const OFFLINE = "Belum tersimpan: koneksi terputus. Isian Anda masih di sini.";

/**
 * Wraps an editor whose forms save themselves. Shows one status line that is always visible:
 * "Menyimpan…", "Tersimpan" (with "Batalkan" for a few seconds after an undoable save), or what
 * went wrong with "Coba lagi". Nothing typed is thrown away when a save fails.
 */
export function AutoSaveProvider({
  children,
  undo,
  undoLabel,
  version,
}: {
  children: ReactNode;
  /**
   * Changes whenever the saved data changes (the latest history row). After an undo the forms
   * remount once this moves, so they show the values the undo put back.
   */
  version: string;
  /** Puts back the last undoable save; null when there is nothing to undo or no permission. */
  undo: Action | null;
  /** What the undo puts back, e.g. "Harga Rp25.000 jadi Rp28.000". */
  undoLabel?: string | null;
}) {
  const [saves, setSaves] = useState<Record<string, FormSave>>({});
  const [generation, setGeneration] = useState(0);
  const router = useRouter();
  // Set by an undo: the version it was made at. Forms remount when the server sends a newer one.
  const [remountAfter, setRemountAfter] = useState<string | null>(null);
  const [seenVersion, setSeenVersion] = useState(version);
  if (version !== seenVersion) {
    // Adjusting state while rendering, as React documents for a prop that changed.
    setSeenVersion(version);
    if (remountAfter !== null) {
      setRemountAfter(null);
      setGeneration((value) => value + 1);
    }
  }
  const [undoOpen, setUndoOpen] = useState(0);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const pending = useRef(new Set<string>());

  const report = useCallback((formId: string, save: FormSave) => {
    if (save.kind === "saving") pending.current.add(formId);
    else pending.current.delete(formId);
    setSaves((current) => ({ ...current, [formId]: save }));
    if (save.kind === "saved" && save.undoable) {
      setUndoError(null);
      // A new number each time restarts the countdown below.
      setUndoOpen(save.at);
    }
  }, []);

  // The undo offer ends by itself.
  useEffect(() => {
    if (!undoOpen) return;
    const timer = window.setTimeout(() => setUndoOpen(0), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undoOpen]);

  // Leaving with a save still running or refused would lose it.
  useEffect(() => {
    const onLeave = (event: BeforeUnloadEvent) => {
      const unsaved = pending.current.size > 0 || Object.values(saves).some((save) => save.kind === "error" || save.kind === "invalid");
      if (unsaved) event.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [saves]);

  const runUndo = useCallback(async () => {
    if (!undo || undoing) return;
    setUndoing(true);
    try {
      const result = await undo({}, new FormData());
      if (result.error) setUndoError(result.error);
      else {
        setUndoOpen(0);
        setSaves({});
        setRemountAfter(version);
        router.refresh();
      }
    } catch (error) {
      unstable_rethrow(error);
      setUndoError("Belum dibatalkan: koneksi terputus. Coba lagi.");
    } finally {
      setUndoing(false);
    }
  }, [undo, undoing, version, router]);

  const shown = overallSave(Object.values(saves));
  const offerUndo = Boolean(undo) && shown?.kind === "saved" && undoOpen > 0;
  const value = useMemo(() => ({ report, generation }), [report, generation]);

  return (
    <AutoSaveContext.Provider value={value}>
      <div className="studio-save-status" data-state={undoError ? "error" : (shown?.kind ?? "saved")}>
        <p role="status" aria-live="polite">
          {undoError ? (
            <>
              <CloudOff size={16} aria-hidden="true" /> {undoError}
            </>
          ) : shown?.kind === "saving" ? (
            <>
              <LoaderCircle size={16} aria-hidden="true" className="studio-save-spin" /> Menyimpan…
            </>
          ) : shown?.kind === "error" || shown?.kind === "invalid" ? (
            <>
              <CloudOff size={16} aria-hidden="true" /> {shown.message}
            </>
          ) : (
            <>
              <Check size={16} aria-hidden="true" /> Tersimpan
            </>
          )}
        </p>
        {shown?.kind === "error" && !undoError ? (
          <button type="button" className="admin-button admin-button-quiet" onClick={shown.retry}>
            Coba lagi
          </button>
        ) : null}
        {offerUndo || undoError ? (
          <button type="button" className="admin-button admin-button-quiet" onClick={runUndo} disabled={undoing} aria-describedby={undoLabel ? "save-undo-what" : undefined}>
            <Undo2 size={16} aria-hidden="true" /> Batalkan
          </button>
        ) : null}
        {undoLabel && (offerUndo || undoError) ? (
          <span id="save-undo-what" className="admin-visually-hidden">
            {undoLabel}
          </span>
        ) : null}
      </div>
      {children}
    </AutoSaveContext.Provider>
  );
}

const snapshot = (form: HTMLFormElement) => JSON.stringify([...new FormData(form).entries()].map(([key, value]) => [key, String(value)]));

/** The label of the first field the browser refuses, with its reason. */
function invalidMessage(form: HTMLFormElement): string {
  const field = Array.from(form.elements).find(
    (element): element is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
      (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) && !element.validity.valid,
  );
  const label = field?.labels?.[0]?.textContent?.trim() || "isian";
  // The browser's own message follows the browser's language; the common case is said here in Studio's.
  if (field?.validity.valueMissing) return `Belum disimpan: ${label} belum diisi.`;
  return `Belum disimpan: periksa ${label}. ${field?.validationMessage ?? ""}`.trim();
}

/**
 * A form that saves itself: while typing, a moment after the last key; at once when a choice is
 * picked or a field is left. Enter saves too. A save that arrives while one runs waits for it, so
 * the last values always win. Needs an AutoSaveProvider above it.
 */
export function AutoSaveForm({
  action,
  children,
  className,
  undoable = false,
  delay = 800,
  "aria-label": ariaLabel,
}: {
  action: Action;
  children: ReactNode;
  className?: string;
  /** This form's saves can be undone from the status line. */
  undoable?: boolean;
  delay?: number;
  "aria-label"?: string;
}) {
  const context = useContext(AutoSaveContext);
  if (!context) throw new Error("AutoSaveForm needs an AutoSaveProvider");
  const { report, generation } = context;
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<number | null>(null);
  const running = useRef(false);
  const again = useRef(false);
  // What the form held at its last save (or when it appeared): an unchanged form is not saved again.
  const savedSnapshot = useRef<string | null>(null);
  useEffect(() => {
    if (formRef.current) savedSnapshot.current = snapshot(formRef.current);
  }, [generation]);
  // The latest save, for a retry button or a queued save to call.
  const saveRef = useRef<() => Promise<void>>(async () => {});

  const save = useCallback(async () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const form = formRef.current;
    if (!form) return;
    if (running.current) {
      again.current = true;
      return;
    }
    if (!form.checkValidity()) {
      report(formId, { kind: "invalid", message: invalidMessage(form) });
      return;
    }
    const current = snapshot(form);
    if (current === savedSnapshot.current) {
      // Typed back to what is saved: nothing to send, and any earlier refusal no longer applies.
      report(formId, { kind: "saved", at: 0, undoable: false });
      return;
    }
    running.current = true;
    report(formId, { kind: "saving" });
    try {
      const result = await action({}, new FormData(form));
      if (result.error) report(formId, { kind: "error", message: result.error, retry: () => void saveRef.current() });
      else {
        savedSnapshot.current = current;
        report(formId, { kind: "saved", at: Date.now(), undoable });
      }
    } catch (error) {
      unstable_rethrow(error);
      report(formId, { kind: "error", message: OFFLINE, retry: () => void saveRef.current() });
    } finally {
      running.current = false;
      if (again.current) {
        again.current = false;
        void saveRef.current();
      }
    }
  }, [action, formId, report, undoable]);

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const schedule = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), delay);
  }, [delay, save]);

  // React's onChange fires on every key in a text field; the native change event fires when a
  // choice is picked or a field is left, which is when a save should not wait.
  useEffect(() => {
    const form = formRef.current;
    // A tick later, so fields a choice updates through React state (hidden min/max) hold the new values.
    const onCommit = () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save(), 0);
    };
    form?.addEventListener("change", onCommit);
    return () => form?.removeEventListener("change", onCommit);
  }, [save]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return (
    <form
      ref={formRef}
      className={className}
      aria-label={ariaLabel}
      noValidate
      onInput={schedule}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Fragment key={generation}>{children}</Fragment>
    </form>
  );
}
