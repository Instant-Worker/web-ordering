import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guard for #587 points 1 and 3: "Kirim promo" under "Mau kirim apa?" and the side panel's "Tutup" were
 * white text on a white button, because `.admin .admin-button-link { color: #fff }` beat the quiet
 * button's ink. This resolves the cascade of the Studio sheets for every `admin-button` class list in
 * the Studio source and checks text against background, so a new combination cannot go white on white.
 *
 * The resolver is small on purpose: top-level rules only (no @media), descendant selectors, classes,
 * a tag and `:not(.class)`. Rules for states (:hover, :disabled, :focus) are skipped; the resting
 * state is what the owner sees first.
 */

const ROOT = process.cwd();
const SHEETS = ["src/app/admin/admin.css", "src/app/admin/studio.css", "src/app/admin/(app)/m/[merchant]/crm/crm.css"];

interface Rule {
  selector: string;
  decls: Map<string, string>;
  order: number;
}

function topLevelRules(css: string, start: number): Rule[] {
  const rules: Rule[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let i = 0;
  let order = start;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open < 0) break;
    const prelude = text.slice(i, open).trim();
    // Find the matching close brace.
    let depth = 1;
    let j = open + 1;
    while (j < text.length && depth > 0) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}") depth--;
      j++;
    }
    const body = text.slice(open + 1, j - 1);
    if (!prelude.startsWith("@")) {
      const decls = new Map<string, string>();
      for (const part of body.split(";")) {
        const colon = part.indexOf(":");
        if (colon < 0) continue;
        decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
      }
      for (const selector of prelude.split(",")) rules.push({ selector: selector.trim(), decls, order: order++ });
    }
    i = j;
  }
  return rules;
}

interface Node {
  tag: string;
  classes: Set<string>;
}

