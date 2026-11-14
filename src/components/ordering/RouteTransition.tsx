"use client";

import { useCallback, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { motionV2, prefersReducedMotion } from "@/lib/motion";

// The screen fades out for `quick`, then the next page fades in over the same time.
const FADE_MS = motionV2.quick;

export function useMotionRouter() {
  const router = useRouter();

  const push = useCallback((href: string) => {
    if (prefersReducedMotion()) return router.push(href);
    document.documentElement.dataset.routeTransition = "leaving";
    window.setTimeout(() => router.push(href), FADE_MS);
  }, [router]);

  const replace = useCallback((href: string) => router.replace(href), [router]);

  const back = useCallback(() => {
    if (prefersReducedMotion()) return router.back();
    document.documentElement.dataset.routeTransition = "leaving";
    window.setTimeout(() => router.back(), FADE_MS);
  }, [router]);

  return { push, replace, back };
}

export function RouteTransition() {
  const pathname = usePathname();

  useEffect(() => {
    if (prefersReducedMotion()) return;
    document.documentElement.dataset.routeTransition = "entering";
    const timeout = window.setTimeout(() => {
      delete document.documentElement.dataset.routeTransition;
    }, FADE_MS);
    return () => window.clearTimeout(timeout);
  }, [pathname]);

  return null;
}
