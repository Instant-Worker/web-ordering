/**
 * What Isi pesan does with words a reload left in the browser (#583, #599 S3, QA on #600). Pure, so
 * the editor and its tests read one rule:
 * - `drop`: the saved text already has these words (subject too, for email), whatever version the
 *   draft names, or none: there is nothing to keep or to ask about;
 * - `send`: the draft was typed on the version still saved, so it is sent;
 * - `ask`: the text was saved since, from another device or tab, or the draft is from before drafts
 *   named their version; the owner picks which words stay.
 */
export type DraftReplay = "drop" | "send" | "ask";

export function draftReplay(
  draft: { channel: "whatsapp" | "email"; subject: string | null; body: string; base?: string | null },
  saved: { subject: string | null; body: string; updatedAt?: string | null } | undefined,
): DraftReplay {
  const sameSubject = draft.channel !== "email" || (draft.subject ?? "") === (saved?.subject ?? "");
  if (saved && draft.body === saved.body && sameSubject) return "drop";
  return typeof draft.base !== "undefined" && (draft.base ?? null) === (saved?.updatedAt ?? null) ? "send" : "ask";
}
