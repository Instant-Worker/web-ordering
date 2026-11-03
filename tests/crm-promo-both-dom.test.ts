// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Kirim promo's third choice, "WhatsApp dan email" (#540, ADR-086): one promo on two channels, people counted
 * once with what each channel carries, both previews, and "both" sent to the server.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sendQuickPromo = vi.fn<(slug: string, form: Record<string, unknown>) => Promise<{ ok: true; campaignId: string; audience: number; tests: number }>>(async () => ({ ok: true, campaignId: "k", audience: 5, tests: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/promo-actions", () => ({ readPromoSentence: vi.fn(), sendQuickPromo }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  sendQuickPromo.mockClear();
});

const wa = [{ style: "santai", label: "Santai", body: "Halo {{nama}}, kabar dari {{cabang}}.", ready: true }];
const mail = [{ style: "santai", label: "Santai", body: "Halo {{nama}}, ada kabar dari {{cabang}}.", subject: "Kabar dari {{cabang}}", ready: true }];
const reach = (audience: number) => ({ audience, heldOut: 0, tests: 0, noConsent: 0, unconfirmed: 0 });
const screen = (over: Record<string, unknown> = {}) => ({
  groups: [
    { key: "everyone", label: "Semua", note: "", sampleName: "Rani", ...reach(4), styles: wa, email: { ...reach(2), styles: mail }, both: { audience: 5, heldOut: 0, tests: 0, whatsapp: 4, email: 2 } },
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
  ...over,
});

async function mount(props: Record<string, unknown>) {
  const { QuickPromo } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(QuickPromo, { slug: "nostro", programHref: "/p", screen: props as never })));
  const radio = (name: string, value: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!;
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  const click = (el: HTMLElement) => act(async () => el.click());
  return { host, radio, button, click };
}

describe("Kirim promo lewat WhatsApp dan email", () => {
  it("counts people once, says what each channel carries, shows both texts and sends 'both'", async () => {
    const { host, radio, button, click } = await mount(screen());
    // A labelled radio of its own, next to WhatsApp and Email.
    expect(radio("kanal", "both").parentElement!.textContent).toBe("WhatsApp dan email");
    await click(radio("kanal", "both"));
    expect(radio("kelompok", "everyone").parentElement!.textContent).toBe("Semua · 5");
    expect(host.textContent).toContain("Lewat WhatsApp 4 orang, lewat email 2 orang.");
    expect(host.textContent).toContain("Dihitung satu promo untuk batas promo.");
    expect(host.textContent).toContain("punya nomor atau email yang sudah dikonfirmasi");
    // Both texts, each under its channel; the email with its subject.
    expect(host.textContent).toContain("Lewat WhatsApp");
    expect(host.textContent).toContain("Lewat email");
    expect(host.textContent).toContain("Halo Rani, kabar dari Nostro Cafe.");
    expect(host.textContent).toContain("Subjek: Kabar dari Nostro Cafe");
    expect(host.textContent).toContain("Halo Rani, ada kabar dari Nostro Cafe.");
    // Both sets of send hours are said.
    expect(host.textContent).toContain("Promo email keluar pukul 09.00–20.00");

    await click(button("Kirim sekarang ke 5 orang")!);
    expect(sendQuickPromo.mock.calls[0][1]).toMatchObject({ group: "everyone", channel: "both", reward: { kind: "none" } });
  });

  it("is blocked, with the reason, while email cannot send: the promise of both is not kept by one", async () => {
    const off = "Promo email belum bisa dikirim: tautan berhenti langganan belum diatur. Hubungi tim Servana.";
    const { host, radio, button, click } = await mount(screen({ emailOff: off }));
    await click(radio("kanal", "both"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(off);
    expect(button("Kirim sekarang ke 5 orang")!.disabled).toBe(true);
  });

  it("shows a Kirim lagi of a both promo fixed as 'WhatsApp dan email'", async () => {
    const group = screen().groups[0];
    const again = { campaignId: "00000000-0000-4000-8000-000000000002", style: "santai", channel: "both", group };
    const { host, click, button } = await mount(screen({ again }));
    expect(host.querySelector('input[name="kanal"]')).toBeNull();
    expect(host.querySelector(".crm-promo-fixed")?.textContent).toBe("WhatsApp dan email");
    await click(button("Kirim sekarang ke 5 orang")!);
    expect(sendQuickPromo.mock.calls[0][1]).toMatchObject({ channel: "both", sourceCampaignId: again.campaignId });
  });
});
