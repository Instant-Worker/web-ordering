// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddStationForm, ConnectedDevices, RoutingResultView, StationList, hasAssignments, type StationView } from "@/components/admin/PrintStations";
import { StaffResetLink } from "@/components/admin/StaffResetLink";

/*
 * Studio's «Station cetak» pieces (KSR-02) and the staff reset link button (KSR-12): accessible names,
 * the owner's rule that a store with no assignment shows no «Tanpa station» mark, the warning for a
 * station nobody holds, read-only for an account without device.manage, and the link shown once.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const show = (node: Parameters<Root["render"]>[0]) => act(() => root!.render(node));
const settle = () => act(async () => {});

const noop = async () => ({});
const stations: StationView[] = [
  { id: "s1", name: "Kasir", isCashier: true, categoryIds: [], dishIds: [], deviceCodes: ["POS-01"] },
  { id: "s2", name: "Dapur panas", isCashier: false, categoryIds: ["c1"], dishIds: ["d2"], deviceCodes: [] },
];
const categories = [
  { id: "c1", name: "Makanan", dishes: [{ id: "d1", name: "Nasi goreng" }] },
  { id: "c2", name: "Minuman", dishes: [{ id: "d2", name: "Es teh" }] },
];
const list = (canManage: boolean) =>
  createElement(StationList, { storeId: "st", stations, categories, uncategorized: [], canManage, actions: { save: noop, remove: noop, routes: noop } });

describe("station list", () => {
  it("names the other station that prints the same category instead of staying silent (#1183)", () => {
    const two: StationView[] = [
      { id: "s1", name: "Kasir", isCashier: true, categoryIds: ["c1"], dishIds: [], deviceCodes: [] },
      { id: "s2", name: "Dapur panas", isCashier: false, categoryIds: ["c1"], dishIds: [], deviceCodes: [] },
    ];
    show(createElement(StationList, { storeId: "st", stations: two, categories, uncategorized: [], canManage: true, actions: { save: noop, remove: noop, routes: noop } }));
    const forms = [...host.querySelectorAll("form")];
    expect(forms.find((f) => f.getAttribute("aria-label") === "Penugasan Kasir")!.textContent).toContain("juga di Dapur panas");
    expect(forms.find((f) => f.getAttribute("aria-label") === "Penugasan Dapur panas")!.textContent).toContain("juga di Kasir");
    // Minuman is in neither: no note.
    expect(host.textContent).not.toContain("Minuman · juga di");
  });

  it("gives every control an accessible name and keeps the Kasir station from being switched off", () => {
    show(list(true));
    const names = [...host.querySelectorAll("form")].map((f) => f.getAttribute("aria-label"));
    expect(names).toContain("Penugasan Dapur panas");
    expect(names).toContain("Ganti nama Dapur panas");
    expect(names).toContain("Nonaktifkan Dapur panas");
    expect(names).not.toContain("Nonaktifkan Kasir");
    expect(host.querySelector('input[aria-label="Nama baru untuk Dapur panas"]')).not.toBeNull();
    for (const input of host.querySelectorAll("input:not([type=hidden])")) {
      expect(input.closest("label") || input.getAttribute("aria-label")).toBeTruthy();
    }
  });

  it("checks what the station already prints, and says the change is for the next orders", () => {
    show(list(true));
    const form = host.querySelector('form[aria-label="Penugasan Dapur panas"]')!;
    expect((form.querySelector('input[name="categoryIds"][value="c1"]') as HTMLInputElement).checked).toBe(true);
    expect((form.querySelector('input[name="categoryIds"][value="c2"]') as HTMLInputElement).checked).toBe(false);
    expect((form.querySelector('input[name="dishIds"][value="d2"]') as HTMLInputElement).checked).toBe(true);
    expect(form.textContent).toContain("Perubahan berlaku untuk pesanan berikutnya");
    expect(host.textContent).toContain("Pengecualian per item (1 dipilih)");
  });

  it("says in words, not only colour, which station has no device", () => {
    show(list(true));
    expect(host.textContent).toContain("Belum ada perangkat");
    expect(host.textContent).toContain("1 perangkat: POS-01");
    expect(host.textContent).toContain("Tiket station ini menunggu");
  });

  it("is read-only without permission: no forms at all", () => {
    show(list(false));
    expect(host.querySelectorAll("form").length).toBe(0);
    expect(host.textContent).toContain("Dapur panas");
  });

  it("adds a station with a labelled name field", () => {
    show(createElement(AddStationForm, { storeId: "st", action: noop }));
    expect(host.querySelector("form")?.getAttribute("aria-label")).toBe("Station baru");
    expect(host.querySelector("label")?.textContent).toContain("Nama station");
  });
});

describe("hasAssignments", () => {
  it("is false until a category or a dish goes to a station", () => {
    expect(hasAssignments([{ categoryIds: [], dishIds: [] }])).toBe(false);
    expect(hasAssignments(stations)).toBe(true);
    expect(hasAssignments([{ categoryIds: [], dishIds: ["d"] }])).toBe(true);
  });
});

describe("routing preview", () => {
  const base = { found: true, dishName: "Nasi goreng", unassigned: false, stations: [{ name: "Dapur panas", deviceCodes: [] as string[] }], stationsWithoutDevice: ["Dapur panas"] };

  it("warns about a station no device holds", () => {
    show(createElement(RoutingResultView, { result: base, storeAssigns: true }));
    expect(host.querySelector('[role="note"]')?.textContent).toContain("Dapur panas belum dipegang perangkat mana pun");
  });

  it("shows the «TANPA STATION» slip only when the store assigns something", () => {
    const unassigned = { ...base, unassigned: true, stations: [{ name: "Kasir", deviceCodes: ["POS-01"] }], stationsWithoutDevice: [] };
    show(createElement(RoutingResultView, { result: unassigned, storeAssigns: true }));
    expect(host.textContent).toContain("«TANPA STATION»");
    show(createElement(RoutingResultView, { result: { ...unassigned, unassigned: false }, storeAssigns: false }));
    expect(host.textContent).not.toMatch(/TANPA STATION/i);
    expect(host.textContent).toContain("satu tiket biasa");
  });

  it("asks to pick a menu from the list when the dish is gone", () => {
    show(createElement(RoutingResultView, { result: { ...base, found: false }, storeAssigns: true }));
    expect(host.querySelector(".admin-error")?.textContent).toContain("Pilih menu dari daftar");
  });
});

describe("connected devices", () => {
  it("explains the empty state", () => {
    show(createElement(ConnectedDevices, { devices: [], counts: { connectedDevices: 0, readyPrinters: 0, problemPrinters: 0 } }));
    expect(host.textContent).toContain("Belum ada perangkat yang terpasang");
  });

  it("lists the stations each device holds and spells out printer states", () => {
    show(
      createElement(ConnectedDevices, {
        devices: [
          { id: "a", code: "POS-01", name: "Kasir depan", connected: true, seen: "aktif baru saja", appVersion: "2.0", stationNames: ["Kasir", "Bar"], printers: [{ name: "Bawaan", state: "ok", detail: null }] },
          { id: "b", code: "POS-02", name: "Dapur", connected: false, seen: "aktif 3 jam lalu", appVersion: null, stationNames: [], printers: [{ name: "LAN", state: "paper_out", detail: null }] },
        ],
        counts: { connectedDevices: 1, readyPrinters: 1, problemPrinters: 0 },
      }),
    );
    const text = host.textContent!;
    expect(text).toContain("1 perangkat terhubung dari 2 perangkat");
    expect(text).toContain("Station: Kasir, Bar");
    expect(text).toContain("ID a");
    expect(text).toContain("POS-01");
    expect(text).toContain("belum memegang station");
    expect(text).toContain("Tidak terhubung");
    expect(text).toContain("Kertas habis");
  });
});

describe("staff reset link button", () => {
  const linkAction = vi.fn(async () => ({ saved: 1, link: { path: "/admin/reset/tok", email: "rina@contoh.com", expiresAt: "2026-11-08T12:00:00.000Z" } }));
  const render = (action: Parameters<typeof StaffResetLink>[0]["action"]) => show(createElement(StaffResetLink, { action, membershipId: "ms2", name: "Rina" }));
  const ask = async () => {
    await act(async () => {
      (host.querySelector("button") as HTMLButtonElement).click();
    });
  };
  const press = async () => {
    await ask();
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
  };

  beforeEach(() => linkAction.mockClear());

  it("names the button as in the design and says the 10-per-hour allowance and that nothing is sent", () => {
    render(linkAction);
    expect(host.querySelector("button")?.textContent).toBe("Atur ulang kata sandi");
    expect(host.textContent).toContain("Servana tidak mengirim apa pun");
    expect(host.textContent).toContain("10 tautan per jam");
    expect(host.querySelector("button")?.getAttribute("aria-describedby")).toBeTruthy();
  });

  it("asks first, and Batal makes no link", async () => {
    render(linkAction);
    await ask();
    expect(host.querySelector('[role="group"]')?.textContent).toContain("Atur ulang kata sandi Rina?");
    expect(host.querySelector('[role="group"]')?.textContent).toContain("tautannya tidak disimpan di log");
    const cancel = [...host.querySelectorAll("button")].find((b) => b.textContent === "Batal") as HTMLButtonElement;
    await act(async () => cancel.click());
    expect(linkAction).not.toHaveBeenCalled();
    expect(host.querySelector('[role="group"]')).toBeNull();
  });

  it("shows the link once with a copy button, and no WhatsApp button", async () => {
    render(linkAction);
    await press();
    expect(linkAction).toHaveBeenCalledTimes(1);
    const input = host.querySelector(".studio-invite-link input") as HTMLInputElement;
    expect(input.value).toBe(`${window.location.origin}/admin/reset/tok`);
    expect(input.getAttribute("aria-label")).toBe("Tautan atur ulang kata sandi Rina");
    expect(host.querySelector(".studio-invite-link")?.textContent).toContain("Tampil sekali ini saja");
    expect(host.textContent).toContain("Salin");
    expect(host.querySelector('a[href*="wa.me"]')).toBeNull();
  });

  it("shows the refusal next to the button", async () => {
    render(async () => ({ error: "Terlalu banyak link ganti password dalam satu jam. Coba lagi nanti." }));
    await press();
    expect(host.querySelector(".admin-error")?.textContent).toContain("Terlalu banyak link");
    expect(host.querySelector(".studio-invite-link")).toBeNull();
  });
});
