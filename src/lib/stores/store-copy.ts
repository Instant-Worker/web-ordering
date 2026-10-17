/**
 * After "Salin dari toko lain" the store page renders the copied sections again from the database:
 * `?disalin=hours.1791308889314,channels.1791308889314` gives each copied group the revision of the
 * copy that last wrote it. A later copy changes only the groups it copied, so a section copied earlier
 * keeps its revision and whatever staff have typed in it since.
 */

const ENTRY = /^([a-z]+)\.(\d{1,20})$/;

/** Reads `disalin` as group → revision; anything malformed is ignored. */
export function parseCopyRevisions(value: string | string[] | null | undefined): Map<string, string> {
  const revisions = new Map<string, string>();
  if (typeof value !== "string") return revisions;
  for (const entry of value.split(",")) {
    const match = ENTRY.exec(entry);
    if (match) revisions.set(match[1], match[2]);
  }
  return revisions;
}

/** The `disalin` value after a copy: the copied groups at `revision`, the others as they were. */
export function nextCopyRevisions(current: string | null | undefined, groups: readonly string[], revision: string): string {
  const revisions = parseCopyRevisions(current);
  for (const group of groups) revisions.set(group, revision);
  return [...revisions].map(([group, rev]) => `${group}.${rev}`).join(",");
}

/** The groups a confirm copies: changed ones without a problem, which the server never writes. */
export function copyableGroups<G extends { changed: boolean; problem: string | null }>(groups: readonly G[]): G[] {
  return groups.filter((g) => g.changed && !g.problem);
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
