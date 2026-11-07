import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const css = readFileSync(join(root, "src/app/globals.css"), "utf8") + readFileSync(join(root, "src/app/motion.css"), "utf8");
const chat = readFileSync(join(root, "src/components/ordering/KakServiChat.tsx"), "utf8");

/** Keyframe names used by a rule whose selector mentions kak-servi. */
function kakServiKeyframes() {
  const names = new Set<string>();
  for (const [, selector, body] of css.matchAll(/([^{}]*kak-servi[^{}]*)\{([^{}]*)\}/g)) {
    void selector;
    const animation = body.match(/(?:^|[;\s])animation\s*:\s*([\w-]+)/);
    if (animation) names.add(animation[1]);
  }
  return [...names];
}

function propertiesIn(keyframes: string) {
  const block = css.match(new RegExp(`@keyframes ${keyframes}\\s*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`));
  if (!block) return null;
  return new Set([...block[1].matchAll(/([\w-]+)\s*:/g)].map((match) => match[1]));
}

describe("Kak Servi motion", () => {
  it("animates only transform and opacity", () => {
    const allowed = new Set(["opacity", "transform", "translate", "scale"]);
    const names = kakServiKeyframes();
    expect(names.length).toBeGreaterThan(5);
    for (const name of names) {
      const properties = propertiesIn(name);
      expect(properties, name).not.toBeNull();
      for (const property of properties!) expect(allowed.has(property), `${name}: ${property}`).toBe(true);
    }
  });

  it("does not let an entrance animation hold a control's transform (hover and press stay live)", () => {
    for (const selector of [".kak-servi-fab", ".kak-servi__chips button"]) {
      const rule = css.split("}").find((block) => block.trim().startsWith(`${selector} {`) && block.includes("animation:"));
      expect(rule, selector).toBeDefined();
      expect(rule, selector).not.toMatch(/animation:[^;]*\b(?:both|forwards)\b/);
    }
  });

  it("shows loading, error and success states in the chat", () => {
    expect(chat).toContain("kak-servi__dots");
    expect(chat).toContain("ServingSpinner");
    expect(chat).toContain('tone: result.ok ? "ok" : "error"');
  });

  it("does not hold the checkout button back for an animation", () => {
    const checkout = chat.slice(chat.indexOf('className="primary-button"'), chat.indexOf("text.checkout"));
    expect(checkout).toContain("router.push");
    expect(checkout).not.toMatch(/setTimeout|animate\(/);
  });
});
