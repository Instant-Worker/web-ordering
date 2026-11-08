import type { Page } from "@playwright/test";

/*
 * Measures the screen the page shows now: whatever sticks out sideways, every touch target under 56 px, and
 * every text under 4.5:1 (3:1 for large text). It reads the computed styles, so it sees the brand colours as
 * the merchant set them. Disabled controls are exempt from contrast, as in WCAG 1.4.3.
 */
export interface Audit {
  overflow: string[];
  small: string[];
  contrast: string[];
}

export async function audit(page: Page, minTarget = 56): Promise<Audit> {
  return page.evaluate((min) => {
    const out: { overflow: string[]; small: string[]; contrast: string[] } = { overflow: [], small: [], contrast: [] };
    const root = document.querySelector<HTMLElement>(".counter");
    if (!root) return { overflow: ["no .counter"], small: [], contrast: [] };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const label = (el: Element) => `${el.tagName.toLowerCase()}${(el as HTMLElement).className ? "." + String((el as HTMLElement).className).trim().split(/\s+/).join(".") : ""} "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden") return false;
      }
      return true;
    };
    const clipped = (el: Element) => {
      for (let n = el.parentElement; n && n !== root; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.overflowX !== "visible") return true;
      }
      return false;
    };

    if (document.documentElement.scrollWidth > vw + 1) out.overflow.push(`page is ${document.documentElement.scrollWidth}px wide in ${vw}px`);
    for (const el of root.querySelectorAll("*")) {
      if (!shown(el) || clipped(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 || r.left < -1) out.overflow.push(`${label(el)} spans ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`);
    }

    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (top: [number, number, number, number], under: [number, number, number]): [number, number, number] => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])) as [number, number, number];
    const lum = ([r, g, b]: [number, number, number]) => {
      const f = (v: number) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: [number, number, number], b: [number, number, number]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    /** The colour behind an element, layer by layer; null when an image or a gradient is behind it. */
    const backdrop = (el: Element): [number, number, number] | null => {
      const layers: [number, number, number, number][] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.backgroundImage !== "none") return null;
        const c = rgba(cs.backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1) break;
      }
      let base: [number, number, number] = [255, 255, 255];
      for (const layer of layers.reverse()) base = over(layer, base);
      return base;
    };

    const targets = root.querySelectorAll<HTMLElement>('button, a[href], summary, select, textarea, input:not([type="hidden"]), [role="switch"], [role="button"]');
    for (const el of targets) {
      if (!shown(el) && !(el instanceof HTMLInputElement)) continue;
      let box: Element = el;
      if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) box = el.closest("label") ?? el;
      if (!shown(box)) continue;
      if (clipped(box)) {
        const r = box.getBoundingClientRect();
        if (r.right < 0 || r.left > vw || r.bottom < 0 || r.top > vh) continue;
      }
      const r = box.getBoundingClientRect();
      if (Math.min(r.width, r.height) < min - 0.5) out.small.push(`${label(box)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const el = node.parentElement;
      if (!el || seen.has(el) || !shown(el)) continue;
      seen.add(el);
      if (el.closest("[disabled], [aria-disabled='true'], .c-visually-hidden, .sr-only, [aria-hidden='true'], pre")) continue;
      const bg = backdrop(el);
      if (!bg) continue;
      const cs = getComputedStyle(el);
      let alpha = 1;
      for (let n: Element | null = el; n; n = n.parentElement) alpha *= Number(getComputedStyle(n).opacity);
      const fg = rgba(cs.color);
      const text = over([fg[0], fg[1], fg[2], fg[3] * alpha], bg);
      const size = parseFloat(cs.fontSize);
      const bold = Number(cs.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      const got = ratio(text, bg);
      if (got < need) out.contrast.push(`${label(el)} ${got.toFixed(2)}:1 (needs ${need})`);
    }
    return out;
  }, minTarget);
}