/** Null when the compound uses something this resolver does not model. */
function compoundMatches(compound: string, node: Node): boolean | null {
  let rest = compound;
  const nots: string[] = [];
  rest = rest.replace(/:not\(\.([\w-]+)\)/g, (_, c: string) => {
    nots.push(c);
    return "";
  });
  if (/[:[>+~*#]/.test(rest)) return null;
  const match = rest.match(/^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)$/i);
  if (!match) return null;
  const [, tag, classPart] = match;
  if (tag && tag !== node.tag) return false;
  const classes = classPart ? classPart.split(".").filter(Boolean) : [];
  if (!tag && !classes.length && !nots.length) return null;
  return classes.every((c) => node.classes.has(c)) && nots.every((c) => !node.classes.has(c));
}

function specificity(selector: string): number {
  const classes = (selector.match(/\.[\w-]+/g) ?? []).length + (selector.match(/:not\(/g) ?? []).length * 0;
  const tags = selector.split(/\s+/).filter((c) => /^[a-z]/i.test(c)).length;
  return classes * 100 + tags;
}

function matches(selector: string, node: Node, ancestors: Node[]): boolean {
  const compounds = selector.split(/\s+/).filter(Boolean);
  const last = compoundMatches(compounds[compounds.length - 1], node);
  if (!last) return false;
  let a = ancestors.length - 1;
  for (let k = compounds.length - 2; k >= 0; k--) {
    let found = false;
    while (a >= 0) {
      const m = compoundMatches(compounds[k], ancestors[a--]);
      if (m === null) return false;
      if (m) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

const rules: Rule[] = [];
const tokens = new Map<string, string>();
for (const sheet of SHEETS) {
  const css = readFileSync(path.join(ROOT, sheet), "utf8");
  rules.push(...topLevelRules(css, rules.length));
  for (const m of css.matchAll(/(--[\w-]+):\s*([^;]+);/g)) if (!tokens.has(m[1])) tokens.set(m[1], m[2].trim());
}

function resolveVar(value: string, depth = 0): string {
  const m = value.match(/^var\((--[\w-]+)(?:,\s*([^)]+))?\)$/);
  if (!m || depth > 5) return value;
  const token = tokens.get(m[1]) ?? m[2] ?? value;
  return resolveVar(token.trim(), depth + 1);
}

/** The resting text and background colours of an element with these classes inside `.admin`. */
function resolveButton(tag: string, className: string): { color: string; background: string } {
  const node: Node = { tag, classes: new Set(className.split(/\s+/).filter(Boolean)) };
  const ancestors: Node[] = [{ tag: "div", classes: new Set(["admin"]) }];
  const won = new Map<string, { spec: number; order: number; value: string }>();
  for (const rule of rules) {
    if (!matches(rule.selector, node, ancestors)) continue;
    const spec = specificity(rule.selector);
    for (const [prop, raw] of rule.decls) {
      const key = prop === "background-color" ? "background" : prop;
      if (key !== "color" && key !== "background") continue;
      const value = raw.replace(/\s*!important$/, "");
      const prev = won.get(key);
      if (!prev || spec > prev.spec || (spec === prev.spec && rule.order > prev.order)) won.set(key, { spec, order: rule.order, value });
    }
  }
  const pick = (key: string, fallback: string) => {
    const v = won.get(key)?.value;
    if (!v || v === "inherit" || v === "transparent" || v === "none" || v === "currentColor") return fallback;
    const resolved = resolveVar(v.split(/\s+/)[0]);
    return /^#[0-9a-f]{3,6}$/i.test(resolved) ? resolved : fallback;
  };
  // A button with no background of its own sits on a white card; text without colour is the page ink.
  return { color: pick("color", resolveVar("var(--studio-ink)")), background: pick("background", resolveVar("var(--studio-surface)")) };
}

function hex6(hex: string): string {
  return hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
}

function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const h = hex6(hex);
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** Every static `className="admin-button …"` in Studio, with the tag it is on (Link renders an `a`). */
function buttonClassLists(): { file: string; tag: string; className: string }[] {
  const found: { file: string; tag: string; className: string }[] = [];
  for (const file of walk(path.join(ROOT, "src/app/admin"))) {
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(/<(Link|a|button)\b[^>]*?className="([^"]*\badmin-button\b[^"]*)"/g)) {
      found.push({ file: path.relative(ROOT, file), tag: m[1] === "button" ? "button" : "a", className: m[2] });
    }
  }
  return found;
}

describe("Studio button contrast (#587 points 1 and 3)", () => {
  it("reads the quiet link button as dark text on a light button", () => {
    const quiet = resolveButton("a", "admin-button admin-button-quiet admin-button-link");
    expect(quiet.color.toLowerCase()).not.toBe("#fff");
    expect(contrast(quiet.color, quiet.background)).toBeGreaterThanOrEqual(4.5);
  });

  it("fails on white on white, so the guard can fail", () => {
    expect(contrast("#fff", "#ffffff")).toBeLessThan(1.1);
  });

  it("gives every admin-button class list in Studio at least 4.5:1", () => {
    const lists = buttonClassLists();
    expect(lists.length).toBeGreaterThan(20);
    const failing = lists
      .map((l) => ({ ...l, ...resolveButton(l.tag, l.className) }))
      .filter((l) => contrast(l.color, l.background) < 4.5)
      .map((l) => `${l.file}: <${l.tag} class="${l.className}"> ${l.color} on ${l.background}`);
    expect(failing).toEqual([]);
  });
});

describe("customer beside the list on a laptop (#587 point 3)", () => {
  const crmCss = readFileSync(path.join(ROOT, "src/app/admin/(app)/m/[merchant]/crm/crm.css"), "utf8");
  const page = readFileSync(path.join(ROOT, "src/app/admin/(app)/m/[merchant]/crm/customers/page.tsx"), "utf8");

  it("keeps the table inside its column, so it does not run under the panel", () => {
    expect(crmCss).toMatch(/\.crm-list-panel > \.crm-card \{\s*min-width: 0;\s*overflow-x: auto;/);
  });

  it("steps the orders and spend columns aside while the panel is open", () => {
    expect(crmCss).toMatch(/\.crm-list-panel \.crm-hide-panel \{\s*display: none;/);
    expect(page.match(/crm-hide-panel/g)).toHaveLength(4);
    expect(page).not.toMatch(/crm-hide-panel[^"]*">\s*Terakhir datang/);
  });
});

describe("the quiet button's outline (#599)", () => {
  it("is 3:1 or more against the card, the page and its hover background (WCAG 1.4.11)", () => {
    const border = resolveVar("var(--studio-control-border)");
    for (const bg of ["var(--studio-surface)", "var(--studio-bg)", "var(--studio-sunken)"]) expect(contrast(border, resolveVar(bg)), bg).toBeGreaterThanOrEqual(3);
    expect(readFileSync(path.join(ROOT, "src/app/admin/studio.css"), "utf8")).toMatch(/\.admin-button-quiet \{[^}]*border: 1px solid var\(--studio-control-border\);/);
  });

  it("outlines Coba and Atur on the setup card the same way (QA R1 of #601)", () => {
    const css = readFileSync(path.join(ROOT, "src/app/admin/onboarding.css"), "utf8");
    const borders = [...css.matchAll(/(?:^|\n|,)\s*\.setup-go-quiet \{([^}]*)\}/g)].map((m) => m[1].match(/border: ([^;]+);/)?.[1]).filter(Boolean);
    expect(borders).toEqual(["1.5px solid var(--studio-control-border)"]);
    expect(contrast(resolveVar("var(--studio-control-border)"), resolveVar("var(--studio-surface)"))).toBeGreaterThanOrEqual(3);
    // The old outline was 1.74:1: the guard can fail.
    expect(contrast(resolveVar("var(--studio-border-strong)"), resolveVar("var(--studio-surface)"))).toBeLessThan(3);
  });
});

describe("Matikan's target clears the sticky header (#599)", () => {
  it("gives Pesan otomatis a scroll margin", () => {
    expect(readFileSync(path.join(ROOT, "src/app/admin/(app)/m/[merchant]/crm/crm.css"), "utf8")).toMatch(/#pesan-otomatis \{\s*scroll-margin-top: 150px;/);
  });
});
