// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Tambah ke keranjang" (ORD-13, owner 13 Nov 2026): the order of the motion, what it never blocks, and the reduced-motion path.
const reduced = { value: false };
vi.mock("@/lib/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/motion")>()),
  prefersReducedMotion: () => reduced.value,
}));

const { flyToCart, useCartLanding } = await import("@/components/ordering/motion");
const { cartFly } = await import("@/lib/motion");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Fake = { keyframes: Keyframe[]; options: KeywordAnimationOptions; onfinish: (() => void) | null; oncancel: (() => void) | null };
type KeywordAnimationOptions = KeyframeAnimationOptions;
let animations: Fake[] = [];
let root: Root | null = null;
let host: HTMLElement;
let button: HTMLElement;

const rect = (left: number, top: number, size: number) => ({ left, top, width: size, height: size, right: left + size, bottom: top + size, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

/** Plays every pending animation to its end, including the ones that start when another ends. */
function finishAll() {
  for (let guard = 0; guard < 50 && animations.length; guard += 1) {
    const next = animations.shift()!;
    next.onfinish?.();
  }
}

function setUp({ withIcon }: { withIcon: boolean }) {
  document.body.innerHTML = "";
  button = document.createElement("button");
  button.getBoundingClientRect = () => rect(300, 200, 48);
  document.body.appendChild(button);
  if (withIcon) {
    const icon = document.createElement("span");
    icon.setAttribute("data-cart-icon", "");
    icon.getBoundingClientRect = () => rect(40, 700, 18);
    document.body.appendChild(icon);
  }
}

const copies = () => [...document.querySelectorAll<HTMLElement>(".fly-to-cart")];

beforeEach(() => {
  reduced.value = false;
  animations = [];
  Element.prototype.animate = function (keyframes, options) {
    const fake: Fake = { keyframes: keyframes as Keyframe[], options: options as KeyframeAnimationOptions, onfinish: null, oncancel: null };
    animations.push(fake);
    return fake as unknown as Animation;
  };
});

afterEach(async () => {
  finishAll();
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  document.body.innerHTML = "";
});

describe("flyToCart", () => {
  it("flies the photo copy and two trail copies, aria-hidden, with the lift before the flight", () => {
    setUp({ withIcon: true });
    flyToCart(button, "/photo.jpg");
    expect(copies()).toHaveLength(3);
    expect(copies().every((copy) => copy.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(copies().map((copy) => copy.style.opacity)).toEqual(["0.25", "0.5", "1"]);
    // The lift: the photo rises to 1.18, with the trail copies lagging behind it.
    expect(animations.map((a) => a.options.duration)).toEqual([cartFly.lift, cartFly.lift, cartFly.lift]);
    expect(animations.map((a) => a.options.delay)).toEqual([2 * cartFly.trailLag, cartFly.trailLag, 0]);
    finishAll();
    expect(copies()).toHaveLength(0);
  });

  it("plays the flight for as long as the token says, and bows the path", () => {
    setUp({ withIcon: true });
    flyToCart(button, null);
    animations[2].onfinish!();
    const flight = animations.find((a) => a.options.duration === cartFly.fly)!;
    expect(flight).toBeDefined();
    const xs = flight.keyframes.map((frame) => Number(/translate\(([-\d.]+)px/.exec(String(frame.transform))![1]));
    const straightMid = (40 + 9 - (300 + 24)) / 2;
    expect(Math.abs(xs[cartFly.pathSteps / 2] - straightMid)).toBeGreaterThan(cartFly.bulge * 0.9);
  });

  it("never blocks a tap, and flies at most three photos at once", () => {
    setUp({ withIcon: true });
    for (let tap = 0; tap < 4; tap += 1) flyToCart(button, "/photo.jpg");
    expect(copies()).toHaveLength(9);
    finishAll();
    expect(copies()).toHaveLength(0);
    // Back on the ground: the next tap flies again.
    flyToCart(button, "/photo.jpg");
    expect(copies()).toHaveLength(3);
    finishAll();
  });

  it("fades the photo where it is when the cart is not on screen", () => {
    setUp({ withIcon: false });
    flyToCart(button, "/photo.jpg");
    animations.splice(0, 3).forEach((a) => a.onfinish!());
    expect(animations.some((a) => a.options.duration === cartFly.fly)).toBe(false);
    finishAll();
    expect(copies()).toHaveLength(0);
  });

  it("does not fly with reduced motion; the icon only fades back in", async () => {
    reduced.value = true;
    setUp({ withIcon: true });
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => (callback(0), 1));
    flyToCart(button, "/photo.jpg");
    frame.mockRestore();
    expect(copies()).toHaveLength(0);
    expect(animations).toHaveLength(1);
    expect(animations[0].options.duration).toBe(160);
  });
});

describe("useCartLanding", () => {
  function Probe({ quantity, total }: { quantity: number; total: number }) {
    const landing = useCartLanding(quantity, total, "Ditambahkan ke keranjang");
    return createElement("p", { id: "out" }, `${landing.quantity}|${landing.total}|${landing.announcement}`);
  }
  const text = () => document.getElementById("out")!.textContent;

  async function show(quantity: number, total: number) {
    await act(async () => root!.render(createElement(Probe, { quantity, total })));
  }

  it("keeps the old numbers until the photo lands, then says what was added", async () => {
    setUp({ withIcon: true });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await show(1, 38000);
    await act(async () => flyToCart(button, "/photo.jpg"));
    await show(2, 76000);
    expect(text()).toBe("1|38000|");
    await act(async () => finishAll());
    expect(text()).toBe("2|76000|Ditambahkan ke keranjang");
  });

  it("shows the first dish at once instead of an empty bar while the photo flies (#1389)", async () => {
    setUp({ withIcon: true });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await show(0, 0);
    await act(async () => flyToCart(button, "/photo.jpg"));
    await show(1, 38000);
    expect(text()).toBe("1|38000|");
    await act(async () => finishAll());
    expect(text()).toBe("1|38000|Ditambahkan ke keranjang");
  });

  it("changes at once with reduced motion", async () => {
    reduced.value = true;
    setUp({ withIcon: true });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await show(0, 0);
    await act(async () => flyToCart(button, null));
    await show(1, 38000);
    expect(text()).toBe("1|38000|Ditambahkan ke keranjang");
  });
});
