// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioNav } from "@/components/admin/StudioNav";
import type { StudioNavGroup } from "@/lib/studio/nav";

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/m/test/reports",
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const groups: StudioNavGroup[] = [
  {
    id: "today",
    label: "Hari ini",
    icon: "today",
    items: [
      { href: "/admin/m/test/home", label: "Ringkasan", icon: "home" },
      { href: "/admin/m/test/reports", label: "Laporan", icon: "reports" },
    ],
  },
  {
    id: "menu",
    label: "Menu",
    icon: "menu",
    items: [
      { href: "/admin/m/test/menu", label: "Daftar menu", icon: "menu" },
    ],
  },
];

describe("StudioNav sheet accessibility", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  function renderNav() {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(StudioNav, { 
      merchantName: "Test Merchant",
      logoUrl: null,
      roleName: "Owner",
      groups,
    })));
    return host;
  }

  it("dialog has aria-label that works when sheet is closed", () => {
    renderNav();
    
    // The dialog should exist (but be closed) with aria-label="Bagian"
    const dialog = document.querySelector("dialog");
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute("aria-label")).toBe("Bagian");
  });

  it("dialog aria-label matches opened group label", () => {
    const host = renderNav();
    
    // Open the "Hari ini" group sheet
    const todayButton = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
    expect(todayButton).toBeTruthy();
    act(() => todayButton?.click());
    
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute("aria-label")).toBe("Hari ini");
  });
});
