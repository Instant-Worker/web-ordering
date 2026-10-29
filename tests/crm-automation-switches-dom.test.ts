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

type Switch = Parameters<typeof AutomationSwitches>[0]["switches"][number];
const SWITCH: Switch = {
  trigger: "points_expiring",
  name: "Poin mau hangus",
  when: "7 hari sebelum poin hangus.",
  on: false,
  body: "",
  email: null,
  sendBy: "whatsapp",
  canChooseChannel: true,
};

async function renderSwitch(s: Partial<Switch>, emailPaused = false) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(AutomationSwitches, { slug: "kedai", canSend: true, offChannels: [], emailPaused, switches: [{ ...SWITCH, ...s }] }));
  });
  return host;
}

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
        switches: [{ trigger: "points_expiring", name: "Poin mau hangus", when: "7 hari sebelum poin hangus.", on: false, body, email: null, sendBy: "whatsapp", canChooseChannel: true }],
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

/*
 * #540 on #685 (coordinator, PM CRM): the text under a switch is what the guest gets on its channel, one
 * honest help line sits under "Kirim lewat", and a text of the owner's own says why it has no chips.
 */
describe("the channel of each automatic message switch", () => {
  const wa = "Halo Kak {{nama}}, poin Kakak mau hangus.";
  const email = { subject: "Poin Kakak di {{cabang}}", body: "Halo Kak {{nama}}, ini kabar poin lewat email." };
  const bodies = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".crm-auto-body")].map((b) => [b.dataset.channel, b.textContent]);
  const help = (host: HTMLElement) => host.querySelector(".crm-auto-channel p")?.textContent ?? null;

  it("shows the WhatsApp text alone, with a help line true to what is sent (PM CRM, 29 Oct)", async () => {
    const host = await renderSwitch({ body: wa, email, sendBy: "whatsapp" });
    expect(bodies(host)).toEqual([["whatsapp", "Halo Kak [nama], poin Kakak mau hangus."]]);
    // An account message needs no promo consent on WhatsApp, only a number the guest confirmed.
    expect(help(host)).toBe("Dikirim hanya lewat WhatsApp ke nomor yang sudah dikonfirmasi pelanggan.");
    const fieldset = host.querySelector("fieldset")!;
    expect(document.getElementById(fieldset.getAttribute("aria-describedby")!)?.textContent).toBe(help(host));
    act(() => root?.unmount());
    expect(help(await renderSwitch({ trigger: "inactive", body: wa, email, sendBy: "whatsapp" }))).toBe("Dikirim hanya lewat WhatsApp ke pelanggan yang setuju promo WhatsApp.");
  });

  it("says 'setuju menerima email' for an account message and 'setuju promo' for a promo", async () => {
    for (const trigger of ["first_order", "points_expiring", "tier_upgraded"] as const) {
      expect(help(await renderSwitch({ trigger, body: wa, email, sendBy: "email" })), trigger).toBe("Hanya pelanggan yang sudah konfirmasi email dan setuju menerima email.");
      act(() => root?.unmount());
    }
    for (const trigger of ["birthday", "inactive"] as const) {
      expect(help(await renderSwitch({ trigger, body: wa, email, sendBy: "email" })), trigger).toBe("Hanya pelanggan yang sudah konfirmasi email dan setuju promo.");
      act(() => root?.unmount());
    }
  });

  it("shows the email's subject and text under Email, with the line on who gets it", async () => {
    const host = await renderSwitch({ body: wa, email, sendBy: "email" });
    expect(bodies(host)).toEqual([["email", "Subjek: Poin Kakak di [nama cabang]Halo Kak [nama], ini kabar poin lewat email."]]);
    expect(help(host)).toBe("Hanya pelanggan yang sudah konfirmasi email dan setuju menerima email.");
    const fieldset = host.querySelector("fieldset")!;
    expect(document.getElementById(fieldset.getAttribute("aria-describedby")!)?.textContent).toBe(help(host));
  });

  it("shows both texts under their channel's name for WhatsApp, lalu email, with the line on when email goes", async () => {
    const host = await renderSwitch({ body: wa, email, sendBy: "whatsapp_then_email" });
    expect(bodies(host)).toEqual([
      ["whatsapp", "Lewat WhatsAppHalo Kak [nama], poin Kakak mau hangus."],
      ["email", "Kalau lewat emailSubjek: Poin Kakak di [nama cabang]Halo Kak [nama], ini kabar poin lewat email."],
    ]);
    expect(help(host)).toBe("Email hanya dikirim kalau WhatsApp tidak bisa menjangkau pelanggan.");
  });

  it("says why a text of the owner's own has no chips, naming its one channel", async () => {
    const onWa = await renderSwitch({ body: wa, email: null, sendBy: "whatsapp", canChooseChannel: false });
    expect(onWa.querySelector("fieldset")).toBeNull();
    expect(onWa.querySelector(".crm-auto-note")?.textContent).toBe("Teks ini buatan Anda dan hanya ada di WhatsApp. Pilih gaya bawaan kalau mau lewat email.");
    act(() => root?.unmount());
    const onEmail = await renderSwitch({ body: email.body, email, sendBy: "email", canChooseChannel: false });
    expect(onEmail.querySelector(".crm-auto-note")?.textContent).toBe("Teks ini buatan Anda dan hanya ada di email. Pilih gaya bawaan kalau mau lewat WhatsApp.");
    expect(bodies(onEmail).map(([c]) => c)).toEqual(["email"]);
  });
});

// PM CRM on #685 (QA note of smoke-685): Pesan otomatis says when its emails wait for the #678 pause.
describe("the email pause on Pesan otomatis", () => {
  const PAUSED = "Email otomatis sedang dijeda: terlalu banyak email gagal. Pesan yang belum terkirim tidak hilang.";
  const status = (host: HTMLElement) => host.querySelector('[role="status"]')?.textContent ?? null;

  it("says it in one status line while a switch that is on may send email", async () => {
    expect(status(await renderSwitch({ on: true, sendBy: "whatsapp_then_email" }, true))).toBe(PAUSED);
    act(() => root?.unmount());
    expect(status(await renderSwitch({ on: true, sendBy: "email" }, true))).toBe(PAUSED);
  });

  it("says nothing when email is not paused, or no switch that is on sends email", async () => {
    expect(status(await renderSwitch({ on: true, sendBy: "email" }, false))).toBeNull();
    act(() => root?.unmount());
    expect(status(await renderSwitch({ on: true, sendBy: "whatsapp" }, true))).toBeNull();
    act(() => root?.unmount());
    expect(status(await renderSwitch({ on: false, sendBy: "email" }, true))).toBeNull();
  });
});
