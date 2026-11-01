// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/actions", () => ({ eraseCustomerAction: vi.fn() }));
const { ErasePanel } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/ErasePanel");

// PM CRM, 29 Oct: the Hapus link on Pelanggan uji lands on the erase section, open ("?hapus=1"), not on a closed <details>.
describe("the erase section on a customer's page", () => {
  const html = (open: boolean) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(createElement(ErasePanel, { slug: "kedai", customerId: "c1", unit: "poin", open }));
    return host.querySelector("details")!;
  };

  it("is open when the owner came from a Hapus link, with the form inside", () => {
    const details = html(true);
    expect(details.open).toBe(true);
    expect(details.querySelector("#hapus-data input[name=confirm]")).not.toBeNull();
  });

  it("stays closed otherwise", () => {
    expect(html(false).open).toBe(false);
  });
});
