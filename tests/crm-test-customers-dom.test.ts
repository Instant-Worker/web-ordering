// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/actions", () => ({ addTestCustomerAction: vi.fn() }));
const { TestCustomers } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/TestCustomers");

// PM CRM, 29 Oct: each row names the channel and ends with a Hapus link; no stray separator when it has no address.
describe("the Pelanggan uji rows", () => {
  const row = (over: Record<string, unknown>) => {
    const customer = { id: "c1", name: "Penguji", phone: null, email: null, whatsappConsent: false, emailConsent: false, ...over };
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      createElement(TestCustomers, { slug: "kedai", customers: [customer], list: { phones: new Set(), emails: new Set(["qa@contoh.test"]) } as never }),
    );
    return host.querySelector("li")!;
  };

  it("names the channel and links Hapus, opening the erase section", () => {
    const li = row({ email: "qa@contoh.test", emailConsent: true });
    expect(li.textContent).toBe("Penguji · qa@contoh.test: menerima promo email · Hapus");
    expect(li.querySelector("a[aria-label='Hapus pelanggan uji Penguji']")?.getAttribute("href")).toBe("/admin/m/kedai/crm/customers/c1?hapus=1#hapus-data");
  });

  it("puts no dot before Hapus when there is no phone or email", () => {
    expect(row({}).textContent).toBe("Penguji Hapus");
  });
});
