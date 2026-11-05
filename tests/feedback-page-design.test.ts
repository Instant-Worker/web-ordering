// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guestLabel } from "@/lib/crm/guest-label";
import { INVITE_UNSENT, NEEDS_ACTION, parseFeedbackQuery } from "@/server/feedback/feedback";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { ReviewInviteCard } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/ReviewInviteCard");

/*
 * Penilaian tamu against the design (#878, f2-ulasan-hp and f2-ulasan-desk): the Ulasan Google card first (a column on desktop),
 * a switch instead of a checkbox, a chip per branch, "Ajak siapa" as a segment, the invite as a bubble with "Kirim tes ke nomor uji",
 * chip filters, a "Tamu" and "Ajakan ulasan" list, and no number cards or spread.
 */

const LINK = "https://g.page/r/CQx7abc/review";
const TEMPLATE = "Halo Kak Rani, terima kasih sudah mampir ke {{cabang}}. Kalau berkenan, boleh bantu ulas kami di Google? {{link}}";
const STOP = "Balas BERHENTI kalau tidak mau terima promo lagi.";
const stores = [
  { id: "s1", name: "Tebet", link: LINK },
  { id: "s2", name: "Indy Bintaro", link: null },
];

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function render(over: Partial<Parameters<typeof ReviewInviteCard>[0]> = {}) {
  const action = vi.fn(async () => ({ saved: 1 }) as { saved?: number; error?: string; field?: string });
  const sendTest = vi.fn<(input: { storeId: string; nonce: string }) => Promise<{ sent?: string; error?: string }>>(async () => ({ sent: "Tes terkirim ke WhatsApp +62812." }));
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(createElement(ReviewInviteCard, { action, sendTest, enabled: true, audience: "all", stores, template: TEMPLATE, stopLine: STOP, sentThisMonth: 2, canEdit: true, ...over })),
  );
  return { action, sendTest };
}
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;

