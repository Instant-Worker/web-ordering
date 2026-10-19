/**
 * Whether "Salin" copies to this store: some chosen group changes there, and no group has a problem.
 * The server refuses the whole store when any planned group has one (applyPlanned), so the button and
 * the check step count it out too (review of #214).
 */
export function copiesToTarget<G extends { changed: boolean; problem: string | null }>(groups: readonly G[]): boolean {
  return groups.some((g) => g.changed) && groups.every((g) => !g.problem);
}

/**
 * How a store shows on the done step: the copy's own status, or after "Batalkan penyalinan" either
 * "unchanged" (undone) or "failed" when the undo was refused, never a green check for a refusal.
 */
export function doneStatus(status: "copied" | "unchanged" | "failed", undo: { ok: boolean } | undefined): "copied" | "unchanged" | "failed" {
  return undo ? (undo.ok ? "unchanged" : "failed") : status;
}

export interface ChangeLine {
  label: string;
  from: string;
  to: string;
}

/**
 * "Periksa" on "Salin ke cabang" shows only what changes (cl-2): each differing row as its name, the
 * value now and the value after, without the "N lainnya tetap sama" line the store page diff ends with.
 */
export function changeLines(before: readonly string[], after: readonly string[]): ChangeLine[] {
  const lines: ChangeLine[] = [];
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    const was = before[i];
    const will = after[i];
    if (was === will) continue;
    let cut = -1;
    for (let at = was.indexOf(": "); at !== -1; at = was.indexOf(": ", at + 1)) {
      if (will.startsWith(was.slice(0, at + 2))) cut = at;
      else break;
    }
    lines.push(cut === -1 ? { label: "", from: was, to: will } : { label: was.slice(0, cut), from: was.slice(cut + 2), to: will.slice(cut + 2) });
  }
  return lines;
}

/** Splits a list into runs of `size`, for a push to more targets than one call takes. */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
