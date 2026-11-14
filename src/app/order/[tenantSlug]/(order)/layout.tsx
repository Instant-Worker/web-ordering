import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import "@/app/checkout-v2.css";
import "@/app/checkout-redesign.css";
import "@/app/history-v2.css";
import "@/app/pay-wait.css";
import { DataNotice } from "@/components/ordering/DataNotice";
import { LoyaltySheet } from "@/components/ordering/LoyaltySheet";
import { OrderProvider } from "@/components/ordering/OrderProvider";
import { OrderToast } from "@/components/ordering/OrderToast";
import { RouteTransition } from "@/components/ordering/RouteTransition";
import { TestModeBanner } from "@/components/ordering/TestModeBanner";
import { getOrderPage } from "@/server/order/page-data";

type LayoutParams = { params: Promise<{ tenantSlug: string }> };

export async function generateMetadata({ params }: LayoutParams): Promise<Metadata> {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);
  if (!page) return {};
  // Without a tagline the page names the merchant rather than falling back to Servana's own text.
  return {
    title: page.tenant.name,
    description: page.tenant.brand?.tagline ?? `Menu dan pemesanan ${page.tenant.name}.`,
    manifest: `/order/${encodeURIComponent(tenantSlug)}/manifest.webmanifest`,
  };
}

/** The browser bar takes the merchant's colour on phones that tint it. */
export async function generateViewport({ params }: LayoutParams): Promise<Viewport> {
  const page = await getOrderPage((await params).tenantSlug);
  if (!page) return {};
  return { themeColor: page.tenant.brand?.cssVars["--brand-primary"] ?? page.tenant.theme.primary };
}

export default async function TenantOrderLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ tenantSlug: string }>;
}>) {
  const { tenantSlug } = await params;
  const page = await getOrderPage(tenantSlug);

  if (!page) {
    notFound();
  }
  const { tenant, menu, menus, entry, ordering } = page;

  const themeStyle = {
    "--tenant-primary": tenant.theme.primary,
    "--tenant-primary-strong": tenant.theme.primaryStrong,
    "--tenant-accent": tenant.theme.accent,
    "--tenant-canvas": tenant.theme.canvas,
    "--tenant-surface": tenant.theme.surface,
    "--tenant-ink": tenant.theme.ink,
    "--tenant-muted-ink": tenant.theme.mutedInk,
    // The shared brand contract (ADR-023); --tenant-* above already follow the brand colours.
    ...tenant.brand?.cssVars,
  } as React.CSSProperties;

  return (
    <OrderProvider tenant={tenant} menu={menu} menus={menus} entry={entry} ordering={ordering}>
      <div className="tenant-canvas" style={themeStyle}>
        <main className="app-shell">
          <TestModeBanner />
          <RouteTransition />
          {children}
          <OrderToast />
          <LoyaltySheet />
          <DataNotice />
        </main>
      </div>
    </OrderProvider>
  );
}
