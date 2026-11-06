// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * #737 and #756 on screen: the suggestion sheet and the campaign form get "WhatsApp dan email" (ADR-093), and
 * Kirim promo no longer previews an email nobody will get when the email count is 0.
 */
import { BOTH_CHANNELS_NOTE } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const readySendState = vi.fn(async (): Promise<{ ok: true; state: string; recipients: number }> => ({ ok: true, state: "waiting", recipients: 0 }));
const sendReadySuggestion = vi.fn<(slug: string, input: Record<string, unknown>) => Promise<{ ok: true; campaignId: string; audience: number }>>(async () => ({ ok: true, campaignId: "k", audience: 3 }));
vi.mock("server-only", () => ({}));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/suggestion-actions", () => ({
  sendReadySuggestion,
  switchOnReminder: vi.fn(),
  readySendState,
  cancelReadySend: vi.fn(),
}));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/promo-actions", () => ({ readPromoSentence: vi.fn(), sendQuickPromo: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  sendReadySuggestion.mockClear();
});

async function render(node: () => Promise<React.ReactElement> | React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const element = await node();
  await act(async () => root!.render(element));
  const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text));
  const radio = (label: string) => [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((r) => r.parentElement?.textContent?.trim() === label)!;
  const click = (el: HTMLElement) => act(async () => el.click());
  return { host, button, radio, click };
}

// ---------------------------------------------------------------- Kirim promo (#756)

const wa = [{ style: "santai", label: "Santai", body: "Halo {{nama}}, kabar dari {{cabang}}.", ready: true }];
const mail = [{ style: "santai", label: "Santai", body: "Halo {{nama}}, ada kabar dari {{cabang}}.", subject: "Kabar dari {{cabang}}", ready: true }];
const reach = (audience: number) => ({ audience, heldOut: 0, tests: 0, noConsent: 0, unconfirmed: 0 });
const promoScreen = (both: { whatsapp: number; email: number }) => ({
  groups: [
    { key: "everyone", label: "Semua", note: "", sampleName: "Rani", ...reach(both.whatsapp), styles: wa, email: { ...reach(both.email), styles: mail }, both: { audience: Math.max(both.whatsapp, both.email), heldOut: 0, tests: 0, ...both } },
  ],
  dishes: [],
  suggested: { amount: 10_000, minSpend: 30_000, validDays: 14, expiresAt: "2026-11-30T00:00:00.000Z" },
  programLabel: "Poin & hadiah",
  noVoucherEndsAt: "2026-11-04T00:00:00.000Z",
  capDays: 7,
  holdoutPercent: 10,
  sample: { nama: "Rani", cabang: "Nostro Cafe" },
  whatsAppReady: true,
  emailOff: null,
  emailHours: { from: "09.00", to: "20.00" },
  sendWindow: null,
  canReward: false,
  canRecordConsent: true,
  creationKey: "promo-kunci-uji-0001",
  holdoutSeed: "00000000-0000-4000-8000-000000000001",
  again: null,
  againRefusal: null,
});

async function promo(both: { whatsapp: number; email: number }) {
  const { QuickPromo } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo");
  const r = await render(() => createElement(QuickPromo, { slug: "nostro", programHref: "/p", screen: promoScreen(both) as never }));
  await r.click(r.radio("WhatsApp dan email"));
  return r;
}

describe("Kirim promo lewat WhatsApp dan email, pratinjau per kanal (#756)", () => {
  it("shows no email preview or subject while nobody gets the email, and says so; the send stays on for WhatsApp", async () => {
    const { host, button } = await promo({ whatsapp: 1, email: 0 });
    expect(host.textContent).toContain("Lewat WhatsApp 1 orang, lewat email 0 orang.");
    expect(host.textContent).toContain("Halo Rani, kabar dari Nostro Cafe.");
    expect(host.textContent).toContain("Tidak ada penerima email.");
    expect(host.textContent).not.toContain("Subjek:");
    expect(host.textContent).not.toContain("Halo Rani, ada kabar dari Nostro Cafe.");
    expect(button("Kirim sekarang ke 1 orang")!.disabled).toBe(false);
  });

  it("says the same of WhatsApp when only email reaches anyone, and shows the email", async () => {
    const { host } = await promo({ whatsapp: 0, email: 2 });
    expect(host.textContent).toContain("Tidak ada penerima WhatsApp.");
    expect(host.textContent).not.toContain("Halo Rani, kabar dari Nostro Cafe.");
    expect(host.textContent).toContain("Subjek: Kabar dari Nostro Cafe");
    expect(host.textContent).not.toContain("Tidak ada penerima email.");
  });

  it("shows both previews, as before, when each channel has someone", async () => {
    const { host } = await promo({ whatsapp: 4, email: 2 });
    expect(host.textContent).toContain("Subjek: Kabar dari Nostro Cafe");
    expect(host.textContent).toContain("Halo Rani, kabar dari Nostro Cafe.");
    expect(host.textContent).not.toContain("Tidak ada penerima");
  });
});

