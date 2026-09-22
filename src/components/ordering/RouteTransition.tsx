"use client";

import { useCallback, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useMotionRouter() {
  const router = useRouter();

  const push = useCallback((href: string) => {
    if (reducedMotion()) return router.push(href);
    document.documentElement.dataset.routeTransition = "leaving";
    window.setTimeout(() => router.push(href), 180);
  }, [router]);

  const back = useCallback(() => {
    if (reducedMotion()) return router.back();
    document.documentElement.dataset.routeTransition = "leaving";
    window.setTimeout(() => router.back(), 180);
  }, [router]);

  return { push, back };
}

export function RouteTransition() {
  const pathname = usePathname();

  useEffect(() => {
    if (reducedMotion()) return;
    document.documentElement.dataset.routeTransition = "entering";
    const timeout = window.setTimeout(() => {
      delete document.documentElement.dataset.routeTransition;
    }, 480);
    return () => window.clearTimeout(timeout);
  }, [pathname]);

  return (
    <span className="route-curtain" aria-hidden="true">
      <span className="route-curtain__rule" />
      <span className="route-curtain__mark">N</span>
    </span>
  );
}
