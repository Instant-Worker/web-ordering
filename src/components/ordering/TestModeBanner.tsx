"use client";

import { FlaskConical } from "lucide-react";
import { useOrder } from "./OrderProvider";

/** Shown on every guest page while Studio's "Coba" pass is in use (ADR-058), so a test is never mistaken for a real order. */
export function TestModeBanner() {
  const { tenant, copy } = useOrder();
  if (!tenant.testMode) return null;
  return (
    <div className="test-mode-banner" role="status" data-ended={tenant.testMode === "ended" || undefined}>
      <FlaskConical size={18} aria-hidden="true" />
      <p>{tenant.testMode === "on" ? copy.testModeOn : copy.testModeEnded}</p>
      {/* A plain link: the route clears the httpOnly cookie on the server. */}
      <a href={`/order/${encodeURIComponent(tenant.slug)}/uji?keluar=1`}>{copy.leaveTestMode}</a>
    </div>
  );
}