// ---------------------------------------------------------------- the suggestion sheet (#737)

const parts = (text: string) => [{ text, filled: false }];
const sheetCards = (over: { both?: { audience: number; whatsapp: number; email: number } | null; bothOff?: string | null; email?: boolean } = {}) => ({
  cards: [
    {
      id: "00000000-0000-4000-8000-0000000000aa",
      kind: "promo" as const,
      tag: "Saran siap kirim",
      title: "2 pelanggan setia lama tidak datang",
      detail: "Voucher Rp10.000 sudah disiapkan.",
      button: "Kirim ajakan",
      sheet: {
        title: "Ajak kembali pelanggan setia",
        to: "2 pelanggan setia",
        toNote: "belum datang 30+ hari",
        reward: "Voucher Rp10.000",
        rewardNote: "belanja minimal Rp30.000, berlaku 14 hari",
        audience: 2,
        filterNote: "2 orang sudah disaring: setuju terima promo, punya nomor.",
        both: over.both === undefined ? { audience: 3, whatsapp: 2, email: 2 } : over.both,
        styles: [
          {
            key: "promo.lapsed.santai",
            label: "Santai",
            parts: parts("Halo Rani, WhatsApp."),
            ready: true,
            email: over.email === false ? null : { subject: parts("Kabar dari Nostro Cafe"), parts: parts("Halo Rani, email.") },
          },
        ],
      },
    },
  ],
  whatsAppReady: true,
  bothOff: over.bothOff ?? null,
  emailHours: { from: "09.00", to: "20.00" },
  feedbackHref: "/f",
});

async function sheet(data: ReturnType<typeof sheetCards>) {
  const proto = HTMLDialogElement.prototype as { showModal?: () => void; close?: () => void };
  proto.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  proto.close ??= function (this: HTMLDialogElement) { this.removeAttribute("open"); };
  const { ReadySuggestions } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/ReadySuggestions");
  const r = await render(() => createElement(ReadySuggestions, { slug: "nostro", data: data as never }));
  await r.click(r.button("Kirim ajakan")!);
  return r;
}

