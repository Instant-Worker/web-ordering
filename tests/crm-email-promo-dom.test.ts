// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NONE_BEFORE_END_NO_VOUCHER } from "@/lib/crm/promo-spread";

/*
 * Kirim promo's channel (#605, PM CRM option A): WhatsApp or Email, the group and reward kept when it
 * changes, each channel's own count, and "Atau kirim lewat email." under WhatsApp's daily limit.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sendQuickPromo = vi.fn<(slug: string, form: Record<string, unknown>) => Promise<{ ok: true; campaignId: string; audience: number; tests: number }>>(async () => ({ ok: true, campaignId: "k", audience: 4, tests: 0 }));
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
const mail = [{ style: "santai", label: "Santai", body: "Halo {{nama}}, kabar dari {{cabang}}.", subject: "Kabar dari {{cabang}}", ready: true }];
const reach = (audience: number, unconfirmed = 0) => ({ audience, heldOut: 0, tests: 0, noConsent: 0, unconfirmed });
const screen = (over: Record<string, unknown> = {}) => ({
  groups: [
    { key: "lapsed", label: "Lama tidak datang", note: "", sampleName: "Rani", ...reach(5), styles: wa, email: { ...reach(2), styles: mail } },
    { key: "everyone", label: "Semua", note: "", sampleName: "Rani", ...reach(9), styles: wa, email: { ...reach(4, 12), styles: mail } },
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
  // The number's queue fills the promo's whole life: nobody gets it by WhatsApp before it ends.
  sendWindow: { from: "09.00", to: "20.00", limitToday: 0, capacity: [], backlog: 900 },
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

describe("Kirim promo's channel (#605)", () => {
  it("offers email when WhatsApp's limit cannot carry the promo, and keeps the group when switching", async () => {
    const { host, radio, button, click } = await mount(screen());
    expect(radio("kanal", "whatsapp").checked).toBe(true);
    await click(radio("kelompok", "everyone"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(NONE_BEFORE_END_NO_VOUCHER);

    await click(button("Atau kirim lewat email.")!);
    expect(radio("kanal", "email").checked).toBe(true);
    expect(radio("kelompok", "everyone").checked, "the group is kept").toBe(true);
    // Each chip counts email's own reach; the daily limit does not apply to email.
    expect(radio("kelompok", "everyone").parentElement!.textContent).toBe("Semua · 4");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Atau kirim lewat email.")).toBeUndefined();
    expect(host.textContent).toContain("Subjek: Kabar dari Nostro Cafe");
    expect(host.textContent).toContain("Promo email keluar pukul 09.00–20.00 waktu cabang pelanggan");
    expect(host.textContent).toContain("punya email yang sudah dikonfirmasi");
    // Who has an email but never confirmed it is said apart, and nothing on the screen emails them to confirm (PM CRM on #673).
    expect(host.textContent).toContain("12 pelanggan punya email tapi belum dikonfirmasi, tidak dikirimi.");
    expect([...host.querySelectorAll("button, a")].map((el) => el.textContent ?? "").filter((text) => /konfirmasi/i.test(text))).toEqual([]);

    await click(button("Kirim sekarang ke 4 orang")!);
    expect(sendQuickPromo).toHaveBeenCalledTimes(1);
    expect(sendQuickPromo.mock.calls[0][1]).toMatchObject({ group: "everyone", channel: "email", reward: { kind: "none" } });

    // And back: still the same group, WhatsApp's own count.
    await act(async () => root!.unmount());
    const second = await mount(screen());
    await second.click(second.radio("kelompok", "everyone"));
    await second.click(second.radio("kanal", "email"));
    await second.click(second.radio("kanal", "whatsapp"));
    expect(second.radio("kelompok", "everyone").checked).toBe(true);
    expect(second.radio("kelompok", "everyone").parentElement!.textContent).toBe("Semua · 9");
  });

  it("says why email cannot send, and offers no switch to it", async () => {
    const off = "Promo email belum bisa dikirim: tautan berhenti langganan belum diatur. Hubungi tim Servana.";
    const { host, radio, button, click } = await mount(screen({ emailOff: off }));
    expect(button("Atau kirim lewat email.")).toBeUndefined();
    await click(radio("kanal", "email"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(off);
    expect(button("Kirim sekarang ke 2 orang")!.disabled).toBe(true);
  });

  it("sends a Kirim lagi by its source's channel, shown fixed", async () => {
    const again = { campaignId: "00000000-0000-4000-8000-000000000002", style: "santai", channel: "email", group: screen().groups[1] };
    const { host, click, button } = await mount(screen({ again }));
    expect(host.querySelector('input[name="kanal"]')).toBeNull();
    expect(host.querySelector(".crm-promo-fixed")?.textContent).toBe("Email");
    await click(button("Kirim sekarang ke 4 orang")!);
    expect(sendQuickPromo.mock.calls[0][1]).toMatchObject({ channel: "email", sourceCampaignId: again.campaignId });
  });
});

describe("Kirim promo's email preview shows the subject that goes out (#676)", () => {
  const withSubject = (subject: string, cabang = "Nostro Cafe") =>
    screen({
      sample: { nama: "Rani", cabang },
      groups: [
        { key: "everyone", label: "Semua", note: "", sampleName: "Rani", ...reach(9), styles: wa, email: { ...reach(4), styles: [{ ...mail[0], subject }] } },
      ],
    });

  it("shows the replacement and says why, when the saved subject names a reward", async () => {
    const { host, radio, click } = await mount(withSubject("Gratis kopi buat {{nama}}"));
    await click(radio("kanal", "email"));
    expect(host.textContent).toContain("Subjek: Kabar dari Nostro Cafe");
    expect(host.textContent).not.toContain("Gratis kopi");
    // The branch name is marked as a filled variable, as in a clean subject (Hermes on #680).
    expect(host.querySelector("strong mark")?.textContent).toBe("Nostro Cafe");
    const note = host.querySelector('[role="note"]');
    expect(note?.textContent).toContain("Subjek tersimpan menyebut 'gratis'");
    // The branch in the name is the sample's: each guest's own last branch is used at send.
    expect(note?.textContent).toContain("mengikuti cabang terakhir tiap pelanggan");
  });

  it("names every word of a saved subject in the note (PM CRM, 29 Oct)", async () => {
    const { host, radio, click } = await mount(withSubject("Diskon gratis buat {{nama}}"));
    await click(radio("kanal", "email"));
    expect(host.querySelector('[role="note"]')?.textContent).toContain("Subjek tersimpan menyebut 'diskon' dan 'gratis', jadi");
    expect(host.querySelector('[role="note"]')?.textContent).toContain("Ganti kata-kata itu di Isi pesan.");
  });

  it("shows the plain subject when the sender's name names a reward too", async () => {
    const { host, radio, click } = await mount(withSubject("Kabar dari {{cabang}}", "Toko Diskon Jaya"));
    await click(radio("kanal", "email"));
    expect(host.textContent).toContain("Subjek: Kabar terbaru untuk Anda");
    expect(host.textContent).toContain("Nama pengirim menyebut 'diskon'");
  });

  it("shows a clean subject as it is, without a note, and WhatsApp has no subject", async () => {
    const { host, radio, click } = await mount(withSubject("Kabar dari {{cabang}}"));
    expect(host.textContent).not.toContain("Subjek");
    await click(radio("kanal", "email"));
    expect(host.textContent).toContain("Subjek: Kabar dari Nostro Cafe");
    expect(host.textContent).not.toContain("Subjek tersimpan menyebut");
  });
});

// PM CRM, 29 Oct: a group with nobody named falls back to "Kak", and "Halo Kak {{nama}}" must not read "Kak Kak".
describe("Kirim promo's preview greets a group with no name once", () => {
  it("reads 'Halo Kak,' on email and WhatsApp, and 'Halo Kak Rani' with a name", async () => {
    const nameless = screen({ sample: { nama: "Kak", cabang: "Nostro Cafe" } });
    const greeting = { style: "santai", label: "Santai", body: "Halo Kak {{nama}}, kabar dari {{cabang}}.", subject: "Kabar dari {{cabang}}", ready: true };
    const groups = (name: string | null) => [{ key: "everyone", label: "Semua", note: "", sampleName: name, ...reach(9), styles: [greeting], email: { ...reach(4), styles: [greeting] } }];
    const first = await mount({ ...nameless, groups: groups(null) });
    expect(first.host.querySelector(".crm-sheet-bubble")?.textContent).toBe("Halo Kak, kabar dari Nostro Cafe.");
    await first.click(first.radio("kanal", "email"));
    expect(first.host.querySelector(".crm-sheet-bubble")?.textContent).toContain("Halo Kak, kabar dari Nostro Cafe.");
    expect(first.host.textContent).not.toContain("Kak Kak");
    await act(async () => root!.unmount());
    const named = await mount({ ...nameless, groups: groups("Rani") });
    expect(named.host.querySelector(".crm-sheet-bubble")?.textContent).toBe("Halo Kak Rani, kabar dari Nostro Cafe.");
  });
});
