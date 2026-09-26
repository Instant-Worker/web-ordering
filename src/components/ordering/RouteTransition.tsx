"use client";

import { useCallback, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { motionDuration, prefersReducedMotion } from "@/lib/motion";
import { useOrder } from "./OrderProvider";

// The curtain covers the screen for `fast`, then lifts over `slow` once the next page is in.
const LEAVE_MS = motionDuration.fast;
const ENTER_MS = motionDuration.slow;

export function useMotionRouter() {
  const router = useRouter();

  const push = useCallback((href: string) => {
    if (prefersReducedMotion()) return router.push(href);
    document.documentElement.dataset.routeTransition = "leaving";
    window.setTimeout(() => router.push(href), LEAVE_MS);
  }, [router]);

  const back = useCallback(() => {
    if (prefersReducedMotion()) return router.back();
    document.documentElement.dataset.routeTransition = "leaving";
    window.setTimeout(() => router.back(), LEAVE_MS);
  }, [router]);

  return { push, back };
}

export function RouteTransition() {
  const pathname = usePathname();
  const { tenant } = useOrder();
  const initial = (tenant.shortName || tenant.name).trim().charAt(0).toUpperCase() || "S";
  const markUrl = tenant.brand?.markUrl ?? tenant.brand?.logoUrl ?? null;

  useEffect(() => {
    if (prefersReducedMotion()) return;
    document.documentElement.dataset.routeTransition = "entering";
    const timeout = window.setTimeout(() => {
      delete document.documentElement.dataset.routeTransition;
    }, ENTER_MS);
    return () => window.clearTimeout(timeout);
  }, [pathname]);

  return (
    <span className="route-curtain" aria-hidden="true">
      <span className="route-curtain__rule" />
      <span className="route-curtain__mark">
        {/* eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image. */}
        {markUrl ? <img src={markUrl} alt="" /> : initial}
      </span>
    </span>
  );
}
