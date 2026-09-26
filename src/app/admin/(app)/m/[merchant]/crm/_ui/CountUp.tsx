"use client";

import { useEffect, useRef } from "react";
import { formatIdr } from "@/lib/ordering/cart";

const formatters = {
  number: new Intl.NumberFormat("id-ID"),
  rupiah: { format: (value: number) => formatIdr(Math.round(value)) },
  percent: new Intl.NumberFormat("id-ID", { style: "percent", maximumFractionDigits: 0 }),
};

/**
 * A number that counts up to its value when it first appears, so a KPI reads as "this much" rather
 * than just appearing. The server renders the final value; the count only runs in the browser, on
 * the visible copy, and not at all for reduced-motion viewers. Screen readers read the final value.
 */
export function CountUp({ value, format = "number", duration = 900 }: { value: number; format?: keyof typeof formatters; duration?: number }) {
  const shown = useRef<HTMLSpanElement>(null);
  const formatter = formatters[format];

  useEffect(() => {
    const el = shown.current;
    if (!el || value === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const start = performance.now();
    const tick = (time: number) => {
      const t = Math.min(1, (time - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = formatter.format(format === "percent" ? value * eased : Math.round(value * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      el.textContent = formatter.format(value);
    };
  }, [value, format, duration, formatter]);

  return (
    <>
      <span ref={shown} aria-hidden="true">
        {formatter.format(value)}
      </span>
      <span className="admin-visually-hidden">{formatter.format(value)}</span>
    </>
  );
}
