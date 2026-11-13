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

  it("keeps the last active channel on and says why", async () => {
    await mount(["qris"]);
    const toggle = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    await click(toggle);
    expect(saved()[0].enabled).toBe(true);
    expect(host.textContent).toContain("Sisakan minimal satu cara bayar yang aktif.");
  });

  it("shows channels that are not available as disabled and never sends them on", async () => {
    await mount(["qris"]);
    const off = host.querySelector<HTMLInputElement>('input[aria-label="Kartu, belum tersedia"]')!;
    expect(off.disabled).toBe(true);
    expect(saved().filter((c) => c.enabled).map((c) => c.channel)).toEqual(["qris"]);
    expect(host.textContent).toContain("Belum tersedia");
  });
});
