// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * "Balas pesan tamu di WhatsApp" in Studio (ADR-091, #745 part c): a switch with a name a screen reader
 * can read, the line that says what guests can send (no word that gets no answer yet), a flip that
 * reaches the action, and an error that is announced.
 */

const setWaRepliesAction = vi.hoisted(() => vi.fn());
vi.mock("@/app/admin/(app)/m/[merchant]/crm/wa-replies-actions", () => ({ setWaRepliesAction }));
const { WaRepliesSwitch } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/WaRepliesSwitch");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  setWaRepliesAction.mockReset();
});

async function render(props: { on: boolean; canEdit: boolean }) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(WaRepliesSwitch, { slug: "kedai", ...props }));
  });
  return host;
}

describe("the switch for guest keywords", () => {
  it("is a named switch with the line under it", async () => {
    const host = await render({ on: true, canEdit: true });
    const input = host.querySelector<HTMLInputElement>("input[role=switch]")!;
    expect(input.checked).toBe(true);
    expect(host.querySelector("label")?.textContent).toContain("Balas pesan tamu di WhatsApp");
    expect(host.textContent).toContain("Tamu bisa kirim POIN, VOUCHER, BANTUAN ke WhatsApp Servana.");
    // Part d adds TUKAR to this line when it works.
    expect(host.textContent).not.toContain("TUKAR");
  });

  it("sends the flip to the action and shows its error as an alert", async () => {
    setWaRepliesAction.mockResolvedValue({ ok: false, error: "Akun Anda tidak punya izin untuk perubahan ini." });
    const host = await render({ on: false, canEdit: true });
    await act(async () => host.querySelector<HTMLInputElement>("input[role=switch]")!.click());
    expect(setWaRepliesAction).toHaveBeenCalledWith("kedai", true);
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Akun Anda tidak punya izin untuk perubahan ini.");
  });

  it("cannot be flipped by someone who may not send", async () => {
    const host = await render({ on: false, canEdit: false });
    expect(host.querySelector<HTMLInputElement>("input[role=switch]")!.disabled).toBe(true);
  });
});
