"use client";

import { FlaskConical } from "lucide-react";
import { usePathname } from "next/navigation";
import { useOrder } from "./OrderProvider";

/**
 * Shown on every guest page while Studio's "Coba" pass is in use (ADR-058), so a test is never mistaken
 * for a real order. Once the pass has ended it shows only where an order is placed: on an order's status
 * page the old cookie's "Mode uji sudah berakhir" would read as the answer about that order (#507).
 */
export function TestModeBanner() {
  const { tenant, copy } = useOrder();
  const pathname = usePathname();
  if (!tenant.testMode) return null;
  if (tenant.testMode === "ended" && /\/status\//.test(pathname ?? "")) return null;
  return (
    <div className="test-mode-banner" role="status" data-ended={tenant.testMode === "ended" || undefined}>
      <FlaskConical size={18} aria-hidden="true" />
      <p>{tenant.testMode === "on" ? copy.testModeOn : copy.testModeEnded}</p>
      {/* A plain link: the route clears the httpOnly cookie on the server. */}
      <a href={`/order/${encodeURIComponent(tenant.slug)}/uji?keluar=1`}>{copy.leaveTestMode}</a>
    </div>
  );
}
