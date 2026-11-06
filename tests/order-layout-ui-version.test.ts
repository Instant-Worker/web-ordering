import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

/* One fact, one writer: the layout hands the UI version to the context (JS) and to data-order-ui (CSS) from the same value. */

const state = vi.hoisted(() => ({ uiVersion: "v2" as "classic" | "v2" }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/server/order/page-data", () => ({
  getOrderPage: async () => ({
    tenant: { theme: {}, brand: undefined },
    menu: {},
    menus: {},
    entry: {},
    ordering: {},
    uiVersion: state.uiVersion,
  }),
}));

const { default: TenantOrderLayout } = await import("@/app/order/[tenantSlug]/(order)/layout");

describe("order layout UI version", () => {
  for (const version of ["classic", "v2"] as const) {
    it(`gives the context and the data-order-ui attribute the same value (${version})`, async () => {
      state.uiVersion = version;
      const provider = (await TenantOrderLayout({ children: null, params: Promise.resolve({ tenantSlug: "nostro-cafe" }) })) as ReactElement<{
        uiVersion: string;
        children: ReactElement<{ "data-order-ui": string }>;
      }>;
      expect(isValidElement(provider.props.children)).toBe(true);
      expect(provider.props.uiVersion).toBe(version);
      expect(provider.props.children.props["data-order-ui"]).toBe(provider.props.uiVersion);
    });
  }
});
