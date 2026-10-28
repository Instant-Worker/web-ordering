// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { EmptyCard } from "@/app/admin/(app)/m/[merchant]/crm/_ui/EmptyCard";

/*
 * #627: the empty promo card told a Manajer who may only read to "Kirim promo ke satu kelompok
 * pelanggan", an action they cannot take. The Vouchers and Kartu gosok pages had the same card.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function render(canAct: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(EmptyCard, { title: "Belum ada promo", invite: "Kirim promo ke satu kelompok pelanggan.", canAct }));
  });
  return host.querySelector(".crm-empty")!;
}

describe("the empty list card", () => {
  it("invites the owner to act", async () => {
    const card = await render(true);
    expect(card.textContent).toBe("Belum ada promoKirim promo ke satu kelompok pelanggan.");
  });

  it("gives a read-only manager the title alone", async () => {
    const card = await render(false);
    expect(card.textContent).toBe("Belum ada promo");
    expect(card.querySelector("span")).toBeNull();
  });
});

describe("the pages that show it", () => {
  const CRM = "src/app/admin/(app)/m/[merchant]/crm";
  it.each([
    ["messages/page.tsx", "canSend"],
    ["vouchers/page.tsx", "canWrite"],
    ["win-campaigns/page.tsx", "canWrite"],
  ])("%s ties the invitation to the permission to act (%s)", (file, can) => {
    const page = readFileSync(`${CRM}/${file}`, "utf8");
    expect(page).toMatch(new RegExp(`<EmptyCard[\\s\\S]{0,400}canAct=\\{${can}\\}`));
    // The invitation is not written out by hand again.
    expect(page).not.toMatch(/crm-card crm-empty/);
  });

  it("Ringkasan's 'Mulai program' link needs crm.write and no branch scope (#627)", () => {
    const page = readFileSync(`${CRM}/page.tsx`, "utf8");
    expect(page).toMatch(/const canStartProgram = hasPermission\(access, "crm\.write"\) && !storeScope;/);
    expect(page).toMatch(/\{canStartProgram && \(\s*<Link href=\{`\$\{base\}\/program`\}/);
  });
});
