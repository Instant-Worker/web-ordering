"use client";

import { useEffect } from "react";
import { forgetStaff, identifyStaff, setTelemetryContext } from "@/lib/telemetry/browser";

/**
 * Ties Studio page views and clicks to the signed-in staff member (by user id only) and, inside a
 * merchant's pages, to that merchant. Renders nothing.
 */
export function StudioTelemetry({
  userId,
  role = null,
  merchantId = null,
  merchantSlug = null,
}: {
  userId: string;
  role?: string | null;
  merchantId?: string | null;
  merchantSlug?: string | null;
}) {
  useEffect(() => {
    identifyStaff(userId, role);
    setTelemetryContext({ service: "studio", merchantId, merchantSlug });
  }, [userId, role, merchantId, merchantSlug]);
  return null;
}

/** On the sign-in page: whoever used this browser before is no longer the one here. */
export function StudioSignedOut() {
  useEffect(() => forgetStaff(), []);
  return null;
}
