// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * #539 PR 2 (Hermes minor on #555, review 5594925444): the Pesan otomatis switches show *x* in bold,
 * as WhatsApp does, not as literal asterisks.
 */

vi.mock("@/app/admin/(app)/m/[merchant]/crm/automation-actions", () => ({ switchAutomationAction: vi.fn(), setAutomationSendByAction: vi.fn() }));
const { AutomationSwitches } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/AutomationSwitches");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function render(body: string) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(AutomationSwitches, {
        slug: "kedai",
        canSend: true,
        offChannels: [],
        switches: [{ trigger: "points_expiring", name: "Poin mau hangus", when: "7 hari sebelum poin hangus.", on: false, body, sendBy: "whatsapp", canChooseChannel: true }],
      }),
    );
  });
  return host.querySelector(".crm-auto-body")!;
}

describe("the text under each automatic message switch", () => {
  it("shows *x* bold, with each variable as its word", async () => {
    const p = await render("Halo Kak {{nama}}, *{{poin_hangus}} poin* Kakak di {{cabang}} hangus tanggal {{berlaku_sampai}}.");
    expect(p.textContent).toBe("Halo Kak [nama], [jumlah poin] poin Kakak di [nama cabang] hangus tanggal [tanggal].");
    expect(p.querySelector("strong")?.textContent).toBe("[jumlah poin] poin");
  });

  it("leaves a text without *x* plain", async () => {
    const p = await render("Halo Kak {{nama}}, makasih sudah pesan di {{cabang}}.");
    expect(p.querySelector("strong")).toBeNull();
    expect(p.textContent).toBe("Halo Kak [nama], makasih sudah pesan di [nama cabang].");
  });
});
