import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Guards for the written standard (ADR-037): the team skills must keep pointing at
// docs/principles/, and the files the standard names must exist, so an edit cannot quietly
// drop a link or leave one pointing nowhere.

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const exists = (file: string) => fs.existsSync(path.join(root, file));

const TEAM_SKILLS = ["team-plan", "team-work", "team-ship", "team-babysit"];

describe("team skills", () => {
  it.each(TEAM_SKILLS)("%s exists, is named after its folder and links docs/principles/", (skill) => {
    const file = `.claude/skills/${skill}/SKILL.md`;
    expect(exists(file)).toBe(true);
    const text = read(file);
    expect(text).toMatch(new RegExp(`^---\\nname: ${skill}\\ndescription: .+\\n---\\n`));
    expect(text).toContain("docs/principles/");
  });

  it.each(TEAM_SKILLS)("%s stays short (details belong in docs/principles/)", (skill) => {
    const lines = read(`.claude/skills/${skill}/SKILL.md`).split("\n").length;
    expect(lines).toBeLessThanOrEqual(150);
  });

  it("covers every team-* skill folder in the repo", () => {
    const folders = fs
      .readdirSync(path.join(root, ".claude/skills"))
      .filter((name) => name.startsWith("team-"))
      .sort();
    expect(folders).toEqual([...TEAM_SKILLS].sort());
  });
});

describe("docs/principles", () => {
  it("links only files that exist", () => {
    const index = read("docs/principles/README.md");
    const linked = [...index.matchAll(/\]\(([\w-]+\.md)\)/g)].map((match) => match[1]);
    expect(linked.length).toBeGreaterThan(0);
    for (const file of linked) expect(exists(`docs/principles/${file}`), file).toBe(true);
  });

  it("lists every file in the folder", () => {
    const index = read("docs/principles/README.md");
    const files = fs.readdirSync(path.join(root, "docs/principles")).filter((name) => name !== "README.md");
    for (const file of files) expect(index, file).toContain(`(${file})`);
  });
});

describe("CODEOWNERS", () => {
  it("names only paths that exist", () => {
    const paths = read(".github/CODEOWNERS")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => line.split(/\s+/)[0]);
    expect(paths.length).toBeGreaterThan(0);
    for (const entry of paths) expect(exists(entry.replace(/^\//, "")), entry).toBe(true);
  });
});

describe("pull request template", () => {
  it("has every section the standard requires", () => {
    const template = read(".github/pull_request_template.md");
    for (const section of [
      "## Issue",
      "## What changed",
      "## Verification",
      "## Rollout",
      "## Manual steps after merge",
      "## Rules checked",
      "## Lesson",
    ]) {
      expect(template, section).toContain(section);
    }
  });
});
