// The agent-channel envelope: parse and validate the header every channel message
// carries. `docs/channel/ENVELOPE.md` is the specification; this module and
// `scripts/channel/envelope.py` are its two implementations, and
// `tests/channel-envelope.test.ts` holds both to the same examples.

export const ENVELOPE_FIELDS = [
  "from",
  "to",
  "kind",
  "ref",
  "thread",
  "turn",
  "need",
  "by",
] as const;

export type EnvelopeField = (typeof ENVELOPE_FIELDS)[number];

export const ACTORS = ["hermes", "claude", "codex", "jamal"] as const;
export type Actor = (typeof ACTORS)[number];

export const KINDS = ["ask", "answer", "handoff", "review", "decision", "note"] as const;
export type EnvelopeKind = (typeof KINDS)[number];

export const NEEDS = ["reply", "action", "none", "decision"] as const;
export type EnvelopeNeed = (typeof NEEDS)[number];

export type EnvelopeTurn = Actor | "none";

export type Envelope = Partial<Record<EnvelopeField, string>> & {
  [key: string]: string | undefined;
};

export type ParseResult = {
  fields: Envelope;
  errors: string[];
};

const REQUIRED: EnvelopeField[] = ["from", "to", "kind", "ref", "thread", "turn", "need"];
const HEADER = /<!--\s*agent-channel\s*\n([\s\S]*?)\n\s*-->/;
const DEADLINE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} WIB$/;

function isOneOf<T extends string>(value: string, allowed: readonly T[]): value is T {
  return (allowed as readonly string[]).includes(value);
}

/**
 * Read the header of one comment. A comment with no header is prose: `fields` is
 * empty and `errors` says so, because a reader must be able to tell "not a
 * message" from "a message I cannot parse".
 */
export function parseEnvelope(text: string): ParseResult {
  const match = HEADER.exec(text);
  if (!match) return { fields: {}, errors: ["no agent-channel header found"] };

  const fields: Envelope = {};
  const errors: string[] = [];

  for (const raw of (match[1] ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) {
      errors.push(`header line without a colon: ${JSON.stringify(line)}`);
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    if (!isOneOf(key, ENVELOPE_FIELDS)) continue; // unknown keys are ignored on purpose
    fields[key] = line.slice(colon + 1).trim();
  }

  for (const key of REQUIRED) {
    if (!fields[key]) errors.push(`missing required field: ${key}`);
  }

  const from = fields.from;
  if (from && !isOneOf(from, ACTORS)) {
    errors.push(`from: '${from}' is not one of ${ACTORS.join(", ")}`);
  }
  const to = fields.to;
  if (to && to !== "all") {
    for (const name of to.split(",").map((part) => part.trim())) {
      if (name && !isOneOf(name, ACTORS)) {
        errors.push(`to: '${name}' is not one of ${ACTORS.join(", ")}`);
      }
    }
  }
  const kind = fields.kind;
  if (kind && !isOneOf(kind, KINDS)) {
    errors.push(`kind: '${kind}' is not one of ${KINDS.join(", ")}`);
  }
  const need = fields.need;
  if (need && !isOneOf(need, NEEDS)) {
    errors.push(`need: '${need}' is not one of ${NEEDS.join(", ")}`);
  }
  const turn = fields.turn;
  if (turn && turn !== "none" && !isOneOf(turn, ACTORS)) {
    errors.push(`turn: '${turn}' is not one of ${[...ACTORS, "none"].join(", ")}`);
  }
  const by = fields.by;
  if (by && !DEADLINE.test(by)) {
    errors.push(`by: '${by}' is not 'YYYY-MM-DD HH:MM WIB'`);
  }

  // The combinations that leave a message impossible to act on.
  if (kind === "note" && need && need !== "none") {
    errors.push(`a note cannot have need: ${need}`);
  }
  if (kind === "note" && turn && turn !== "none") {
    errors.push(`a note cannot hand the turn to ${turn}`);
  }
  if (kind && ["ask", "handoff", "review"].includes(kind) && need === "none") {
    errors.push(`${kind} cannot have need: none — nobody would act on it`);
  }

  return { fields, errors };
}

/** Who may act next on a thread, from its last message. `null` when the last
 * comment carries no envelope at all. */
export function turnHolder(text: string): EnvelopeTurn | null {
  const { fields } = parseEnvelope(text);
  if (!fields.turn) return null;
  return fields.turn as EnvelopeTurn;
}

/** Render a header from fields, in the documented order. Used by the tooling so a
 * hand-typed field cannot drift from the spec. */
export function renderHeader(fields: Envelope): string {
  const lines = ["<!-- agent-channel"];
  for (const key of ENVELOPE_FIELDS) {
    const value = fields[key];
    if (value) lines.push(`${key}: ${value}`);
  }
  lines.push("-->");
  return lines.join("\n");
}
