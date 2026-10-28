// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/admin/(app)/m/[merchant]/crm/starter-actions", () => ({ applyStarter: vi.fn(), undoStarter: vi.fn() }));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/reward-actions", () => ({ addReward: vi.fn() }));
const { StarterPack } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/StarterPack");
const { PointsReward } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/PointsReward");

/*
 * #641: a read-only Manajer saw "Satu ketukan menyalakan..." and links named after actions they cannot
 * take ("Atur sendiri", "Atur level", "Atur voucher") on Ringkasan and Poin & hadiah.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const card = (canApply: boolean) => ({
  mode: "points",
  programLine: "Poin dihitung dari belanja.",
  rewardLine: "Hadiah pertama:",
  messagesLine: null,
  doneLine: "Dinyalakan.",
  waitLine: "",
  ownLine: "Atau atur aturannya sendiri.",
  choices: [{ id: "d1", name: "Kopi" }],
  dishes: [{ id: "d1", name: "Kopi" }],
  messagesWaiting: false,
  canApply,
  creationKey: "k",
});

async function render(canApply: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(StarterPack, { slug: "nostro-cafe", card: card(canApply), settingsHref: "#aturan-poin" }));
  });
  return host;
}

describe("the starter card", () => {
  it("invites someone who can act, with the tap and the link", async () => {
    const host = await render(true);
    expect(host.textContent).toContain("Satu ketukan menyalakan");
    expect(host.textContent).toContain("Atur sendiri");
    expect(host.querySelector("button.crm-starter-apply")).not.toBeNull();
  });

  it("gives a read-only manager the facts and the read-only note, no invitation and no action link", async () => {
    const host = await render(false);
    expect(host.textContent).not.toContain("Satu ketukan");
    expect(host.textContent).not.toContain("Atur sendiri");
    expect(host.textContent).not.toContain("Atau atur sendiri");
    expect(host.querySelector("a")?.textContent).toBe("Lihat pengaturan");
    expect(host.textContent).toContain("Hanya pemilik atau staf yang mengelola semua cabang yang bisa menyalakannya");
    expect(host.querySelector("button.crm-starter-apply")).toBeNull();
  });
});

describe("Tambah hadiah", () => {
  const reward = { choices: [{ id: "d1", name: "Kopi" }], dishes: [{ id: "d1", name: "Kopi" }], pointsCost: 50, validDays: 30, spendPerPoint: 1000 };
  const renderReward = async (canWrite: boolean) => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(PointsReward, { slug: "nostro-cafe", card: reward, vouchersHref: "/v", canWrite }));
    });
    return host;
  };
  it("shows the form with its save button to someone who can write", async () => {
    const host = await renderReward(true);
    expect(host.querySelector("button.crm-starter-apply")?.textContent).toBe("Tambah hadiah");
  });
  it("shows a read-only manager no form and no save button", async () => {
    const host = await renderReward(false);
    expect(host.querySelector("button")).toBeNull();
    expect(host.textContent).toBe("");
  });
});

// The two links sit in async server pages (session, permissions and a dozen queries), which cannot be
// rendered in happy-dom without mocking most of the server; the source check is what is cheap here. They
// stay for a read-only manager, who may open those pages, with a label that says what they will do.
describe("the links named after an action", () => {
  const CRM = "src/app/admin/(app)/m/[merchant]/crm";
  it("'Atur level' on Ringkasan reads 'Lihat level' without crm.write or with a branch scope", () => {
    expect(readFileSync(`${CRM}/page.tsx`, "utf8")).toContain('{canStartProgram ? "Atur level" : "Lihat level"}');
  });
  it("'Atur voucher' on Poin & hadiah reads 'Lihat voucher' without crm.write or with a branch scope", () => {
    expect(readFileSync(`${CRM}/program/page.tsx`, "utf8")).toContain('{canWrite ? "Atur voucher" : "Lihat voucher"}');
  });
  it("the reward form is given the permission", () => {
    expect(readFileSync(`${CRM}/program/page.tsx`, "utf8")).toContain("<PointsReward slug={slug} canWrite={canWrite}");
  });
});
