// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuItem, ModifierGroup, OrderEntry } from "@/types/ordering";

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));
const push = vi.fn();
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push, back: () => undefined }) }));

const { MenuExperience } = await import("@/components/ordering/MenuExperience");
const { OrderProvider } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { sampleMatches } = await import("@/lib/ordering/kak-servi-sample");
const { getTenantBySlug } = await import("@/lib/tenancy/config");

/* ROB-03: Kak Servi's button and chat sheet add to the one cart and hand checkout to the existing page. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const level: ModifierGroup = {
  id: "level", name: "Level", helperText: "", minSelections: 1, maxSelections: 1,
  modifierOptions: [{ id: "l1", name: "Level 1", priceDeltaRupiah: 0 }],
};
const base = nostroFixtureMenu.menuItems.find((item) => item.available)!;
const plain: MenuItem = { ...base, id: "plain", name: "Es Teh Manis", priceRupiah: 8000, modifierGroups: [], hasDishPhoto: false, promo: undefined };
const picky: MenuItem = { ...base, id: "picky", name: "Mie Pedas", priceRupiah: 20000, modifierGroups: [level], hasDishPhoto: false, promo: undefined };
const gone: MenuItem = { ...plain, id: "gone", name: "Es Teh Habis", available: false };
const size: ModifierGroup = {
  id: "size", name: "Ukuran", helperText: "", minSelections: 1, maxSelections: 1,
  modifierOptions: [{ id: "reg", name: "Reguler", priceDeltaRupiah: 0, isDefault: true }, { id: "big", name: "Besar", priceDeltaRupiah: 5000 }],
};
const sized: MenuItem = { ...base, id: "sized", name: "Kopi Susu", priceRupiah: 18000, modifierGroups: [size], hasDishPhoto: false, promo: undefined };
// Four levels deep: past what the chat shows, so its card sends the guest to the menu.
const deepGroups = (): ModifierGroup[] => {
  let groups: ModifierGroup[] = [{ id: "g4", name: "Es", helperText: "", minSelections: 1, maxSelections: 1, modifierOptions: [{ id: "o4", name: "Less ice", priceDeltaRupiah: 0 }] }];
  for (const level of [3, 2, 1]) groups = [{ id: `g${level}`, name: `G${level}`, helperText: "", minSelections: 1, maxSelections: 1, modifierOptions: [{ id: `o${level}`, name: `O${level}`, priceDeltaRupiah: 0, modifierGroups: groups }] }];
  return groups;
};
const deep: MenuItem = { ...base, id: "deep", name: "Paket Komplit", priceRupiah: 40000, modifierGroups: deepGroups(), hasDishPhoto: false, promo: undefined };
const menu = { ...nostroFixtureMenu, menuItems: [plain, picky, gone, sized, deep], featuredMenuItemIds: ["plain"] };
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const tenant = getTenantBySlug("nostro-cafe")!;

describe("Kak Servi avatar", () => {
  it.each(["terang", "gelap"])("%s carries no metadata, script or external reference", (name) => {
    expect(readFileSync(`public/brand/kak-servi-${name}.svg`, "utf8")).not.toMatch(/c2pa|<metadata|<script|<image|href=|onload|<!--/i);
  });
});

describe("sample matches", () => {
  it("finds available dishes by a shared word and never a sold-out one", () => {
    expect(sampleMatches(menu, "mau es teh dong").map((item) => item.id)).toEqual(["plain"]);
    expect(sampleMatches(menu, "ab")).toEqual([]);
  });
});

describe("Kak Servi chat", () => {
  let root: Root;
  let host: HTMLElement;

  beforeEach(() => {
    window.localStorage.clear();
    push.mockClear();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(kakServi: boolean, overrides: { menu?: typeof menu; entry?: OrderEntry } = {}) {
    const props = { tenant, menu: overrides.menu ?? menu, entry: overrides.entry ?? entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(MenuExperience as (props: { kakServi: boolean }) => ReactNode, { kakServi }))));
  }
  const click = (element: Element | null) => act(async () => void (element as HTMLElement).click());
  // A declined offer card fades out first; the chat removes it once the exit animation is over.
  const afterExit = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 350))));
  const fab = () => host.querySelector<HTMLButtonElement>(".kak-servi-fab");
  const type = async (value: string) => {
    const field = host.querySelector<HTMLInputElement>(".kak-servi__form input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void host.querySelector(".kak-servi__form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  };

  it("draws no button while the switch is off", async () => {
    await render(false);
    expect(fab()).toBeNull();
  });

  it("opens at once from a WhatsApp link (?chat=1), and stays shut without it", async () => {
    window.history.replaceState(null, "", "/order/nostro-cafe/menu?chat=1");
    try {
      await render(true);
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
      expect(host.querySelector("[role=dialog].kak-servi")).not.toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(true);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
    expect(host.querySelector("[role=dialog].kak-servi")).toBeNull();
  });

  it("opens from the button, names its controls, and gives focus back when it closes", async () => {
    await render(true);
    fab()!.focus();
    await click(fab());
    const dialog = host.querySelector("[role=dialog].kak-servi")!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain("Asisten AI");
    expect(host.querySelector("[role=log]")?.getAttribute("aria-live")).toBe("polite");
    expect(host.querySelector(".kak-servi__form input")?.getAttribute("aria-label")).toBe("Ketik nama menu");
    // Radix locks page scroll with a body attribute and a style rule, not an inline style.
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(true);
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    expect(host.querySelector(".kak-servi")).toBeNull();
    // Radix hands focus back on the next tick after the dialog unmounts.
    await afterExit();
    expect(document.activeElement).toBe(fab());
  });

  it("shows the name and picture the merchant set, escaped, on the button, header, labels and bubbles", async () => {
    const persona = { name: "Kak Nia <b>&</b>", avatarUrl: "https://img.example.com/nia.webp" };
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(MenuExperience as (props: { kakServi: boolean; persona: typeof persona }) => ReactNode, { kakServi: true, persona }))));
    expect(fab()?.textContent).toBe("Tanya Kak Nia <b>&</b>");
    expect(fab()?.querySelector("img")?.getAttribute("src")).toBe(persona.avatarUrl);
    await click(fab());
    expect(host.querySelector("#kak-servi-title")?.textContent).toBe(persona.name);
    expect(host.querySelector(".kak-servi__header img")?.getAttribute("src")).toBe(persona.avatarUrl);
    expect(host.querySelector(`button[aria-label='Tutup ${persona.name}']`)).not.toBeNull();
    expect(host.querySelector("[role=log]")?.getAttribute("aria-label")).toBe(`Percakapan dengan ${persona.name}`);
    expect(host.querySelector(".kak-servi__message--kak .sr-only")?.textContent).toBe(`${persona.name}: `);
    // Text, never markup.
    expect(host.querySelector(".kak-servi-fab b")).toBeNull();
    expect(host.querySelector("#kak-servi-title b")).toBeNull();
  });

  it("falls back to Kak Servi and the built-in avatar when nothing was set", async () => {
    await render(true);
    expect(fab()?.textContent).toBe("Tanya Kak Servi");
    expect(fab()?.querySelector("img")?.getAttribute("src")).toBe("/brand/kak-servi-terang.svg");
    await click(fab());
    expect(host.querySelector("#kak-servi-title")?.textContent).toBe("Kak Servi");
  });

  it("adds and removes a plain dish through the shared cart, and says so when nothing matches", async () => {
    await render(true);
    await click(fab());
    await type("es teh");
    const card = host.querySelector(".kak-servi__dish")!;
    expect(card.textContent).toContain("Es Teh Manis");
    await click(card.querySelector("button"));
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("1 item");
    // A second tap right after "Tambah" is dropped on purpose (#376), so let a second pass first.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    await click([...card.querySelectorAll("button")].at(-1)!);
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("2 item");
    await type("zzzzz");
    expect(host.querySelector(".kak-servi__message--kak:last-child")?.textContent).toContain("belum saya temukan");
  });

  // The model's answer, as the server sends it (#1408): the chat applies it to the cart.
  const answerWith = (actions: unknown[], overLimit: unknown[] = []) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ kind: "reply", reply: "order", actions, unmatched: [], unavailable: [], overLimit }), { status: 200 })));
  const lastKak = () => host.querySelector(".kak-servi__message--kak:last-child")?.textContent ?? "";
  const plainAction = (type: "add" | "set", qty: number) => ({ type, dishId: "plain", name: "Es Teh Manis", qty, unitPriceRupiah: 8000 });

  it("asks the guest to confirm a big number, in one sentence, and adds nothing itself (#1408)", async () => {
    answerWith([plainAction("add", 13)]);
    await render(true);
    await click(fab());
    await type("es teh 13");
    expect(lastKak()).toContain("13 Es Teh Manis cukup banyak");
    expect(lastKak()).not.toContain("perlu pilihan dulu");
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("Keranjang masih kosong");
  });

  it("refuses a number over the store's maximum and does not say the cart changed (#1408)", async () => {
    answerWith([plainAction("set", 21)]);
    await render(true, { entry: { ...entry, maxQtyPerItem: 20 } as OrderEntry });
    await click(fab());
    await type("21 es teh");
    expect(lastKak()).toContain("Maksimal 20 untuk Es Teh Manis, jumlahnya belum saya ubah");
    expect(lastKak()).not.toContain("jadi 21");
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("Keranjang masih kosong");
  });

  it("says the store's maximum, not the order's 50, when the server refuses a huge number (#1408)", async () => {
    answerWith([], [{ name: "Es Teh Manis", max: 50 }]);
    await render(true, { entry: { ...entry, maxQtyPerItem: 20 } as OrderEntry });
    await click(fab());
    await type("999 es teh");
    expect(lastKak()).toContain("Maksimal 20 untuk Es Teh Manis");
  });

  it("opens the item sheet for a dish with required choices and adds nothing yet", async () => {
    await render(true);
    await click(fab());
    await type("mie");
    await click(host.querySelector(".kak-servi__dish button"));
    expect(host.querySelector(".item-sheet[role=dialog]")).not.toBeNull();
    expect(host.querySelector(".kak-servi")?.getAttribute("aria-hidden")).toBe("true");
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("Keranjang masih kosong");
  });

  it("keeps checkout disabled on an empty cart and sends to the existing checkout page otherwise", async () => {
    await render(true);
    await click(fab());
    const checkout = () => host.querySelector<HTMLButtonElement>(".kak-servi__cart .primary-button")!;
    expect(checkout().disabled).toBe(true);
    await click(host.querySelector(".kak-servi__chips button"));
    await click(host.querySelector(".kak-servi__dish button"));
    await click(checkout());
    expect(push).toHaveBeenCalledWith(`/order/${tenant.slug}/checkout`);
  });
  it("tells a dish with required choices from a plain one: 'mulai dari' only when the price can rise, and the right hint", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    expect(host.querySelector(".kak-servi__dish")?.textContent).toContain("mulai dari Rp18.000");
    expect(host.querySelector(".kak-servi__dish")?.textContent).toContain("Perlu pilihan dulu");
    await type("mie");
    expect(host.querySelector(".kak-servi__message--kak:last-child .kak-servi__dish")?.textContent).not.toContain("mulai dari");
    await type("es teh");
    expect(host.querySelector(".kak-servi__message--kak:last-child .kak-servi__dish")?.textContent).not.toContain("Perlu pilihan dulu");
  });

  it("writes the choices back into the chat after Tambah, and 'Ubah' reopens the same line", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    await click(host.querySelector(".kak-servi__dish button"));
    const sheet = host.querySelector(".item-sheet[role=dialog]")!;
    // "Langsung terpilih" is pre-picked and named as the store's pick, not the guest's.
    expect(sheet.textContent).toContain("Pilihan cabang");
    await click(sheet.querySelector("input[type=radio]:not(:checked)"));
    await click(sheet.querySelector(".item-sheet__footer .primary-button"));
    const summary = [...host.querySelectorAll(".kak-servi__message--kak p")].at(-1)!.textContent!;
    expect(summary).toContain("Kopi Susu · Besar · Rp23.000");
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("1 item");
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent === "Ubah")!);
    expect(host.querySelector(".item-sheet[role=dialog]")?.textContent).toContain("Simpan");
  });

  const chatInput = () => host.querySelector<HTMLInputElement>(".kak-servi__form input");

  it("puts focus back in the input after Kirim, in the motion and reduced-motion modes alike", async () => {
    for (const reduced of [false, true]) {
      vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
      await render(true);
      await click(fab());
      const send = host.querySelector<HTMLButtonElement>(".kak-servi__form button")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(chatInput(), "mie");
        chatInput()!.dispatchEvent(new Event("input", { bubbles: true }));
      });
      send.focus();
      await click(send);
      expect(document.activeElement).toBe(chatInput());
      await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    }
  });

  it("leaves focus alone after Kirim when the guest moved it to another control", async () => {
    await render(true);
    await click(fab());
    await type("mie");
    const other = host.querySelector<HTMLButtonElement>(".kak-servi__dish button")!;
    other.focus();
    await type("mie");
    expect(document.activeElement).toBe(other);
  });

  it("puts focus back in the input when the item sheet closes after Tambah", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    // A tap focuses the card's button; once the dish is in the cart that button is gone, so the sheet has nothing to give focus back to.
    const opener = host.querySelector<HTMLButtonElement>(".kak-servi__dish button")!;
    opener.focus();
    await click(opener);
    const sheet = host.querySelector(".item-sheet[role=dialog]")!;
    await click(sheet.querySelector(".item-sheet__footer .primary-button"));
    await afterExit();
    expect(host.querySelector(".item-sheet[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(chatInput());
  });

  it("puts focus back in the input when a one-tap Tambah swaps the card's button for a stepper (#1113)", async () => {
    await render(true);
    await click(fab());
    await type("es teh");
    const add = host.querySelector<HTMLButtonElement>(".kak-servi__dish button")!;
    add.focus();
    await click(add);
    expect(add.isConnected).toBe(false);
    expect(document.activeElement).toBe(chatInput());
  });

  it("gives focus back to the card button after Escape from the item sheet, and to the floating button after the chat closes", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    const opener = host.querySelector<HTMLButtonElement>(".kak-servi__dish button")!;
    opener.focus();
    await click(opener);
    await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await afterExit();
    expect(document.activeElement).toBe(opener);
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    await afterExit();
    expect(document.activeElement).toBe(fab());
  });

  it("stacks the item sheet on the chat: the chat is hidden from screen readers, and each Escape closes one layer", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    await click(host.querySelector(".kak-servi__dish button"));
    const chat = host.querySelector<HTMLElement>("[role=dialog].kak-servi")!;
    const sheet = host.querySelector<HTMLElement>(".item-sheet[role=dialog]")!;
    expect(chat.getAttribute("aria-hidden")).toBe("true");
    expect(sheet.getAttribute("aria-hidden")).toBeNull();
    expect(sheet.contains(document.activeElement)).toBe(true);
    const escape = () => act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await escape();
    await afterExit();
    expect(host.querySelector(".item-sheet[role=dialog]")).toBeNull();
    expect(host.querySelector("[role=dialog].kak-servi")?.getAttribute("aria-hidden")).toBeNull();
    await escape();
    await afterExit();
    expect(host.querySelector(".kak-servi")).toBeNull();
  });

  it("offers another portion with different choices, which opens a fresh sheet", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    await click(host.querySelector(".kak-servi__dish button"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent?.includes("pilihan lain"))!);
    expect(host.querySelector(".item-sheet[role=dialog]")).not.toBeNull();
    expect(host.querySelector(".item-sheet[role=dialog]")?.textContent).not.toContain("Simpan");
  });

  it("sends a dish deeper than three levels to the menu instead of stacking steps on the chat", async () => {
    await render(true);
    await click(fab());
    await type("paket");
    expect(host.querySelector(".kak-servi__dish .dish-add")).toBeNull();
    await click(host.querySelector(".kak-servi__menu-link"));
    // The chat is gone and the dish's sheet is open on the menu itself.
    expect(host.querySelector(".kak-servi")).toBeNull();
    expect(host.querySelector(".item-sheet[role=dialog]")?.textContent).toContain("Paket Komplit");
  });

  const offerMenu = {
    ...menu,
    menuItems: [{ ...sized, section: "Foods" }, { ...plain, section: "Drinks" }],
    pairingRules: [{ whenSection: "Foods", suggestSections: ["Drinks"] }],
  };
  // The server's side of the offer route: the engine's answer, the requests the chat made and the events it logged (ROB-05a).
  const offerRequests: Record<string, unknown>[] = [];
  const offerEvents: Record<string, unknown>[] = [];
  const serverOffer = { offerId: "11111111-1111-4111-8111-111111111111", dishId: "plain", way: "complement", name: "Es Teh Manis", priceRupiah: 8000, text: "Sekalian Es Teh Manis (Rp8.000), Kak? Kalau tidak, lanjut saja.", reason: null as string | null };
  const stubOffers = (answer: typeof serverOffer | null = serverOffer) => {
    offerRequests.length = 0;
    offerEvents.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (!String(url).endsWith("/kak-servi/offer")) return new Response("{}", { status: 404 });
      if (body.op === "event") {
        offerEvents.push(body);
        return new Response('{"ok":true}');
      }
      offerRequests.push(body);
      // The engine offers less when the guest marked the way "tidak pas".
      return new Response(JSON.stringify({ offer: answer && !body.notFit.includes(answer.way) ? answer : null }));
    }));
  };
  const addSized = async (offerEntry: OrderEntry = entry, answer: typeof serverOffer | null = serverOffer) => {
    stubOffers(answer);
    await render(true, { menu: offerMenu, entry: offerEntry });
    await click(fab());
    await type("kopi");
    await click(host.querySelector(".kak-servi__dish button"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
  };

  it("shows «Panggil staf» only at a table whose call-waiter switch is on, and sends the waiter call", async () => {
    await render(true);
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).toBeNull();
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    await act(async () => root.unmount());
    root = createRoot(host);
    const tableEntry: OrderEntry = { ...entry, table: { id: "t1", code: "7", area: null }, tableService: { callWaiter: true, callStaff: true, requestBill: false, openBill: false } };
    const calls: string[] = [];
    let liveCallWaiter = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      // The chat reads the table first (the live switch), then posts the call.
      if (init?.method !== "POST") return new Response(JSON.stringify({ service: { callWaiter: liveCallWaiter, callStaff: liveCallWaiter, requestBill: false, openBill: false, table: { code: "7", area: null }, pending: [] } }), { status: 200 });
      calls.push(String(init.body));
      return new Response(JSON.stringify({ request: { requestedAt: "2026-11-07T00:00:00Z" } }), { status: 200 });
    }));
    // The branch's call-waiter switch is off: a table alone does not show the button.
    await render(true, { entry: { ...tableEntry, tableService: { callWaiter: false, callStaff: false, requestBill: true, openBill: false } } });
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).toBeNull();
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    await act(async () => root.unmount());
    root = createRoot(host);
    liveCallWaiter = true;
    await render(true, { entry: tableEntry });
    await click(fab());
    await click(host.querySelector(".kak-servi__staff"));
    expect(calls).toContain('{"type":"call_waiter"}');
    expect(host.querySelector(".kak-servi__message--kak:last-child")?.textContent).toContain("Staf sudah dipanggil");
  });

  it("reads the table's switch live, as the menu panel does, so a switch changed after the page loaded still counts", async () => {
    const tableEntry: OrderEntry = { ...entry, table: { id: "t1", code: "1", area: null }, tableService: { callWaiter: false, callStaff: false, requestBill: false, openBill: false } };
    const live = (callStaff: boolean, callWaiter = callStaff) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ service: { callWaiter, callStaff, requestBill: false, openBill: false, table: { code: "1", area: null }, pending: [] } }), { status: 200 })));
    // The page was built with the switch off; staff turned it on since.
    live(true);
    await render(true, { entry: tableEntry });
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).not.toBeNull();
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    await act(async () => root.unmount());
    root = createRoot(host);
    // The page was built with the switch on; staff turned it off since.
    live(false);
    await render(true, { entry: { ...tableEntry, tableService: { callWaiter: true, callStaff: true, requestBill: false, openBill: false } } });
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).toBeNull();
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    await act(async () => root.unmount());
    root = createRoot(host);
    // The call service is on but the Studio «Panggil staf» switch is off: no button, even though the table can call a waiter.
    live(false, true);
    await render(true, { entry: { ...tableEntry, tableService: { callWaiter: true, callStaff: true, requestBill: false, openBill: false } } });
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).toBeNull();
  });

  it("falls back to the page's own value while the live read is down, and shows no button without a table", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    const withStaff = (callStaff: boolean): OrderEntry => ({ ...entry, table: { id: "t1", code: "1", area: null }, tableService: { callWaiter: true, callStaff, requestBill: false, openBill: false } });
    await render(true, { entry: withStaff(true) });
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).not.toBeNull();
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(true, { entry: withStaff(false) });
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).toBeNull();
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    await act(async () => root.unmount());
    root = createRoot(host);
    // No table (a takeaway link): never, whatever the service says.
    await render(true, { entry: { ...entry, tableService: { callWaiter: true, callStaff: true, requestBill: false, openBill: false } } });
    await click(fab());
    expect(host.querySelector(".kak-servi__staff")).toBeNull();
  });

  it("keeps one «Masuk keranjang» row per cart line: Ubah replaces the old row instead of adding a second", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    await click(host.querySelector(".kak-servi__dish button"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    const rows = () => [...host.querySelectorAll(".kak-servi__message--kak p")].filter((p) => p.textContent?.startsWith("Masuk keranjang"));
    expect(rows()).toHaveLength(1);
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent === "Ubah")!);
    await click(host.querySelector(".item-sheet input[type=radio]:not(:checked)"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("1 item");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("Besar");
    expect([...host.querySelectorAll(".kak-servi__actions button")].filter((button) => button.textContent === "Ubah")).toHaveLength(1);
  });

  it("keeps message ids unique when Ubah is saved while an offer is on screen", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await addSized();
    expect(host.querySelector(".kak-servi__offer")).not.toBeNull();
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent === "Ubah")!);
    await click(host.querySelector(".item-sheet input[type=radio]:not(:checked)"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    await type("kopi");
    expect(errors.mock.calls.some((call) => String(call[0]).includes("same key"))).toBe(false);
    errors.mockRestore();
  });

  it("turns the «Perlu pilihan dulu» card into «di keranjang» once the dish is in the cart", async () => {
    await render(true);
    await click(fab());
    await type("kopi");
    const card = () => host.querySelector(".kak-servi__dish")!;
    expect(card().textContent).toContain("Perlu pilihan dulu");
    await click(card().querySelector("button"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(card().textContent).not.toContain("Perlu pilihan dulu");
    expect(card().textContent).toContain("1 di keranjang");
    expect(card().querySelector("button")).toBeNull();
  });

  it("offers one pairing dish after an add, with equal «Tidak, terima kasih», no reason line, and no offer after a refusal", async () => {
    await addSized();
    const card = host.querySelector(".kak-servi__offer")!;
    expect(card.textContent).toContain("Es Teh Manis");
    expect(card.querySelector(".kak-servi__reason")).toBeNull();
    await click([...card.querySelectorAll("button")].find((button) => button.textContent === "Tidak, terima kasih")!);
    await afterExit();
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
    // A second add finds no more offers after a "tidak".
    expect(offerEvents).toEqual([{ op: "event", offerId: serverOffer.offerId, event: "declined" }]);
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent?.includes("pilihan lain"))!);
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
    // The chat does not even ask after a "tidak".
    expect(offerRequests).toHaveLength(1);
  });

  it("puts the server's text and price on the offer, sends only ids and the chat's state, and logs «accepted» once when the dish is added", async () => {
    await addSized();
    expect(host.textContent).toContain(serverOffer.text);
    expect(offerRequests[0]).toMatchObject({ op: "next", cartDishIds: ["sized"], shown: [], stopped: false, notFit: [], lang: "id" });
    await click(host.querySelector(".kak-servi__offer .primary-button, .kak-servi__offer button"));
    expect(offerEvents.filter((e) => e.event === "accepted")).toHaveLength(1);
  });

  it("drops an offer whose price differs from the page's menu, and shows none when the server has none", async () => {
    await addSized(entry, { ...serverOffer, priceRupiah: 9000 });
    expect(offerRequests).toHaveLength(1);
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  it("shows no offer when the server has none", async () => {
    await addSized(entry, null);
    expect(offerRequests).toHaveLength(1);
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  it("a typed «tidak» stops offers for the conversation", async () => {
    await addSized();
    await type("tidak");
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent?.includes("pilihan lain"))!);
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(offerRequests).toHaveLength(1);
  });

  it("shows a favourite or new-dish offer as a plain dish card with the server's text, no reason line, and reports «tidak pas» by its own way (ROB-05f)", async () => {
    const favourite = { ...serverOffer, way: "favourite", text: "Kakak sering pesan Es Teh Manis (Rp8.000). Tambah lagi, Kak? Kalau tidak, lanjut saja." };
    await addSized(entry, favourite);
    expect(host.textContent).toContain(favourite.text);
    expect(host.querySelector(".kak-servi__offer .kak-servi__reason")).toBeNull();
    await click(host.querySelector(".kak-servi__not-fit"));
    await afterExit();
    expect(offerEvents).toEqual([{ op: "event", offerId: serverOffer.offerId, event: "not_fit" }]);
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent?.includes("pilihan lain"))!);
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(offerRequests.at(-1)).toMatchObject({ notFit: ["favourite"] });
  });

  it("«Tawaran ini tidak pas» removes the card, says so, and stops offers of that kind", async () => {
    await addSized();
    await click(host.querySelector(".kak-servi__not-fit"));
    await afterExit();
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
    expect(host.querySelector(".kak-servi__message--kak:last-child")?.textContent).toContain("tidak saya munculkan lagi");
    expect(offerEvents).toEqual([{ op: "event", offerId: serverOffer.offerId, event: "not_fit" }]);
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent?.includes("pilihan lain"))!);
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  /* ROB-05c to 05e: a size step, a threshold nudge and the headcount question. The cart changes only on the card's button. */
  const upsizeOffer = {
    offerId: "22222222-2222-4222-8222-222222222222", dishId: "sized", way: "upsize", name: "Kopi Susu", priceRupiah: 5000, reason: null,
    text: "Naik ke Besar untuk Kopi Susu, Kak? Selisihnya Rp5.000 per item. Kalau tidak, lanjut saja.",
    action: { kind: "upsize", groupId: "size", fromOptionId: "reg", optionId: "big", optionName: "Besar" },
  };
  const questionOffer = { offerId: "33333333-3333-4333-8333-333333333333", dishId: null, way: "headcount", name: "", priceRupiah: 0, reason: null, text: "Untuk berapa orang?", action: { kind: "question" } };
  const portionOffer = { offerId: "44444444-4444-4444-8444-444444444444", dishId: "sized", way: "headcount", name: "Kopi Susu", priceRupiah: 36000, reason: null, text: "Untuk 3 orang, tambah 2 Kopi Susu lagi (Rp36.000), Kak? Kalau tidak, lanjut saja.", action: { kind: "portion", addQuantity: 2 } };
  const nudgeOffer = { offerId: "55555555-5555-4555-8555-555555555555", dishId: null, way: "threshold", name: "", priceRupiah: 12000, reason: null, text: "Tambah Rp12.000 lagi, dapat gratis es teh, Kak. Kalau tidak, lanjut saja.", action: { kind: "nudge" } };
  const stubWays = (next: unknown, headcount: unknown = null) => {
    offerRequests.length = 0;
    offerEvents.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (!String(url).endsWith("/kak-servi/offer")) return new Response("{}", { status: 404 });
      if (body.op === "event") {
        offerEvents.push(body);
        return new Response('{"ok":true}');
      }
      offerRequests.push(body);
      return new Response(JSON.stringify({ offer: body.op === "headcount" ? headcount : next }));
    }));
  };
  const addSizedWith = async (next: unknown, headcount: unknown = null) => {
    stubWays(next, headcount);
    await render(true, { menu: offerMenu });
    await click(fab());
    await type("kopi");
    await click(host.querySelector(".kak-servi__dish button"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
  };
  const buttonByText = (text: string) => [...host.querySelectorAll<HTMLButtonElement>(".kak-servi__offer button")].find((button) => button.textContent === text);
  const cartText = () => host.querySelector(".kak-servi__cart")?.textContent ?? "";

  it("sends the cart's lines with the options picked, and shows the size step with the server's difference; the cart is unchanged until the button", async () => {
    await addSizedWith(upsizeOffer);
    expect(offerRequests[0]).toMatchObject({ op: "next", cartDishIds: ["sized"], cartLines: [{ dishId: "sized", options: [{ id: "reg", parents: [], qty: 1 }], quantity: 1 }] });
    expect(host.textContent).toContain(upsizeOffer.text);
    expect(host.querySelector(".kak-servi__offer")!.textContent).toContain("Selisih Rp5.000 per item");
    expect(cartText()).toContain("18.000");
    expect(offerEvents).toEqual([]);
  });

  it("changes the line to the next step on the button, logs «accepted» once, and says so", async () => {
    await addSizedWith(upsizeOffer);
    await click(buttonByText("Ganti ke Besar")!);
    expect(cartText()).toContain("23.000");
    expect(offerEvents).toEqual([{ op: "event", offerId: upsizeOffer.offerId, event: "accepted" }]);
    await afterExit();
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
    expect(host.querySelector(".kak-servi__message--kak:last-child")?.textContent).toContain("Sudah saya ubah di keranjang");
  });

  it("drops a size step the page prices differently", async () => {
    await addSizedWith({ ...upsizeOffer, priceRupiah: 4000 });
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  it("drops a size step whose option the page does not show", async () => {
    await addSizedWith({ ...upsizeOffer, action: { ...upsizeOffer.action, optionId: "ghost" } });
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  it("«Tidak, terima kasih» on a size step leaves the cart alone and stops offers", async () => {
    await addSizedWith(upsizeOffer);
    await click(buttonByText("Tidak, terima kasih")!);
    await afterExit();
    expect(cartText()).toContain("18.000");
    expect(offerEvents).toEqual([{ op: "event", offerId: upsizeOffer.offerId, event: "declined" }]);
  });

  it("shows the threshold nudge as text with a way back to the menu, and no dish", async () => {
    await addSizedWith(nudgeOffer);
    const card = host.querySelector(".kak-servi__offer")!;
    expect(host.textContent).toContain(nudgeOffer.text);
    expect([...card.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Lihat menu", "Tidak, terima kasih", "Tawaran ini tidak pas"]);
    expect(offerEvents).toEqual([]);
    await click(buttonByText("Lihat menu")!);
    await afterExit();
    expect(host.querySelector(".kak-servi")).toBeNull();
  });

  it("asks «Untuk berapa orang?» with buttons 1 to 5+ and a skip, named and reachable by keyboard", async () => {
    await addSizedWith(questionOffer);
    const group = host.querySelector(".kak-servi__offer [role=group]")!;
    expect(group.getAttribute("aria-label")).toBe("Jumlah orang");
    expect([...group.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["1", "2", "3", "4", "5+", "Lewati"]);
    expect(host.textContent).toContain("Untuk berapa orang?");
    // Not a dish offer: nothing is logged as shown by the chat, and the cart is as it was.
    expect(offerEvents).toEqual([]);
    expect(cartText()).toContain("18.000");
  });

  it("sends the number, then proposes the server's extra portions; the cart changes only on «Tambah 2»", async () => {
    await addSizedWith(questionOffer, portionOffer);
    await click(buttonByText("3")!);
    await afterExit();
    expect(offerRequests.at(-1)).toMatchObject({ op: "headcount", offerId: questionOffer.offerId, people: 3, cartLines: [{ dishId: "sized", options: [{ id: "reg", parents: [], qty: 1 }], quantity: 1 }] });
    const rows = [...host.querySelectorAll(".kak-servi__message")].map((row) => row.textContent);
    expect(rows.some((row) => row?.includes("3 orang"))).toBe(true);
    expect(host.textContent).toContain(portionOffer.text);
    expect(cartText()).toContain("18.000");
    await click(buttonByText("Tambah 2")!);
    expect(cartText()).toContain("54.000");
    expect(offerEvents).toEqual([{ op: "event", offerId: portionOffer.offerId, event: "accepted" }]);
  });

  it("thanks the guest when the server has no portions to propose", async () => {
    await addSizedWith(questionOffer, null);
    await click(buttonByText("2")!);
    await afterExit();
    expect(host.querySelector(".kak-servi__message--kak:last-child")?.textContent).toContain("Baik, terima kasih");
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  /* ROB-05b: the package. The two parts are added from the chat; the cart changes to the package only on the button. */
  const teh: MenuItem = { ...plain, id: "teh", name: "Teh Hangat", priceRupiah: 8000 };
  const roti: MenuItem = { ...plain, id: "roti", name: "Roti Bakar", priceRupiah: 6000 };
  const paket: MenuItem = { ...plain, id: "paket", name: "Paket Hemat Sarapan", priceRupiah: 12000 };
  const bundleMenu = { ...menu, menuItems: [teh, roti, paket], featuredMenuItemIds: [] as string[] };
  const bundleOffer = {
    offerId: "66666666-6666-4666-8666-666666666666", dishId: "paket", way: "bundle", name: "Paket Hemat Sarapan", priceRupiah: 2000, reason: null,
    text: "Ganti Teh Hangat dan Roti Bakar jadi Paket Hemat Sarapan, Kak? Hemat Rp2.000. Kalau tidak, lanjut saja.",
    action: { kind: "bundle", componentDishIds: ["teh", "roti"] },
  };
  const addBothParts = async (next: unknown, menuUsed = bundleMenu) => {
    stubWays(next);
    await render(true, { menu: menuUsed });
    await click(fab());
    for (const word of ["hangat", "bakar"]) {
      await type(word);
      await click([...host.querySelectorAll<HTMLButtonElement>(".kak-servi__dish button")].at(-1)!);
    }
  };

  it("shows the package only once the cart holds both parts, and the cart is unchanged until the button", async () => {
    await addBothParts(bundleOffer);
    // The first add asked too early: the page held only one part, so that answer was dropped.
    expect(offerRequests).toHaveLength(2);
    expect(host.querySelectorAll(".kak-servi__offer")).toHaveLength(1);
    expect(host.querySelector(".kak-servi__offer")!.textContent).toContain("Paket Hemat Sarapan");
    expect(host.querySelector(".kak-servi__offer")!.textContent).toContain("Hemat Rp2.000");
    expect(host.textContent).toContain(bundleOffer.text);
    expect(cartText()).toContain("2 item · Rp14.000");
    expect(offerEvents).toEqual([]);
  });

  it("swaps one portion of each part for the package on the button, logs «accepted» once, and says so", async () => {
    await addBothParts(bundleOffer);
    await click(buttonByText("Jadikan paket")!);
    // Teh Hangat Rp8.000 and Roti Bakar Rp6.000 became one Paket Hemat Sarapan at Rp12.000.
    expect(cartText()).toContain("1 item · Rp12.000");
    expect(offerEvents).toEqual([{ op: "event", offerId: bundleOffer.offerId, event: "accepted" }]);
    await afterExit();
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
    expect(host.querySelector(".kak-servi__message--kak:last-child")?.textContent).toContain("Sudah saya ubah di keranjang");
  });

  it("tells the server which lines carry a note, so only plain lines count as parts", async () => {
    await addBothParts(bundleOffer);
    expect(offerRequests.at(-1)?.cartLines).toEqual([
      { dishId: "teh", options: [], quantity: 1, noted: false },
      { dishId: "roti", options: [], quantity: 1, noted: false },
    ]);
  });

  it("keeps the guest's items when the store's maximum per dish refuses the package", async () => {
    stubWays(bundleOffer);
    await render(true, { menu: bundleMenu, entry: { ...entry, maxQtyPerItem: 1 } as OrderEntry });
    await click(fab());
    // The package itself is already in the cart, one of one allowed.
    for (const word of ["sarapan", "hangat", "bakar"]) {
      await type(word);
      await click([...host.querySelectorAll<HTMLButtonElement>(".kak-servi__dish button")].at(-1)!);
    }
    await click(buttonByText("Jadikan paket")!);
    // The add was refused, so nothing was taken out.
    expect(cartText()).toContain("3 item · Rp26.000");
  });

  it("drops a package whose saving the page prices differently, and one with choices of its own", async () => {
    await addBothParts({ ...bundleOffer, priceRupiah: 3000 });
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  it("drops a package that has required choices on the page", async () => {
    await addBothParts(bundleOffer, { ...bundleMenu, menuItems: [teh, roti, { ...paket, modifierGroups: [level] }] });
    expect(host.querySelector(".kak-servi__offer")).toBeNull();
  });

  it("«Tidak, terima kasih» on the package leaves the cart alone and stops offers", async () => {
    await addBothParts(bundleOffer);
    await click(buttonByText("Tidak, terima kasih")!);
    await afterExit();
    expect(cartText()).toContain("2 item · Rp14.000");
    expect(offerEvents).toEqual([{ op: "event", offerId: bundleOffer.offerId, event: "declined" }]);
  });

  it("logs a decline when the guest skips the question, without stopping the other offers", async () => {
    await addSizedWith(questionOffer, null);
    await click(buttonByText("Lewati")!);
    await afterExit();
    expect(offerEvents).toEqual([{ op: "event", offerId: questionOffer.offerId, event: "declined" }]);
    // A skipped question is not «tidak» to every offer: the next add still asks the server.
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent?.includes("pilihan lain"))!);
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(offerRequests.filter((request) => request.op === "next")).toHaveLength(2);
  });
  describe("Mode mudah (#1110)", () => {
    const modeButton = () => host.querySelector<HTMLButtonElement>(".kak-servi__mode");
    const rows = () => [...host.querySelectorAll(".kak-servi__easy-list .kak-servi__dish")];
    const tableEntry: OrderEntry = { ...entry, table: { id: "t1", code: "7", area: null }, tableService: { callWaiter: true, callStaff: true, requestBill: false, openBill: false } };

    it("is off until the guest turns it on, then lists the available dishes with no typing field and no offer cards", async () => {
      await render(true);
      await click(fab());
      expect(modeButton()?.getAttribute("aria-pressed")).toBe("false");
      expect(host.querySelector(".kak-servi__easy")).toBeNull();
      await click(modeButton());
      expect(modeButton()?.getAttribute("aria-pressed")).toBe("true");
      expect(modeButton()?.textContent).toBe("Kembali ke biasa");
      // Favourite first, then the rest in menu order; the sold-out dish is not listed.
      expect(rows().map((row) => row.querySelector("strong")?.textContent)).toEqual(["Es Teh Manis", "Mie Pedas", "Kopi Susu", "Paket Komplit"]);
      expect(host.querySelector(".kak-servi__form")?.hasAttribute("hidden")).toBe(true);
      expect(host.querySelector(".kak-servi__easy-staff")).toBeNull();
      // Adding from the list changes the one cart and asks the server for no offer.
      const fetchMock = vi.mocked(fetch);
      fetchMock.mockClear();
      await click(host.querySelector("button[aria-label='Tambah Es Teh Manis']"));
      expect(host.querySelector(".kak-servi__cart-count")?.textContent).toContain("1");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(host.querySelector(".kak-servi__offer")).toBeNull();
    });

    it("remembers the choice for the next visit and goes back to normal on request", async () => {
      await render(true);
      await click(fab());
      await click(modeButton());
      await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
      await click(fab());
      expect(host.querySelector(".kak-servi--easy")).not.toBeNull();
      await click(modeButton());
      expect(host.querySelector(".kak-servi--easy")).toBeNull();
      expect(host.querySelector(".kak-servi__form")?.hasAttribute("hidden")).toBe(false);
      expect(window.localStorage.getItem("servana.kak-servi.easy")).toBeNull();
    });

    it("works when storage throws", async () => {
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
      await render(true);
      await click(fab());
      await click(modeButton());
      expect(host.querySelector(".kak-servi--easy")).not.toBeNull();
    });

    it("pages a long menu: eight first, then «Menu lainnya»", async () => {
      const many = Array.from({ length: 11 }, (_, index): MenuItem => ({ ...plain, id: `d${index}`, name: `Menu ${index + 1}` }));
      await render(true, { menu: { ...menu, menuItems: many, featuredMenuItemIds: [] } });
      await click(fab());
      await click(modeButton());
      expect(rows()).toHaveLength(8);
      await click(host.querySelector(".kak-servi__easy-more"));
      expect(rows()).toHaveLength(11);
      expect(host.querySelector(".kak-servi__easy-more")).toBeNull();
    });

    it("makes «Panggil staf» large and first at a table, and says the result", async () => {
      const calls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== "POST") return new Response(JSON.stringify({ service: { callWaiter: true, callStaff: true, requestBill: false, openBill: false, table: { code: "7", area: null }, pending: [] } }), { status: 200 });
        calls.push(String(init.body));
        return new Response(JSON.stringify({ request: { requestedAt: "2026-11-08T00:00:00Z" } }), { status: 200 });
      }));
      await render(true, { entry: tableEntry });
      await click(fab());
      await click(modeButton());
      expect(host.querySelector(".kak-servi__staff")).toBeNull();
      const staff = host.querySelector<HTMLButtonElement>(".kak-servi__easy-staff")!;
      expect(staff.textContent).toBe("Panggil staf");
      expect(host.querySelector(".kak-servi__easy")?.firstElementChild?.nextElementSibling).toBe(staff);
      await click(staff);
      expect(calls).toContain('{"type":"call_waiter"}');
      expect(host.querySelector(".kak-servi__easy [role=status]")?.textContent).toContain("Staf sudah dipanggil");
    });

    it("opens the existing option sheet for a dish with choices", async () => {
      await render(true);
      await click(fab());
      await click(modeButton());
      await click(host.querySelector("button[aria-label='Tambah Mie Pedas']"));
      expect(document.querySelector(".item-sheet")).not.toBeNull();
    });
  });

});

describe("Kak Servi chat with the model route (ROB-02b)", () => {
  let root: Root;
  let host: HTMLElement;
  const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
  const reply = (extra: Record<string, unknown>) => ({ kind: "reply", reply: "order", actions: [], unmatched: [], unavailable: [], overLimit: [], ...extra });

  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open(shownEntry: OrderEntry = entry) {
    const props = { tenant, menu, entry: shownEntry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(MenuExperience as (props: { kakServi: boolean }) => ReactNode, { kakServi: true }))));
    await act(async () => void host.querySelector<HTMLButtonElement>(".kak-servi-fab")!.click());
  }
  const type = async (value: string) => {
    const field = host.querySelector<HTMLInputElement>(".kak-servi__form input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void host.querySelector(".kak-servi__form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  };
  const lastKak = () => host.querySelector(".kak-servi__message--kak:last-child")?.textContent ?? "";
  const cart = () => host.querySelector(".kak-servi__cart")?.textContent ?? "";

  it("puts the exact quantity in the cart with the price the server read, and posts only the text and the channel", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 3, unitPriceRupiah: 8000 }] }));
    await open();
    await type("tambah 3 es teh");
    expect(cart()).toContain("3 item");
    expect(lastKak()).toContain("3× Es Teh Manis · Rp24.000");
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.find(([target]) => String(target).endsWith("/kak-servi")) as [string, RequestInit];
    expect(url).toBe(`/order/${tenant.slug}/kak-servi`);
    expect(Object.keys(JSON.parse(String(init.body))).sort()).toEqual(["channel", "text"]);
    expect(host.querySelector(".kak-servi__sample")).toBeNull();
  });

  it("sets the quantity of the dish's plain line instead of adding on top", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 2, unitPriceRupiah: 8000 }] }));
    await open();
    await type("2 es teh");
    answer(reply({ actions: [{ type: "set", dishId: "plain", name: "Es Teh Manis", qty: 5, unitPriceRupiah: 8000 }] }));
    await type("jadi 5 es teh");
    expect(cart()).toContain("5 item");
    expect(lastKak()).toContain("jadi 5");
  });

  it("sets the plain line's quantity and gives it the new note, never adding on top (#1114 review)", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 2, unitPriceRupiah: 8000 }] }));
    await open();
    await type("2 es teh");
    answer(reply({ actions: [{ type: "set", dishId: "plain", name: "Es Teh Manis", qty: 3, unitPriceRupiah: 8000, note: "tanpa es" }] }));
    await type("es teh jadi 3 tanpa es");
    expect(cart()).toContain("3 item");
    expect(cart()).not.toContain("5 item");
  });

  it("leaves the note out when the store turned guest notes off (#1114 review)", async () => {
    answer(reply({ actions: [{ type: "choose", dishId: "sized", name: "Kopi Susu", qty: 1, options: [], note: "tanpa gula" }] }));
    await open({ ...entry, itemNotes: false });
    await type("kopi susu tanpa gula");
    const click = (element: Element | null) => act(async () => void (element as HTMLElement).click());
    await click(host.querySelector(".kak-servi__dish button"));
    expect(host.querySelector(".item-sheet[role=dialog]")).not.toBeNull();
    expect(host.querySelector(".item-sheet #item-note")).toBeNull();
  });

  it("sets the quantity of a noted line when the guest says a quantity with no note (#1114 review)", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 2, unitPriceRupiah: 8000, note: "tanpa es" }] }));
    await open();
    await type("2 es teh tanpa es");
    expect(cart()).toContain("2 item");
    answer(reply({ actions: [{ type: "set", dishId: "plain", name: "Es Teh Manis", qty: 3, unitPriceRupiah: 8000 }] }));
    await type("es teh jadi 3");
    expect(cart()).toContain("3 item");
  });

  it("removes the dish's one cart line by the server's remove action, with the name from the server", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 2, unitPriceRupiah: 8000 }] }));
    await open();
    await type("2 es teh");
    expect(cart()).toContain("2 item");
    answer(reply({ actions: [{ type: "remove", dishId: "plain", name: "Es Teh Manis" }] }));
    await type("hapus es teh");
    expect(cart()).toContain("Keranjang masih kosong");
    expect(lastKak()).toContain("Es Teh Manis sudah dihapus dari keranjang.");
  });

  it("removes only the dish named and leaves the rest of the cart, also when the dish is unavailable on the page", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 1, unitPriceRupiah: 8000 }] }));
    await open();
    await type("es teh");
    answer(reply({ actions: [{ type: "remove", dishId: "gone", name: "Es Teh Habis" }, { type: "remove", dishId: "plain", name: "Es Teh Manis" }], unmatched: ["boba"] }));
    await type("hapus es teh habis, es teh manis, boba");
    expect(cart()).toContain("Keranjang masih kosong");
    expect(lastKak()).toContain("Es Teh Habis tidak ada di keranjang, jadi belum ada yang dihapus.");
    expect(lastKak()).toContain("Yang ini belum ketemu di menu: boba");
  });

  it("does not guess among several lines of one dish: it says so and removes none", async () => {
    answer(reply({ actions: [{ type: "choose", dishId: "sized", name: "Kopi Susu", qty: 1, options: [] }] }));
    await open();
    await type("kopi susu");
    const click = (element: Element | null) => act(async () => void (element as HTMLElement).click());
    await click(host.querySelector(".kak-servi__dish button"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    await click([...host.querySelectorAll(".kak-servi__actions button")].find((button) => button.textContent?.includes("pilihan lain"))!);
    await click(host.querySelector(".item-sheet[role=dialog] input[type=radio]:not(:checked)"));
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(cart()).toContain("2 item");
    answer(reply({ actions: [{ type: "remove", dishId: "sized", name: "Kopi Susu" }] }));
    await type("hapus kopi susu");
    expect(cart()).toContain("2 item");
    expect(lastKak()).toContain("Kopi Susu ada lebih dari satu di keranjang");
  });

  it("opens the choice sheet with the quantity and the option the guest wrote, and adds exactly that (#1106)", async () => {
    answer(reply({ actions: [{ type: "choose", dishId: "sized", name: "Kopi Susu", qty: 3, options: [{ optionId: "big", qty: 1 }] }] }));
    await open();
    await type("kopi susu besar 3");
    expect(cart()).toContain("Keranjang masih kosong");
    const click = (element: Element | null) => act(async () => void (element as HTMLElement).click());
    await click(host.querySelector(".kak-servi__dish button"));
    expect(host.querySelector(".item-sheet .quantity-control span")?.textContent).toBe("3");
    // "Besar" is picked, not the store's default "Reguler".
    expect((host.querySelector(".item-sheet[role=dialog] input[type=radio]:checked") as HTMLInputElement).closest("label")?.textContent).toContain("Besar");
    await click(host.querySelector(".item-sheet__footer .primary-button"));
    expect(cart()).toContain("3 item");
    expect(lastKak()).toContain("Besar");
  });

  it("puts the guest's note on the cart line it adds and in the sheet's note field (#1114)", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 1, unitPriceRupiah: 8000, note: "tanpa es" }, { type: "choose", dishId: "sized", name: "Kopi Susu", qty: 1, options: [], note: "tanpa gula" }] }));
    await open();
    await type("es teh tanpa es, kopi susu tanpa gula");
    const click = (element: Element | null) => act(async () => void (element as HTMLElement).click());
    await click(host.querySelector(".kak-servi__dish button"));
    expect((host.querySelector(".item-sheet #item-note") as HTMLTextAreaElement | HTMLInputElement).value).toBe("tanpa gula");
  });

  it("opens one card per set of choices the guest wrote, each with its own quantity; an option the page no longer has is left for the guest", async () => {
    answer(reply({ actions: [{ type: "choose", dishId: "sized", name: "Kopi Susu", qty: 2, options: [{ optionId: "big", qty: 1 }] }, { type: "choose", dishId: "sized", name: "Kopi Susu", qty: 1, options: [{ optionId: "gone-option", qty: 1 }] }] }));
    await open();
    await type("2 kopi susu besar, 1 kopi susu");
    const click = (element: Element | null) => act(async () => void (element as HTMLElement).click());
    const cards = [...host.querySelectorAll(".kak-servi__dish")];
    expect(cards).toHaveLength(2);
    await click(cards[1]!.querySelector("button"));
    expect(host.querySelector(".item-sheet .quantity-control span")?.textContent).toBe("1");
    expect((host.querySelector(".item-sheet[role=dialog] input[type=radio]:checked") as HTMLInputElement).closest("label")?.textContent).toContain("Reguler");
  });

  it("opens a card for a dish with choices and adds nothing; the partial order then asks about the rest", async () => {
    answer(reply({ actions: [{ type: "choose", dishId: "picky", name: "Mie Pedas", qty: 1, options: [] }, { type: "add", dishId: "plain", name: "Es Teh Manis", qty: 1, unitPriceRupiah: 8000 }], unmatched: ["donat"] }));
    await open();
    await type("mie pedas, es teh, donat");
    expect(cart()).toContain("1 item");
    expect(host.querySelector(".kak-servi__message--kak:last-child .kak-servi__dish")?.textContent).toContain("Mie Pedas");
    expect(lastKak()).toContain("Mie Pedas perlu pilihan dulu");
    expect(lastKak()).toContain("Yang ini belum ketemu di menu: donat. Maksudnya yang mana?");
  });

  it("adds nothing when the server's price is not the page's, and says the menu changed", async () => {
    answer(reply({ actions: [{ type: "add", dishId: "plain", name: "Es Teh Manis", qty: 1, unitPriceRupiah: 9000 }] }));
    await open();
    await type("es teh");
    expect(cart()).toContain("Keranjang masih kosong");
    expect(lastKak()).toContain("Muat ulang halaman");
  });

  it("names a dish the server found unavailable and a quantity over the limit, and leaves the cart alone", async () => {
    answer(reply({ reply: "ask", unavailable: ["Es Teh Habis"], overLimit: [{ name: "Es Teh Manis", max: 50 }] }));
    await open();
    await type("es teh habis, 80 es teh");
    expect(cart()).toContain("Keranjang masih kosong");
    expect(lastKak()).toContain("Es Teh Habis sedang tidak tersedia.");
    expect(lastKak()).toContain("Maksimal 50 untuk Es Teh Manis");
  });

  it("answers allergy questions with the fixed text, never a dish", async () => {
    answer(reply({ reply: "allergy" }));
    await open();
    await type("ada kacang?");
    expect(lastKak()).toContain("tanya langsung ke staf");
  });

  it("goes on by searching the menu, with a note, when the model is off, over its limit or failing", async () => {
    answer({ kind: "off", reason: "quota" });
    await open();
    await type("es teh");
    expect(host.querySelector(".kak-servi__sample")?.textContent).toContain("tidak menjawab");
    expect(host.querySelector(".kak-servi__message--kak:last-child .kak-servi__dish")?.textContent).toContain("Es Teh Manis");
    answer({ error: { code: "rate_limited", scope: "session" } }, 429);
    await type("es teh");
    expect(lastKak()).toContain("sudah banyak mengobrol");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await type("mie");
    expect(host.querySelector(".kak-servi__message--kak:last-child .kak-servi__dish")?.textContent).toContain("Mie Pedas");
  });
});