describe("the Ulasan Google card", () => {
  it("has a switch instead of a checkbox, and the count of invites sent this month beside it", async () => {
    await render();
    const toggle = document.querySelector<HTMLInputElement>("input[name=reviewInviteOn]")!;
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.checked).toBe(true);
    expect(toggle.closest("label")?.className).toContain("studio-switch");
    expect(document.querySelector(".feedback-review-count")?.textContent).toContain("2");
  });

  it("picks the branch by chip and keeps every branch's link in the form", async () => {
    await render();
    expect(button("Tebet").getAttribute("aria-pressed")).toBe("true");
    const links = [...document.querySelectorAll<HTMLInputElement>("input[name^='link:']")];
    expect(links.map((l) => l.name)).toEqual(["link:s1", "link:s2"]);
    expect(links[0]!.closest("label")!.hidden).toBe(false);
    expect(links[1]!.closest("label")!.hidden).toBe(true);
    await act(async () => button("Indy Bintaro").click());
    expect(button("Indy Bintaro").getAttribute("aria-pressed")).toBe("true");
    expect(links[0]!.closest("label")!.hidden).toBe(true);
    expect(links[1]!.closest("label")!.hidden).toBe(false);
    expect(links[0]!.value).toBe(LINK);
    expect(document.body.textContent).toContain("Link ulasan Google · Indy Bintaro");
  });

  it("asks \"Ajak siapa\" with a segment of two radios, not a select", async () => {
    await render();
    expect(document.querySelector("select")).toBeNull();
    const radios = [...document.querySelectorAll<HTMLInputElement>("input[type=radio][name=reviewAudience]")];
    expect(radios.map((r) => r.value)).toEqual(["satisfied", "all"]);
    expect(radios.find((r) => r.checked)?.value).toBe("all");
    expect(document.querySelector("fieldset legend")?.textContent).toBe("Ajak siapa");
  });

  it("shows the invite as a bubble for the picked branch, ending with the stop line", async () => {
    await render();
    const bubble = document.querySelector(".feedback-bubble")!;
    expect(bubble.textContent).toContain(`ke Tebet. Kalau berkenan, boleh bantu ulas kami di Google? ${LINK}`);
    expect(bubble.querySelector(".feedback-bubble-stop")?.textContent).toBe("Balas BERHENTI kalau tidak mau terima promo lagi.");
    await act(async () => button("Indy Bintaro").click());
    expect(document.querySelector(".feedback-bubble")!.textContent).toContain("ke Indy Bintaro.");
  });

  it("keeps the whole invite in the bubble and the stop line apart, even when the invite has blank lines of its own", async () => {
    await render({ template: "Halo Kak Rani,\n\nboleh bantu ulas {{cabang}}?\n\n{{link}}" });
    const bubble = document.querySelector(".feedback-bubble")!;
    expect(bubble.querySelector("p")!.textContent).toBe(`Halo Kak Rani,\n\nboleh bantu ulas Tebet?\n\n${LINK}`);
    expect(bubble.querySelector(".feedback-bubble-stop")?.textContent).toBe(STOP);
  });

  it("sends a test for the picked branch with one nonce per click, and says where it went", async () => {
    const { sendTest } = await render();
    await act(async () => button("Kirim tes ke nomor uji").click());
    expect(sendTest).toHaveBeenCalledTimes(1);
    expect(sendTest.mock.calls[0]![0]).toMatchObject({ storeId: "s1" });
    expect(sendTest.mock.calls[0]![0].nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(document.body.textContent).toContain("Tes terkirim ke WhatsApp +62812.");
    await act(async () => button("Kirim tes ke nomor uji").click());
    expect(sendTest.mock.calls[1]![0].nonce).not.toBe(sendTest.mock.calls[0]![0].nonce);
  });

  it("waits for a saved link before it sends a test", async () => {
    const { sendTest } = await render();
    await act(async () => button("Indy Bintaro").click());
    expect(button("Kirim tes ke nomor uji").disabled).toBe(true);
    expect(sendTest).not.toHaveBeenCalled();
  });

  it("saves when the switch or the segment is picked, and puts the switch back when the save is refused", async () => {
    vi.useFakeTimers();
    try {
      const { action } = await render({ enabled: false, audience: "satisfied" });
      action.mockResolvedValueOnce({ error: "Isi link ulasan Google satu cabang dulu, baru saklar bisa dinyalakan.", field: "reviewLink" });
      const toggle = document.querySelector<HTMLInputElement>("input[name=reviewInviteOn]")!;
      await act(async () => toggle.click());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(action).toHaveBeenCalledTimes(1);
      expect(document.querySelector("[role=alert]")?.textContent).toContain("Isi link ulasan Google satu cabang dulu");
      expect(toggle.checked).toBe(false);
      await act(async () => document.querySelector<HTMLInputElement>("input[value=all]")!.click());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(action).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is read-only for anyone but the owner", async () => {
    await render({ canEdit: false });
    expect(document.querySelector("fieldset.feedback-review-fields")!.hasAttribute("disabled")).toBe(true);
    expect(document.body.textContent).toContain("Hanya owner yang bisa mengubah pengaturan ini.");
  });
});

describe("the Penilaian tamu page", () => {
  const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/feedback/page.tsx", "utf8");

  it("puts the Ulasan Google card before the list, and drops the number cards, the spread and the select filters as the main filter", () => {
    expect(page.indexOf("<ReviewInviteCard")).toBeGreaterThan(-1);
    expect(page.indexOf("<ReviewInviteCard")).toBeLessThan(page.indexOf('<table className="feedback-table">'));
    expect(page).not.toContain("crm-kpi");
    expect(page).not.toContain("Sebaran nilai");
    expect(page).not.toContain("<Meters");
    expect(page).not.toContain('type="checkbox" name="reviewInviteOn"');
  });

  it("filters by the chips Semua, Perlu ditindak and Ajakan belum terkirim, and lists Tamu and Ajakan ulasan", () => {
    for (const label of ["Semua", "Perlu ditindak", "Ajakan belum terkirim"]) expect(page).toContain(`label: "${label}"`);
    expect(page).toContain('<th scope="col">Tamu</th>');
    expect(page).toContain('<th scope="col">Ajakan ulasan</th>');
  });

  it("keeps \"Semua\" in the address of the next page, or page 2 would open on Perlu ditindak", () => {
    expect(page).toMatch(/key === "rating" && value !== undefined/);
  });

  it("cuts the stop line off by what withStopLine adds, not by a paragraph break", () => {
    expect(page).toContain("withStopLine(inviteSample).slice(inviteSample.length).trim()");
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/ReviewInviteCard.tsx", "utf8")).not.toContain('split("\\n\\n")');
  });

  it("passes the field a CrmError names to the form, and matches no sentence", () => {
    const actions = readFileSync("src/app/admin/(app)/m/[merchant]/crm/actions.ts", "utf8");
    expect(actions).toContain("error instanceof CrmError && error.field");
    expect(actions).not.toContain("REVIEW_LINK_ERRORS");
    expect(actions).not.toMatch(/result\.error!?\.includes/);
  });

  it("styles the desktop layout as the card in a column beside the list", () => {
    const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
    expect(css).toMatch(/@media \(min-width: 1000px\) \{\s*\.feedback-page \{\s*grid-template-columns: minmax\(0, 1fr\) 360px;/);
  });
});

describe("the list filter and the guest's name", () => {
  const stores = new Set(["a"]);
  it("reads the chip \"Ajakan belum terkirim\" and nothing else under invite", () => {
    expect(parseFeedbackQuery({ rating: "", invite: INVITE_UNSENT }, stores)).toMatchObject({ filter: { invite: "unsent" }, values: { invite: "unsent", rating: "" } });
    expect(parseFeedbackQuery({ invite: "sent" }, stores).filter.invite).toBeNull();
    expect(parseFeedbackQuery({ rating: NEEDS_ACTION }, stores).filter.invite).toBeNull();
  });

  it("shows a guest as first name and the initial of the last, \"Tamu\" without a name", () => {
    expect(guestLabel("Rina Putri")).toBe("Rina P.");
    expect(guestLabel("  budi   santoso  wijaya ")).toBe("budi W.");
    expect(guestLabel("Sari")).toBe("Sari");
    expect(guestLabel("Édi Ñandu")).toBe("Édi Ñ.");
    expect(guestLabel("  ")).toBe("Tamu");
    expect(guestLabel(null)).toBe("Tamu");
  });
});
