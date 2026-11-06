/** A guest as Penilaian tamu names them: first name and the initial of the last, "Rina Putri" -> "Rina P." (#878). */
export function guestLabel(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "Tamu";
  const first = words[0]!;
  const last = words.length > 1 ? words[words.length - 1]! : null;
  return last ? `${first} ${[...last][0]!.toUpperCase()}.` : first;
}