describe("offer rules in the browser", () => {
  it("reads a whole short refusal, not an order or a note, and gives a reason line only for «together»", async () => {
    const { declinesMore, offerReason } = await import("@/lib/ordering/kak-servi-offer");
    for (const text of ["Tidak", "itu saja kak", "Udah, makasih!", "gak usah deh", "No thanks", "cukup"]) expect(declinesMore(text)).toBe(true);
    for (const text of ["tidak pakai gula", "satu kopi susu", "sudah bayar belum", ""]) expect(declinesMore(text)).toBe(false);
    expect(offerReason("together")).toBe("together");
    expect(offerReason("complement")).toBeNull();
    expect(offerReason("context")).toBeNull();
  });
});


describe("Kak Servi reply shown a few words at a time (ROB-03c)", () => {
  let root: Root;
  let host: HTMLElement;
  const reply = (extra: Record<string, unknown>) => ({ kind: "reply", reply: "order", actions: [], unmatched: [], unavailable: [], overLimit: [], ...extra });
  const longReply = reply({ reply: "allergy" });
  const choose = reply({ actions: [{ type: "choose", dishId: "picky", name: "Mie Pedas" }] });
  const chooseText = "Mie Pedas perlu pilihan dulu, silakan pilih di bawah.";
  const answer = (body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body))));
  const motion = (reduced: boolean) => vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));

  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open() {
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(MenuExperience as (props: { kakServi: boolean }) => ReactNode, { kakServi: true }))));
    await act(async () => void host.querySelector<HTMLButtonElement>(".kak-servi-fab")!.click());
  }
  const type = async (value: string) => {
    const field = host.querySelector<HTMLInputElement>(".kak-servi__form input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void host.querySelector(".kak-servi__form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  };
  const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  // React schedules the next word after it renders, so a long wait is taken in small steps.
  const run = async (ms: number) => { for (let spent = 0; spent < ms; spent += 20) await tick(20); };
  const lastP = () => host.querySelector(".kak-servi__message--kak:last-child p")!;
  // The words on screen now (the invisible rest is not counted).
  const shown = () => [...(lastP().querySelector("span[aria-hidden]")?.childNodes ?? [])].filter((node) => node.nodeType === 3).map((node) => node.textContent).join("");
  const card = () => host.querySelector(".kak-servi__message--kak:last-child .kak-servi__dish");
  // Board "ROB gerak chat": dots 400 to 900 ms (here 400 + 53 characters * 5 ms), then about 30 characters per second, word by word.
  const typingMs = 665;
  const dots = () => lastP().querySelector(".kak-servi__dots");

  it("shows dots, then the reply word by word at about 30 characters a second, keeps what is shown, and holds the card and the screen-reader text until the end", async () => {
    motion(false);
    answer(choose);
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await type("mie");
    await tick(typingMs - 1);
    expect(shown()).toBe("");
    expect(dots()).not.toBeNull();
    await tick(1);
    expect(shown()).toBe("Mie ");
    expect(dots()).toBeNull();
    // "Mie " is 4 characters: 133 ms at 30 characters a second.
    await tick(130);
    expect(shown()).toBe("Mie ");
    await tick(5);
    const second = shown();
    expect(second).toBe("Mie Pedas ");
    // Nothing can be pressed before the whole text is on screen, and a screen reader is not fed pieces.
    expect(card()).toBeNull();
    expect(lastP().querySelector(".sr-only")).toBeNull();
    // The rest is laid out already (invisible), so the line breaks of what is shown cannot change.
    expect(lastP().textContent).toContain(chooseText);
    await run(800);
    expect(shown().startsWith(second)).toBe(true);
    expect(shown()).not.toBe(chooseText);
    // The whole 53 characters take about 1.8 s after the dots.
    await run(2000);
    expect(shown()).toBe(chooseText);
    expect(card()?.textContent).toContain("Mie Pedas");
    expect(lastP().querySelector(".sr-only")?.textContent).toBe(chooseText);
    expect(lastP().querySelector(".kak-servi__rest")).toBeNull();
  });

  it("shows the whole reply and its card at once with reduced motion (a 120 ms fade, still dots), and scrolls without smoothing", async () => {
    motion(true);
    answer(choose);
    const animate = vi.fn();
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    await open();
    const log = host.querySelector<HTMLElement>(".kak-servi__log")!;
    const scrollTo = vi.fn();
    log.scrollTo = scrollTo as unknown as typeof log.scrollTo;
    await type("mie");
    expect(lastP().textContent).toBe(chooseText);
    expect(lastP().querySelector("span[aria-hidden]")).toBeNull();
    expect(dots()).toBeNull();
    expect(animate).toHaveBeenCalledWith({ opacity: [0, 1] }, { duration: 120 });
    expect(card()).not.toBeNull();
    expect(scrollTo).toHaveBeenCalled();
    for (const [options] of scrollTo.mock.calls) expect((options as ScrollToOptions).behavior).toBe("auto");
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
  });

  it("tapping the text shows the rest, and sending the next message ends a reply still appearing", async () => {
    motion(false);
    answer(choose);
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await type("mie");
    await tick(typingMs + 200);
    await act(async () => void (lastP() as HTMLElement).click());
    expect(shown()).toBe(chooseText);
    expect(card()).not.toBeNull();
    answer(longReply);
    await type("alergi");
    await tick(typingMs + 200);
    answer(choose);
    await type("mie");
    // The reply cut short by the next message is whole, with its screen-reader text.
    const kak = [...host.querySelectorAll(".kak-servi__message--kak p")];
    expect(kak.at(-2)?.querySelector(".sr-only")).not.toBeNull();
  });

  it("the appearing reply is a named button that Enter and Space finish", async () => {
    motion(false);
    answer(choose);
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await type("mie");
    await tick(typingMs + 200);
    const p = lastP() as HTMLElement;
    expect(p.getAttribute("role")).toBe("button");
    expect(p.tabIndex).toBe(0);
    await act(async () => void p.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(shown()).toBe(chooseText);
    expect(card()).not.toBeNull();
    expect((lastP() as HTMLElement).getAttribute("role")).toBeNull();
  });

  it("follows the newest text smoothly, stops when the guest scrolls up and offers 'Ke pesan terbaru', and goes back down on request", async () => {
    motion(false);
    answer(longReply);
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const log = host.querySelector<HTMLElement>(".kak-servi__log")!;
    const metrics = { scrollTop: 900 };
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 100 });
    Object.defineProperty(log, "scrollTop", { configurable: true, get: () => metrics.scrollTop, set: (value: number) => void (metrics.scrollTop = value) });
    const scrollTo = vi.fn();
    log.scrollTo = scrollTo as unknown as typeof log.scrollTo;
    const guestScrollsTo = async (top: number) => {
      metrics.scrollTop = top;
      await act(async () => void log.dispatchEvent(new Event("scroll")));
    };
    await guestScrollsTo(900);
    await type("alergi");
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "smooth" });
    expect(host.querySelector(".kak-servi__down")).toBeNull();
    // The guest reads an older message: nothing pulls the chat down any more while the reply goes on.
    await guestScrollsTo(300);
    const down = host.querySelector<HTMLButtonElement>(".kak-servi__down");
    expect(down?.textContent).toBe("Ke pesan terbaru");
    scrollTo.mockClear();
    await tick(2000);
    expect(scrollTo).not.toHaveBeenCalled();
    await act(async () => void down!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "smooth" });
    expect(host.querySelector(".kak-servi__down")).toBeNull();
  });

  it("keeps the pieces out of the live region: only aria-hidden text until the reply is whole", async () => {
    motion(false);
    answer(longReply);
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await type("alergi");
    await tick(typingMs + 200);
    expect([...lastP().children].every((child) => child.getAttribute("aria-hidden") === "true")).toBe(true);
  });

});
