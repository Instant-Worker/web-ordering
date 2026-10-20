"use client";

import { unstable_rethrow, useRouter } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, CloudOff, LoaderCircle, Undo2 } from "lucide-react";
import type { ActionState } from "./action-state";
import { beginSend, leaveKey, leaveMessageFor, recordLeaveFailure, recordLeaveSaved, sendOnLeave, settleLeaveFailures } from "./leave-saves";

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

/**
 * Whether leaving now would lose work: a save running, an edit typed but not sent yet (still inside
 * the moment the form waits after the last key), or a save that failed or was refused.
 */
export function leaveLosesWork(running: number, typed: number, saves: FormSave[]): boolean {
  return running > 0 || typed > 0 || saves.some((save) => save.kind === "error" || save.kind === "invalid");
}

interface AutoSaveContextValue {
  report: (formId: string, save: FormSave) => void;
  /**
   * A form holds an edit it has not sent yet (`flush` sends it now), or no longer does (null).
   * Leaving the page asks first while any form does, and sends them.
   */
  typed: (formId: string, flush: (() => void) | null) => void;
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
  const unsent = useRef(new Map<string, () => void>());
  const typed = useCallback((formId: string, flush: (() => void) | null) => {
    if (flush) unsent.current.set(formId, flush);
    else unsent.current.delete(formId);
  }, []);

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
      if (!leaveLosesWork(pending.current.size, unsent.current.size, Object.values(saves))) return;
      event.preventDefault();
      // Send what was typed now rather than after the wait; if the person stays, it is saved.
      for (const flush of [...unsent.current.values()]) flush();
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
  const value = useMemo(() => ({ report, typed, generation }), [report, typed, generation]);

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
  return `Belum disimpan: ${invalidReason(form)}`;
}

/** What is wrong with the first field the browser refuses, in Studio's words where it can. */
function invalidReason(form: HTMLFormElement): string {
  const field = Array.from(form.elements).find(
    (element): element is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
      (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) && !element.validity.valid,
  );
  // `labels` is empty once React has taken the form out of the page (leaving the editor, #285), so
  // the label is also looked up inside the form itself.
  const labelElement =
    field?.labels?.[0] ?? (field?.id ? form.querySelector(`label[for="${CSS.escape(field.id)}"]`) : null) ?? field?.closest("label");
  const label = labelElement?.textContent?.trim() || "isian";
  // The browser's own message follows the browser's language; the common case is said here in Studio's.
  if (field?.validity.valueMissing) return `${label} belum diisi.`;
  return `periksa ${label}. ${field?.validationMessage ?? ""}`.trim();
}

