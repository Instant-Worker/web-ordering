// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { default: ShortLinkLayout } = await import("@/app/order/[tenantSlug]/s/layout");
const { default: ShortLinkUnknownPage } = await import("@/app/order/[tenantSlug]/s/page");

/*
 * The page a short link that cannot be opened lands on (#690, Hermes m3 and n1 on #694): one sentence,
 * a way to the menu, and none of the ordering page around it.
 */
describe("the short link's cannot-open page", () => {
  it("says the link cannot be opened, as a status, with a link to the merchant's menu", async () => {
    const page = await ShortLinkUnknownPage({ params: Promise.resolve({ tenantSlug: "kedai-qa-satu" }) });
    const html = renderToStaticMarkup(ShortLinkLayout({ children: page }));
    const doc = new DOMParser().parseFromString(html, "text/html");
    const status = doc.querySelector('[role="status"]')!;
    expect(status.querySelector("h1")!.textContent).toBe("Tautan ini tidak bisa dibuka");
    expect(status.querySelector("p")!.textContent).toBe("Tautannya mungkin salah ketik atau sudah tidak berlaku. Kalau Anda perlu struk, minta ke kasir.");
    const menu = status.querySelector("a")!;
    expect(menu.textContent).toBe("Lihat menu");
    expect(menu.getAttribute("href")).toBe("/order/kedai-qa-satu");
    // Only the neutral shell: no cart, banner, toast or loyalty sheet from the ordering layout.
    expect(doc.querySelectorAll("a, button")).toHaveLength(1);
    expect(doc.querySelector("main.app-shell")).not.toBeNull();
  });

  it("is not under the ordering layout, which loads the whole menu", async () => {
    const { existsSync } = await import("node:fs");
    expect(existsSync("src/app/order/[tenantSlug]/layout.tsx")).toBe(false);
    expect(existsSync("src/app/order/[tenantSlug]/(order)/layout.tsx")).toBe(true);
  });
});
