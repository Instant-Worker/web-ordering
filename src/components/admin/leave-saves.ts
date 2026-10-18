/*
 * Saves that finish after staff left a form that saves itself (#257): one sent as the form went
 * away, or one that was already running then. The form is gone by the time the answer comes back,
 * so a refused or failed save is kept here, outside React, with the values it carried, and the
 * Studio layout says so on the page the person went to, with "Simpan lagi".
 */

export interface LeaveFailure {
  id: number;
  /** The form it came from (its page and name): a newer send of that form replaces or clears it. */
  key: string;
  /** The form, as its accessible name says it, e.g. "Info dan harga". */
  what: string;
  /** The page the edit was typed on, to go back to. */
  href: string;
  /** The merchant of that page (`/admin/m/<slug>/…`), or null outside one. */
  merchant: string | null;
  message: string;
  /** Sends the same values again; the notice goes away and comes back only if that fails too. */
  retry: () => Promise<void>;
}

/** At most this many notices; the oldest go first. */
export const MAX_LEAVE_FAILURES = 3;
/** A notice nobody dismisses goes away after this long. */
export const LEAVE_FAILURE_MS = 10 * 60 * 1000;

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
  if (!failures.some((failure) => failure.id === id)) return;
  failures = failures.filter((failure) => failure.id !== id);
  emit();
}

/** Which form a notice belongs to, across mounts: the page it was typed on and the form's name. */
export function leaveKey(href: string, what: string): string {
  return `${href}\u0000${what}`;
}

/**
 * Drops the notices of a form whose newer values just saved, so "Simpan lagi" can never send older
 * values over them.
 */
export function settleLeaveFailures(key: string): void {
  if (!failures.some((failure) => failure.key === key)) return;
  failures = failures.filter((failure) => failure.key !== key);
  emit();
}

/** The merchant slug of a Studio path, or null outside a merchant's pages. */
export function merchantOfPath(path: string): string | null {
  return /^\/admin\/m\/([^/?#]+)/.exec(path)?.[1] ?? null;
}

/** The notices to show on `path`: inside a merchant's pages only that merchant's, elsewhere all. */
export function failuresFor(all: LeaveFailure[], path: string): LeaveFailure[] {
  const merchant = merchantOfPath(path);
  return merchant === null ? all : all.filter((failure) => failure.merchant === merchant);
}

type Send = () => Promise<{ error?: string }>;

/**
 * Keeps a save that failed after its form went away, with a retry that sends the same values. It
 * replaces any earlier notice of the same form: a notice always describes that form's newest send.
 */
export function recordLeaveFailure(send: Send, what: string, href: string, message: string): void {
  const id = nextId++;
  const key = leaveKey(href, what);
  const retry = async () => {
    dismissLeaveFailure(id);
    await sendOnLeave(send, what, href);
  };
  const others = failures.filter((failure) => failure.key !== key);
  failures = [...others, { id, key, what, href, merchant: merchantOfPath(href), message, retry }].slice(-MAX_LEAVE_FAILURES);
  emit();
  setTimeout(() => dismissLeaveFailure(id), LEAVE_FAILURE_MS);
}

/** Next.js signals a redirect or a not-found by throwing; that is navigation, not a failed save. */
const isNavigation = (error: unknown) => typeof (error as { digest?: unknown })?.digest === "string" && (error as { digest: string }).digest.startsWith("NEXT_");

/** The message for a save that threw: null for navigation, else a lost connection. */
export function leaveMessageFor(error: unknown): string | null {
  return isNavigation(error) ? null : OFFLINE;
}

/**
 * Sends a save for a form that is going away and keeps a failure where the next page can show it;
 * once it saves, any older notice of that form goes. Resolves once the answer is in; it never throws.
 */
export async function sendOnLeave(send: Send, what: string, href: string): Promise<void> {
  let message: string | null = null;
  try {
    const result = await send();
    if (result.error) message = result.error;
  } catch (error) {
    message = leaveMessageFor(error);
  }
  if (message !== null) recordLeaveFailure(send, what, href, message);
  else settleLeaveFailures(leaveKey(href, what));
}

/**
 * Whether a form that is going away still holds an edit to send: one waiting for its moment, or one
 * typed while a save was running (queued behind it), that differs from what was last saved.
 */
export function holdsUnsentEdit(waiting: boolean, queued: boolean, typed: string | null, saved: string | null): boolean {
  return (waiting || queued) && typed !== null && typed !== saved;
}
