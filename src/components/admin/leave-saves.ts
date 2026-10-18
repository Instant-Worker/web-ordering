/*
 * Saves sent as staff leave a form that saves itself (#257). The form is gone by the time the
 * answer comes back, so a refused or failed save is kept here, outside React, and the Studio layout
 * says so on the page the person went to.
 */

export interface LeaveFailure {
  id: number;
  /** The form, as its accessible name says it, e.g. "Info dan harga". */
  what: string;
  /** The page the edit was typed on, to go back to. */
  href: string;
  message: string;
}

const OFFLINE = "koneksi terputus.";

let failures: LeaveFailure[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export function leaveFailures(): LeaveFailure[] {
  return failures;
}

export function subscribeLeaveFailures(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function dismissLeaveFailure(id: number): void {
  failures = failures.filter((failure) => failure.id !== id);
  emit();
}

/** Next.js signals a redirect or a not-found by throwing; that is navigation, not a failed save. */
const isNavigation = (error: unknown) => typeof (error as { digest?: unknown })?.digest === "string" && (error as { digest: string }).digest.startsWith("NEXT_");

/**
 * Sends a save for a form that is going away and keeps a failure where the next page can show it.
 * Resolves once the answer is in; it never throws.
 */
export async function sendOnLeave(send: () => Promise<{ error?: string }>, what: string, href: string): Promise<void> {
  let message: string | null = null;
  try {
    const result = await send();
    if (result.error) message = result.error;
  } catch (error) {
    if (!isNavigation(error)) message = OFFLINE;
  }
  if (message === null) return;
  failures = [...failures, { id: nextId++, what, href, message }];
  emit();
}

/**
 * Whether a form that is going away still holds an edit to send: one waiting for its moment, or one
 * typed while a save was running (queued behind it), that differs from what was last saved.
 */
export function holdsUnsentEdit(waiting: boolean, queued: boolean, typed: string | null, saved: string | null): boolean {
  return (waiting || queued) && typed !== null && typed !== saved;
}
