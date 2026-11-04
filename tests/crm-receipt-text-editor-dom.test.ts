// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StyleTextEditor, type EditorResult, type EditorText } from "@/app/admin/(app)/m/[merchant]/crm/_ui/StyleTextEditor";

/*
 * The "Struk digital" card in Studio › Kirim pesan › Isi pesan (#592, QA Q-2, Q-3, Q-4): its help line,
 * a saved old text that is not sent, and a refused subject marked on the Subjek field.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEFAULT = "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.";
const SUBJECT = "Struk pesanan {{no_pesanan}} dari {{cabang}}";
const HELP = "Struk hanya untuk info pesanan, jangan isi promo.";
const NOT_SENT = "Teks ini tidak dikirim karena berisi promo atau link.";

const SAVED_AT = "2026-10-21T10:00:00.000Z";

function channelSubject(channel: string | undefined) {
  return channel === "email" ? SUBJECT : null;
}

function text(overrides: Partial<EditorText> = {}): EditorText {
  return {
    key: "receipt.order.santai",
    channel: "whatsapp",
    subject: channelSubject(overrides.channel),
    body: DEFAULT,
    defaultSubject: channelSubject(overrides.channel),
    defaultBody: DEFAULT,
    edited: false,
    updatedAt: SAVED_AT,
    ...overrides,
  };
}

const sample = {
  values: { nama: "Rani", cabang: "Nostro Cafe" },
  rewardWhatsApp: "Gunakan kode *K7PQ* untuk potongan Rp10.000, berlaku sampai 31 Oktober 2026",
  rewardEmail: "Gunakan kode K7PQ untuk potongan Rp10.000, berlaku sampai 31 Oktober 2026",
  receipt: { orderNo: "A-012", branch: "Nostro Cafe", lines: [{ name: "Contoh menu 1", qty: 1, lineTotal: 40_000, depth: 0 }], subtotal: 40_000, discount: 0, total: 40_000, link: "https://contoh.example/order/nostro/s/CONTOH123" },
  code: "K7PQ",
  summary: "Potongan Rp10.000",
  orderUrl: "https://contoh.example/pesan",
  place: null,
  footer: { identity: ["Nostro Cafe"], reason: "Anda menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.", unsubscribePage: "https://contoh.example/berhenti" },
  accountFooter: { identity: ["Nostro Cafe"], reason: "Email ini dikirim karena Anda pelanggan Nostro Cafe.", unsubscribePage: null },
};
const brand = { name: "Nostro Cafe", logoUrl: null, primary: "#b44e2b", primaryText: "#9a3f20", instagram: null, tiktok: null, whatsapp: null, websiteUrl: null, mapsUrl: null };

let root: Root | null = null;
let host: HTMLElement;
const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

async function render(texts: EditorText[], save = vi.fn(), reset = vi.fn(), canEdit = true, draftKey?: string, more: Record<string, unknown> = {}) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(StyleTextEditor, {
        texts,
        systemTexts: [{ id: "otp", label: "Kode verifikasi", body: "*482913* adalah kode verifikasi.", note: "Teks ini sama untuk semua merchant." }],
        canEdit,
        brand,
        sample,
        save,
        reset,
        delay: 10,
        draftKey,
        ...more,
      }),
    );
  });
  return { save, reset };
}

const area = () => host.querySelector<HTMLTextAreaElement>("textarea");
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name);

async function type(value: string, caret?: number) {
  const el = area()!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(el, value);
    if (caret !== undefined) el.setSelectionRange(caret, caret);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});

async function typeSubject(value: string) {
  const el = host.querySelector<HTMLInputElement>("input[id$='subject'], input[maxlength='150']")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return el;
}

const both = (overrides: Partial<EditorText> = {}) => [text(overrides), text({ ...overrides, channel: "email", subject: overrides.subject ?? SUBJECT })];

describe("the Struk digital card (#592)", () => {
  it("asks for no promo on the struk's card, and only there (Q-4)", async () => {
    await render(both());
    expect(host.textContent).toContain(HELP);
    await act(async () => root?.unmount());
    host.remove();
    await render([{ ...text(), key: "promo.birthday.santai", body: "Selamat ulang tahun, Kak {{nama}}! {{hadiah}}.", defaultBody: "Selamat ulang tahun, Kak {{nama}}! {{hadiah}}." }]);
    expect(host.textContent).not.toContain(HELP);
  });

  it("marks a saved text that is not sent because it carries a link or a voucher, and not a clean one (Q-2)", async () => {
    await render(both({ body: `${DEFAULT} Promo di bit.ly/promo10`, edited: true }));
    expect(host.textContent).toContain(NOT_SENT);
    await act(async () => root?.unmount());
    host.remove();
    await render(both({ body: `${DEFAULT} Sampai jumpa lagi.`, edited: true }));
    expect(host.textContent).not.toContain(NOT_SENT);
  });

  it("marks the Subjek field when the subject is refused, and only then (Q-3)", async () => {
    const save = vi.fn(async (): Promise<EditorResult> => ({ text: text({ channel: "email" }) }));
    await render(both(), save);
    await act(async () => button("Email")!.click());
    const subject = await typeSubject("Struk {{no_pesanan}}, promo di bit.ly/x");
    expect(subject.getAttribute("aria-invalid")).toBe("true");
    expect(area()!.getAttribute("aria-invalid")).toBeNull();
    expect(host.textContent).toContain("Struk tidak boleh berisi promo atau link.");
    await wait(30);
    expect(save).not.toHaveBeenCalled();
    await typeSubject("Struk pesanan {{no_pesanan}}");
    expect(subject.getAttribute("aria-invalid")).toBeNull();
  });

  it("refuses a link in the body as the server does, however it is written (Q-1)", async () => {
    const save = vi.fn();
    await render(both(), save);
    await type(`${DEFAULT} Cek h t t p s ://x ya.`);
    expect(area()!.getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain("Struk tidak boleh berisi promo atau link.");
    await wait(30);
    expect(save).not.toHaveBeenCalled();
  });
});