describe("saran harian lewat WhatsApp dan email", () => {
  it("sends by WhatsApp by default, as before", async () => {
    const { button, click } = await sheet(sheetCards());
    expect(document.body.textContent).not.toContain("Lewat email");
    await click(button("Kirim ke 2 orang")!);
    expect(sendReadySuggestion.mock.calls[0][1]).toMatchObject({ style: "santai", channel: "whatsapp" });
  });

  it("counts people once, shows both texts with the subject, and sends 'both'", async () => {
    const { button, radio, click } = await sheet(sheetCards());
    await click(radio("WhatsApp dan email"));
    const text = document.body.textContent!;
    expect(text).toContain("Lewat WhatsApp 2 orang, lewat email 2 orang.");
    expect(text).toContain(BOTH_CHANNELS_NOTE);
    expect(text).toContain("Halo Rani, WhatsApp.");
    expect(text).toContain("Subjek: Kabar dari Nostro Cafe");
    expect(text).toContain("Halo Rani, email.");
    await click(button("Kirim ke 3 orang")!);
    expect(sendReadySuggestion.mock.calls[0][1]).toMatchObject({ channel: "both" });
  });

  it("shows no email preview when nobody gets the email (#756), and no WhatsApp text when nobody gets that", async () => {
    const noEmail = await sheet(sheetCards({ both: { audience: 2, whatsapp: 2, email: 0 } }));
    await noEmail.click(noEmail.radio("WhatsApp dan email"));
    expect(document.body.textContent).toContain("Tidak ada penerima email.");
    expect(document.body.textContent).not.toContain("Subjek:");
    expect(document.body.textContent).not.toContain("Halo Rani, email.");
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    const noWhatsApp = await sheet(sheetCards({ both: { audience: 2, whatsapp: 0, email: 2 } }));
    await noWhatsApp.click(noWhatsApp.radio("WhatsApp dan email"));
    expect(document.body.textContent).toContain("Tidak ada penerima WhatsApp.");
    expect(document.body.textContent).not.toContain("Halo Rani, WhatsApp.");
  });

  it("is blocked, with the reason, while a channel cannot send; WhatsApp alone is still open", async () => {
    const off = "Promo email belum bisa dikirim: tautan berhenti langganan belum diatur. Hubungi tim Servana.";
    const { button, radio, click } = await sheet(sheetCards({ bothOff: off }));
    await click(radio("WhatsApp dan email"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(off);
    expect(button("Kirim ke 3 orang")!.disabled).toBe(true);
    await click(radio("WhatsApp"));
    expect(button("Kirim ke 2 orang")!.disabled).toBe(false);
  });

  it("offers no channel choice when both cannot be counted, and none for a style without an email text", async () => {
    const closed = await sheet(sheetCards({ both: null }));
    expect(document.body.textContent).not.toContain("Kirim lewat");
    expect(closed.button("Kirim ke 2 orang")!.disabled).toBe(false);
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    const bare = await sheet(sheetCards({ email: false }));
    await bare.click(bare.radio("WhatsApp dan email"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Gaya ini belum punya teks email. Pilih gaya lain.");
    expect(bare.button("Kirim ke 3 orang")!.disabled).toBe(true);
  });
});

// ---------------------------------------------------------------- the campaign form (#737)

describe("form kampanye lewat WhatsApp dan email", () => {
  const templates = [
    { id: "wa1", name: "Promo WA", channel: "whatsapp" },
    { id: "em1", name: "Promo email", channel: "email" },
  ];
  const change = (el: HTMLSelectElement, value: string) =>
    act(async () => {
      el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  async function form(off: string[] = []) {
    const { CampaignSendChoice } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/CampaignSendChoice");
    return render(() => createElement(CampaignSendChoice, { templates, offChannels: off }));
  }

  it("offers an email text only beside a WhatsApp text, says how guests are judged, and submits both ids", async () => {
    const { host } = await form();
    const extra = () => host.querySelector<HTMLSelectElement>('select[name="emailTemplateId"]');
    expect(extra()).not.toBeNull();
    expect(host.textContent).not.toContain("kode voucher yang sama");
    await change(extra()!, "em1");
    expect(host.textContent).toContain("yang setuju kedua kanal dapat dua pesan dengan kode voucher yang sama");
    expect(extra()!.value).toBe("em1");
    // An email text on its own is a one-channel promo: no second choice.
    await change(host.querySelector<HTMLSelectElement>('select[name="templateId"]')!, "em1");
    expect(extra()).toBeNull();
    expect(host.textContent).not.toContain("kode voucher yang sama");
  });

  it("turns off 'Sekarang' and 'Jadwalkan' while either channel cannot send, naming it; a draft is still open", async () => {
    const { host } = await form(["email"]);
    const now = host.querySelector<HTMLInputElement>('input[value="now"]')!;
    expect(now.disabled).toBe(false);
    await change(host.querySelector<HTMLSelectElement>('select[name="emailTemplateId"]')!, "em1");
    expect(now.disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[value="later"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[value="draft"]')!.disabled).toBe(false);
    expect(host.textContent).toContain("Email belum tersambung.");
  });
});

describe("saran harian: catatan setelah QA #768", () => {
  it("names the hours of the email when both is chosen (T5)", async () => {
    const { radio, click } = await sheet(sheetCards());
    expect(document.body.textContent).not.toContain("Promo email keluar pukul");
    await click(radio("WhatsApp dan email"));
    expect(document.body.textContent).toContain("Promo email keluar pukul 09.00–20.00");
  });

  it("says why 'Kirim lewat' is missing while a channel cannot send (T4)", async () => {
    const off = "Promo email belum bisa dikirim: tautan berhenti langganan belum diatur. Hubungi tim Servana.";
    await sheet(sheetCards({ both: null, bothOff: off }));
    expect(document.body.textContent).toContain(`Kirim lewat WhatsApp dan email belum tersedia. ${off}`);
    expect(document.body.textContent).not.toContain("Kirim lewat WhatsApp dan email belum tersedia. null");
  });

  it("gives the toast the channel sent (T1)", async () => {
    const { button, radio, click } = await sheet(sheetCards());
    await click(radio("WhatsApp dan email"));
    await click(button("Kirim ke 3 orang")!);
    // The sheet closes and the toast says it is sending, with its undo.
    expect(document.body.textContent).toContain("Batalkan");
    // Once the first message goes, the toast names both channels, not WhatsApp alone (T1).
    readySendState.mockResolvedValue({ ok: true, state: "sent", recipients: 3 });
    await act(async () => { await new Promise((r) => setTimeout(r, 2_700)); });
    expect(document.body.textContent).toContain("Mulai dikirim lewat WhatsApp dan email ke");
    readySendState.mockResolvedValue({ ok: true, state: "waiting", recipients: 0 });
  });

  it("keeps the toast when the only card goes (T2)", async () => {
    const { ReadySuggestions } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/ReadySuggestions");
    const { button, click } = await sheet(sheetCards());
    await click(button("Kirim ke 2 orang")!);
    expect(document.body.textContent).toContain("Batalkan");
    // The refresh empties the list (the card was the only one): the toast stays.
    await act(async () => root!.render(createElement(ReadySuggestions, { slug: "nostro", data: { ...sheetCards(), cards: [] } as never })));
    expect(document.body.textContent).toContain("Batalkan");
  });
});
