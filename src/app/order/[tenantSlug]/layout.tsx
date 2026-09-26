import { notFound } from "next/navigation";
import { OrderProvider } from "@/components/ordering/OrderProvider";
import { OrderToast } from "@/components/ordering/OrderToast";
import { RouteTransition } from "@/components/ordering/RouteTransition";
import { getOrderPage } from "@/server/order/page-data";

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
  const { tenant, menu, entry } = page;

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
    <OrderProvider tenant={tenant} menu={menu} entry={entry}>
      <div className="tenant-canvas" style={themeStyle}>
        <main className="app-shell">
          <RouteTransition />
          {children}
          <OrderToast />
        </main>
      </div>
    </OrderProvider>
  );
}
