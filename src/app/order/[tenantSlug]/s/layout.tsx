import { defaultTheme } from "@/server/order/menu";

/**
 * The short-link pages (#690) sit outside the ordering layout: no menu load, no cart, no banners, only
 * the neutral colours, so a link that cannot be opened costs one cheap page.
 */
export default function ShortLinkLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const style = {
    "--tenant-primary": defaultTheme.primary,
    "--tenant-primary-strong": defaultTheme.primaryStrong,
    "--tenant-accent": defaultTheme.accent,
    "--tenant-canvas": defaultTheme.canvas,
    "--tenant-surface": defaultTheme.surface,
    "--tenant-ink": defaultTheme.ink,
    "--tenant-muted-ink": defaultTheme.mutedInk,
  } as React.CSSProperties;
  return (
    <div className="tenant-canvas" style={style}>
      <main className="app-shell">{children}</main>
    </div>
  );
}
