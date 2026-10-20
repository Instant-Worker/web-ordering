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
  /**
   * Sends the same values again; the notice goes away and comes back only if that fails too. Null
   * when the browser refused the values, so there is nothing to send: only "Buka editor" helps.
   */
  retry: (() => Promise<void>) | null;
}

/** At most this many notices; the oldest go first. */
export const MAX_LEAVE_FAILURES = 3;
/** A notice nobody dismisses goes away after this long. */
export const LEAVE_FAILURE_MS = 10 * 60 * 1000;

const OFFLINE = "koneksi terputus.";

let failures: LeaveFailure[] = [];
let nextId = 1;
// The newest send of each form. An answer to an older send arrives too late to say anything: a newer
// send of that form already decides the notice, whatever order the answers come back in.
// "Newer" means started, not answered: an older failure is dropped as soon as a newer save of that
// form starts, even before that save answers. That newer save is on the form the person has open
// again, whose own status line says how it went, so nothing goes unsaid. It is not a promise that
// the newer save succeeded.
// A form's entry goes once its newest send saved (settleLeaveFailures): an answer still on its way
// from an older send then finds no entry, which is the same "too late" verdict.
const latest = new Map<string, number>();
let nextSend = 1;

/**
 * How many forms have a send whose answer still decides their notice. Only for tests
 * (tests/autosave-leave.test.ts): no component reads it.
 */
export function pendingSends(): number {
  return latest.size;
}

/** Marks a send of the form `key` as its newest; the returned check says whether it still is. */
export function beginSend(key: string): () => boolean {
  const seq = nextSend++;
  latest.set(key, seq);
  return () => latest.get(key) === seq;
}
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

/** Drops a notice, failed or saved; the two share one id sequence. */
export function dismissLeaveFailure(id: number): void {
  if (!failures.some((failure) => failure.id === id) && !saved.some((notice) => notice.id === id)) return;
  failures = failures.filter((failure) => failure.id !== id);
  saved = saved.filter((notice) => notice.id !== id);
  emit();
}

/**
 * A leave-save that went through (#422): the page staff went to says so briefly, so leaving the
 * editor straight after an edit is not met with silence when the edit was fine.
 */
export interface LeaveSaved {
  id: number;
  key: string;
  what: string;
  merchant: string | null;
}

/** A saved notice goes away by itself after this long; a failure stays longer (LEAVE_FAILURE_MS). */
export const LEAVE_SAVED_MS = 10 * 1000;

let saved: LeaveSaved[] = [];

export function leaveSaved(): LeaveSaved[] {
  return saved;
}

export function savedNoticeText(notice: Pick<LeaveSaved, "what">): string {
  return `Perubahan di ${notice.what} tersimpan.`;
}

/** The saved notices to show on `path`, by the same merchant rule as failures. */
export function savedFor(all: LeaveSaved[], path: string): LeaveSaved[] {
  const merchant = merchantOfPath(path);
  return merchant === null ? all : all.filter((notice) => notice.merchant === merchant);
}

/**
 * Says on the next page that a form's edit saved after the form went away: one sent as it went
 * (sendOnLeave), or one already running then, e.g. started by the blur of tapping a link (#522).
 */
export function recordLeaveSaved(key: string, what: string, href: string): void {
  const id = nextId++;
  saved = [...saved.filter((notice) => notice.key !== key), { id, key, what, merchant: merchantOfPath(href) }].slice(-MAX_LEAVE_FAILURES);
  emit();
  setTimeout(() => dismissLeaveFailure(id), LEAVE_SAVED_MS);
}

/** Which form a notice belongs to, across mounts: the page it was typed on and the form's name. */
export function leaveKey(href: string, what: string): string {
  return `${href}\u0000${what}`;
}

/**
 * Drops the notices of a form whose newer values just saved, so "Simpan lagi" can never send older
 * values over them. Called only for the form's newest send, so its entry in `latest` goes too.
 */
export function settleLeaveFailures(key: string): void {
  latest.delete(key);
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

/** Whether `path` is the page the failed edit was typed on, where the form itself is open again. */
export function onFormPage(failure: Pick<LeaveFailure, "href">, path: string): boolean {
  return failure.href.split("?")[0] === path;
}

/**
 * The notice's sentence. On the form's own page its status line speaks for what is on screen, so the
 * notice says it is about an edit from before the page was opened.
 */
export function leaveNoticeText(failure: Pick<LeaveFailure, "href" | "what" | "message">, path: string): string {
  return onFormPage(failure, path)
    ? `Perubahan dari sebelum halaman ini dibuka, di ${failure.what}, belum tersimpan: ${failure.message}`
    : `Perubahan terakhir di ${failure.what} belum tersimpan: ${failure.message}`;
}

type Send = () => Promise<{ error?: string }>;

/**
 * Keeps a save that failed after its form went away, with a retry that sends the same values. It
 * replaces any earlier notice of the same form: a notice always describes that form's newest send.
 */
export function recordLeaveFailure(send: Send | null, what: string, href: string, message: string): void {
  const id = nextId++;
  const key = leaveKey(href, what);
  const retry = send
    ? async () => {
        dismissLeaveFailure(id);
        await sendOnLeave(send, what, href);
      }
    : null;
  const others = failures.filter((failure) => failure.key !== key);
  // A newer failure of the form outdates its "tersimpan".
  saved = saved.filter((notice) => notice.key !== key);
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
 * once it saves, any older notice of that form goes. An answer that comes back after a newer send of the
 * same form has started changes nothing. Resolves once the answer is in; it never throws.
 */
export async function sendOnLeave(send: Send, what: string, href: string): Promise<void> {
  const key = leaveKey(href, what);
  const newest = beginSend(key);
  let message: string | null = null;
  try {
    const result = await send();
    if (result.error) message = result.error;
  } catch (error) {
    message = leaveMessageFor(error);
  }
  if (!newest()) return;
  if (message !== null) recordLeaveFailure(send, what, href, message);
  else {
    settleLeaveFailures(key);
    recordLeaveSaved(key, what, href);
  }
}
