"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { prefersReducedMotion } from "@/lib/motion";

/**
 * Sections marked `data-reveal` rise into place the first time they scroll into view. Content is
 * visible without JavaScript and with reduced motion: only this script hides it, by setting
 * `data-reveal-ready` on the site wrapper, and it shows anything already on screen straight away.
 */
export function Reveal() {
  const pathname = usePathname();

  useEffect(() => {
    const site = document.querySelector<HTMLElement>(".site");
    if (!site || prefersReducedMotion() || !("IntersectionObserver" in window)) return;
    const targets = Array.from(site.querySelectorAll<HTMLElement>("[data-reveal]:not(.is-revealed)"));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-revealed");
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
    );
    targets.forEach((target) => observer.observe(target));
    site.dataset.revealReady = "";
    return () => observer.disconnect();
  }, [pathname]);

  return null;
}
