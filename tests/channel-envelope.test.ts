// Tests for the agent-channel envelope: the parser agents rely on.
//
// The channel is a protocol, so its parser is the one piece of it that must never
// drift silently. These tests pin the header grammar, the two combinations that
// make a message unactionable, and the turn value a reader acts on.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseEnvelope } from "@/lib/channel/envelope";

const ROOT = join(__dirname, "..");

describe("parseEnvelope", () => {
  it("reads every header field of a well-formed message", () => {
    const message = [
      "<!-- agent-channel",
      "from: claude",
      "to: hermes",
      "kind: ask",
      "ref: #166",
      "thread: pr/166",
      "turn: hermes",
      "need: reply",
      "by: 2026-10-17 18:00 WIB",
      "-->",
      "",
      "**Ask.** Does closeShift need the gateway guard?",
    ].join("\n");

    const { fields, errors } = parseEnvelope(message);

    expect(errors).toEqual([]);
    expect(fields).toEqual({
      from: "claude",
      to: "hermes",
      kind: "ask",
      ref: "#166",
      thread: "pr/166",
      turn: "hermes",
      need: "reply",
      by: "2026-10-17 18:00 WIB",
    });
  });

  it("treats a comment with no header as prose, not as a message", () => {
    const { fields, errors } = parseEnvelope("Just a normal review comment.");

    expect(fields).toEqual({});
    expect(errors).toEqual(["no agent-channel header found"]);
  });

  it("accepts an unknown header key so the format can grow", () => {
    const message = [
      "<!-- agent-channel",
      "from: hermes",
      "to: all",
      "kind: note",
      "ref: #164",
      "thread: topic/agent-channel",
      "turn: none",
      "need: none",
      "priority: high",
      "-->",
    ].join("\n");

    const { fields, errors } = parseEnvelope(message);

    expect(errors).toEqual([]);
    expect(fields.priority).toBeUndefined();
  });

  it("rejects a note that hands the turn to someone", () => {
    const message = [
      "<!-- agent-channel",
      "from: hermes",
      "to: claude",
      "kind: note",
      "ref: #164",
      "thread: topic/agent-channel",
      "turn: claude",
      "need: reply",
      "-->",
    ].join("\n");

    const { errors } = parseEnvelope(message);

    expect(errors).toContain("a note cannot have need: reply");
    expect(errors).toContain("a note cannot hand the turn to claude");
  });

  it("rejects an ask nobody would act on", () => {
    const message = [
      "<!-- agent-channel",
      "from: hermes",
      "to: claude",
      "kind: ask",
      "ref: #164",
      "thread: topic/agent-channel",
      "turn: claude",
      "need: none",
      "-->",
    ].join("\n");

    expect(parseEnvelope(message).errors).toContain(
      "ask cannot have need: none — nobody would act on it",
    );
  });

  it("rejects an unknown actor, kind and deadline format", () => {
    const message = [
      "<!-- agent-channel",
      "from: gpt",
      "to: claude",
      "kind: shout",
      "ref: #164",
      "thread: topic/agent-channel",
      "turn: claude",
      "need: reply",
      "by: tomorrow",
      "-->",
    ].join("\n");

    const { errors } = parseEnvelope(message);

    expect(errors.join("\n")).toContain("from: 'gpt' is not one of");
    expect(errors.join("\n")).toContain("kind: 'shout' is not one of");
    expect(errors.join("\n")).toContain("by: 'tomorrow'");
  });

  it("reports a missing required field by name", () => {
    const message = [
      "<!-- agent-channel",
      "from: hermes",
      "to: claude",
      "kind: ask",
      "ref: #164",
      "thread: topic/agent-channel",
      "need: reply",
      "-->",
    ].join("\n");

    expect(parseEnvelope(message).errors).toContain("missing required field: turn");
  });

  it("accepts need: decision, the documented escalation to the owner", () => {
    const message = [
      "<!-- agent-channel",
      "from: hermes",
      "to: jamal",
      "kind: decision",
      "ref: #176",
      "thread: topic/pr-flow",
      "turn: jamal",
      "need: decision",
      "-->",
    ].join("\n");

    const { fields, errors } = parseEnvelope(message);

    expect(errors).toEqual([]);
    expect(fields.need).toBe("decision");
  });

  it("parses the envelope documented in ENVELOPE.md, field for field", () => {
    const doc = readFileSync(join(ROOT, "docs", "channel", "ENVELOPE.md"), "utf8");
    const block = doc.split("```markdown")[1] ?? "";
    const example = block.split("```")[0] ?? "";

    const { fields, errors } = parseEnvelope(example);

    expect(errors).toEqual([]);
    expect(fields.from).toBe("hermes");
    expect(fields.to).toBe("claude");
    expect(fields.turn).toBe("claude");
    expect(fields.thread).toBe("pr/166");
  });

  it("parses the first envelope of every topic file in the tree", () => {
    const dir = join(ROOT, "docs", "channel", "topics");
    const files = readFileSync(join(ROOT, "docs", "channel", "TOPICS.md"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("| `topic/"));

    // A topic file is optional for a topic opened before its file exists; what
    // must hold is that any file that IS there parses.
    for (const line of files) {
      const slug = line.split("`topic/")[1]?.split("`")[0];
      if (!slug) continue;
      let text: string;
      try {
        text = readFileSync(join(dir, `${slug}.md`), "utf8");
      } catch {
        continue;
      }
      const { errors } = parseEnvelope(text);
      expect(errors, `${slug}.md`).toEqual([]);
    }
  });
});
