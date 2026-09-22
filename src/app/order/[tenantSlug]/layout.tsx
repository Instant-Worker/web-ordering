import { notFound } from "next/navigation";
import { OrderProvider } from "@/components/ordering/OrderProvider";
import { OrderToast } from "@/components/ordering/OrderToast";
import { RouteTransition } from "@/components/ordering/RouteTransition";
import { getTenantBySlug, getTenantStaticParams } from "@/lib/tenancy/config";

export function generateStaticParams() {
  return getTenantStaticParams();
}

export default async function TenantOrderLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ tenantSlug: string }>;
}>) {
  const { tenantSlug } = await params;
  const tenant = getTenantBySlug(tenantSlug);

  if (!tenant) {
    notFound();
  }

  const themeStyle = {
    "--tenant-primary": tenant.theme.primary,
    "--tenant-primary-strong": tenant.theme.primaryStrong,
    "--tenant-accent": tenant.theme.accent,
    "--tenant-canvas": tenant.theme.canvas,
    "--tenant-surface": tenant.theme.surface,
    "--tenant-ink": tenant.theme.ink,
    "--tenant-muted-ink": tenant.theme.mutedInk,
  } as React.CSSProperties;

  return (
    <OrderProvider tenant={tenant}>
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
