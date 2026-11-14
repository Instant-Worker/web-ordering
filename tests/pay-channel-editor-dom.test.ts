// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PayChannelEditor } from "@/components/admin/PayChannelEditor";

/** PAY-10b (#1275): Studio's channel list. Naik/Turun reorder, the last active channel stays on, unavailable channels cannot be switched on. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("server-only", () => ({}));

let root: Root | null = null;
let host: HTMLElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});

const noop = async () => ({});
async function mount(enabled: ("qris" | "pay_at_counter")[]) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const channels = (["qris", "pay_at_counter", "virtual_account", "ewallet", "card"] as const).map((channel) => ({ channel, enabled: (enabled as string[]).includes(channel) }));
  await act(async () =>
    root!.render(createElement(PayChannelEditor, { saveAction: noop, copyAction: noop, storeId: "s1", storeName: "Nostro Tebet", channels, available: ["qris", "pay_at_counter"], otherStores: [{ id: "s2", name: "Nostro Kemang" }] })),
  );
}
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const saved = () => (JSON.parse(host.querySelector<HTMLInputElement>('input[name="list"]')!.value) as { channel: string; enabled: boolean }[]);
const click = (el: HTMLElement) => act(async () => el.click());

describe("PayChannelEditor", () => {
  it("moves a channel down with Turun and sends the new order", async () => {
    await mount(["qris", "pay_at_counter"]);
    await click(button("Turunkan QRIS"));
    expect(saved().map((c) => c.channel).slice(0, 2)).toEqual(["pay_at_counter", "qris"]);
    expect(host.querySelector('[aria-label="Pratinjau layar tamu"] li strong')?.textContent).toBe("Bayar di kasir");
  });

  it("keeps Bayar di kasir (CASHAC) on: its switch is locked and the list always sends it on", async () => {
    await mount(["pay_at_counter"]);
    const switches = [...host.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    const cashac = switches[1];
    expect(cashac.disabled).toBe(true);
    expect(cashac.checked).toBe(true);
    expect(host.textContent).toContain("Selalu aktif");
    expect(saved().find((c) => c.channel === "pay_at_counter")!.enabled).toBe(true);
  });

  it("lets QRIS be switched off and on again", async () => {
    await mount(["qris", "pay_at_counter"]);
    const qris = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    await click(qris);
    expect(saved().find((c) => c.channel === "qris")!.enabled).toBe(false);
    await click(qris);
    expect(saved().find((c) => c.channel === "qris")!.enabled).toBe(true);
  });

  it("shows channels that are not available as disabled and never sends them on", async () => {
    await mount(["qris", "pay_at_counter"]);
    const off = host.querySelector<HTMLInputElement>('input[aria-label="Kartu, belum tersedia"]')!;
    expect(off.disabled).toBe(true);
    expect(saved().filter((c) => c.enabled).map((c) => c.channel)).toEqual(["qris", "pay_at_counter"]);
    expect(host.textContent).toContain("Belum tersedia");
  });
});