/** How long after a tap on a link (or Back) a save that answers still counts as leaving the form. */
const NAVIGATION_MS = 10_000;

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
  const { report, typed, generation } = context;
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
  // The save in flight, so a form that is going away can send its queued edit after it.
  const inflight = useRef<Promise<void>>(Promise.resolve());
  // Set when the form unmounts: a save still running then reports to the next page, not here.
  const leaving = useRef(false);
  // When a tap on a link to another page, or Back, started leaving. The router holds that navigation
  // until a running save's server action answers, so the save succeeds with the form still here and
  // `leaving` still false (QA of #533). A save answering within NAVIGATION_MS of it says "tersimpan"
  // on the next page.
  const navigatingAt = useRef<number | null>(null);
  // Read by a save after the form is gone, so set while it renders (see the effect below).
  const labelRef = useRef(ariaLabel);
  const typedOn = useRef("");
  // The last save lost its connection: it is tried again by itself when the browser is back online (#268).
  // Only a save that threw: an answer with `error` is the server refusing these values, and sending
  // them again would be refused again. The editor's actions do not answer "offline" themselves.
  const lostConnection = useRef(false);
  // The last save that was refused or lost its connection while the form was still here, and is
  // still what the form holds: leaving then carries it to the next page (#285).
  const refused = useRef<{ send: () => Promise<ActionState>; what: string; href: string; message: string; newest: () => boolean; snapshot: string } | null>(null);
  // The values of the save now running, so leaving can tell whether the form holds anything newer.
  const sending = useRef<string | null>(null);
  // The latest save, for a retry button or a queued save to call.
  const saveRef = useRef<() => Promise<void>>(async () => {});

  const save = useCallback(async () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const form = formRef.current;
    if (!form) return;
    if (running.current) {
      // Queued behind the running save: still unsent, so leaving the page asks first (#257).
      again.current = true;
      return;
    }
    // From here the edit is either running, refused or saved, each of which the provider tracks.
    typed(formId, null);
    if (!form.checkValidity()) {
      // Leaving now is handled by the unmount, which checks the fields itself.
      refused.current = null;
      report(formId, { kind: "invalid", message: invalidMessage(form) });
      return;
    }
    const current = snapshot(form);
    if (current === savedSnapshot.current) {
      // Typed back to what is saved: nothing to send, and any earlier refusal no longer applies.
      refused.current = null;
      report(formId, { kind: "saved", at: 0, undoable: false });
      return;
    }
    running.current = true;
    sending.current = current;
    lostConnection.current = false;
    refused.current = null;
    report(formId, { kind: "saving" });
    let settle = () => {};
    inflight.current = new Promise<void>((resolve) => (settle = resolve));
    const data = new FormData(form);
    // Once the form is gone its status line is gone too: a failure goes to the next page instead.
    const send = () => action({}, data);
    // Read now, while this is still the form's page: once it is gone, location is the next page.
    const what = labelRef.current ?? "formulir";
    const href = typedOn.current || window.location.pathname + window.location.search;
    const key = leaveKey(href, what);
    // A send that leaves the editor later is newer than this one: then this answer decides no notice.
    const newest = beginSend(key);
    const leftWith = (message: string) => {
      if (newest()) recordLeaveFailure(send, what, href, message);
    };
    try {
      const result = await send();
      if (result.error) {
        if (leaving.current) leftWith(result.error);
        else {
          refused.current = { send, what, href, message: result.error, newest, snapshot: current };
          report(formId, { kind: "error", message: result.error, retry: () => void saveRef.current() });
        }
      } else {
        savedSnapshot.current = current;
        // Saved: coming back online has nothing left to retry (Hermes review 5564633254 on #295).
        lostConnection.current = false;
        // Newer values saved: a notice of this form's older, failed send must not offer them again.
        const isNewest = newest();
        if (isNewest) settleLeaveFailures(key);
        if (!leaving.current) report(formId, { kind: "saved", at: Date.now(), undoable });
        // Leaving while it ran (tapping a link blurs the field, which starts this save): the editor's
        // "Tersimpan" goes with the editor, so the next page says it (#422, QA of #515 and #533).
        const navigating = navigatingAt.current !== null && Date.now() - navigatingAt.current < NAVIGATION_MS;
        if ((leaving.current || navigating) && isNewest) recordLeaveSaved(key, what, href);
      }
    } catch (error) {
      if (leaving.current) {
        const message = leaveMessageFor(error);
        if (message !== null) leftWith(message);
      } else {
        unstable_rethrow(error);
        lostConnection.current = true;
        refused.current = { send, what, href, message: leaveMessageFor(error) ?? OFFLINE, newest, snapshot: current };
        report(formId, { kind: "error", message: OFFLINE, retry: () => void saveRef.current() });
      }
    } finally {
      running.current = false;
      sending.current = null;
      settle();
      if (again.current) {
        again.current = false;
        void saveRef.current();
      }
    }
  }, [action, formId, report, typed, undoable]);

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  // Back online: the save that lost its connection goes again, without waiting for "Coba lagi".
  useEffect(() => {
    const onOnline = () => {
      if (lostConnection.current) void saveRef.current();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  // The form's values at the last key, and the page they were typed on, so leaving the editor in
  // the app can still send them and say where they belong if that fails.
  const lastTyped = useRef<FormData | null>(null);
  const schedule = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), delay);
    if (formRef.current) lastTyped.current = new FormData(formRef.current);
    typedOn.current = window.location.pathname + window.location.search;
    typed(formId, () => void save());
  }, [delay, save, typed, formId]);

  // Leaving starts with a tap on a link to another page of this site (Studio's links are Next links,
  // which the router follows) or with Back. Read in the capture phase, before Link takes the click.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const to = new URL(anchor.href, window.location.href);
      if (to.origin !== window.location.origin) return;
      if (to.pathname === window.location.pathname && to.search === window.location.search) return;
      navigatingAt.current = Date.now();
    };
    const onPopState = () => {
      navigatingAt.current = Date.now();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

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

  // Leaving the editor inside the app (a link, the back button) unmounts the form. The page is in
  // the browser still, so every request runs to its end, and each one's refusal or lost connection
  // is shown on the page the person went to (LeaveSaveNotice, #257):
  // - a save already running finishes, and `leaving` sends its failure there (see save());
  // - an edit still waiting, or queued behind that save, is sent now (after the running one),
  //   unless it is what was saved;
  // - an edit the browser refuses (a required field left empty) cannot be sent, so the next page
  //   says so (#285);
  // - a save the server refused, or that lost its connection, just before leaving is still what
  //   the form holds: the next page says so, with "Simpan lagi" (#285).
  const actionRef = useRef(action);
  useEffect(() => {
    actionRef.current = action;
    labelRef.current = ariaLabel;
  }, [action, ariaLabel]);
  useEffect(() => {
    leaving.current = false;
    // The form element as mounted: React has detached the ref by the time the cleanup runs.
    const mountedForm = formRef.current;
    // Its page, for an edit that was only picked, never typed: by the cleanup, location is the next page.
    const mountedHref = window.location.pathname + window.location.search;
    return () => {
      leaving.current = true;
      const waiting = timer.current !== null;
      const queued = again.current;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      again.current = false;
      typed(formId, null);
      const form = mountedForm;
      // The form as it stands now, not as it was at the last key: fields that hold a change back
      // until it is complete (a group's rule, #295) write it into the form as they unmount, which
      // React does before this cleanup runs.
      const data = form ? new FormData(form) : lastTyped.current;
      const what = labelRef.current ?? "formulir";
      const href = typedOn.current || mountedHref;
      const current = data && JSON.stringify([...data.entries()].map(([key, value]) => [key, String(value)]));
      if (form && !form.checkValidity()) {
        // The browser refuses what the form holds, so there is nothing to send: say so instead.
        if (current !== null && current !== savedSnapshot.current) recordLeaveFailure(null, what, href, invalidReason(form));
        return;
      }
      // Nothing to keep: the form holds what is saved (typed back to it, too), or what is being sent
      // right now, whose own answer reports itself (see save()).
      if (!data || current === savedSnapshot.current) return;
      if (running.current && current === sending.current) return;
      // Already refused with exactly these values: sending them again would be refused again, so the
      // refusal is carried to the next page, unless a newer send of this form has started since.
      const last = refused.current;
      if (last && last.snapshot === current && !waiting && !queued) {
        if (last.newest()) recordLeaveFailure(last.send, last.what, last.href, last.message);
        return;
      }
      const send = () => actionRef.current({}, data);
      // Sent after a save still running, so the last values still win.
      void inflight.current.then(() => sendOnLeave(send, what, href));
    };
  }, [formId, typed]);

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
