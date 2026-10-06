"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CirclePause, CirclePlay } from "lucide-react";
import { autoAdvancing, carouselLive } from "@/lib/banners/carousel";
import { resolveBannerTarget } from "@/lib/banners/link";
import { prefersReducedMotion } from "@/lib/motion";
import type { GuestBanner, MenuItem, MenuSnapshot } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

/** How long a slide stays before the next one; a reading pause, not an animation, so it is no motion token. */
const DWELL_MS = 6000;

function useReducedMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(query.matches);
    const frame = window.requestAnimationFrame(sync);
    query.addEventListener("change", sync);
    return () => {
      window.cancelAnimationFrame(frame);
      query.removeEventListener("change", sync);
    };
  }, []);
  return reduced;
}

interface Props {
  banners: GuestBanner[];
  menu: MenuSnapshot;
  /** Category ids that have a section on this menu, so a banner can scroll to it. */
  categoryIds: Set<string>;
  onOpenDish: (menuItem: MenuItem) => void;
  onOpenCategory: (categoryId: string) => void;
}

/**
 * The store's running promo banners at the top of the menu. Guests swipe the scroll-snapped track or
 * pick a dot; it moves on by itself only while nobody is pointing at it, touching it, focused in it or
 * asking for less motion, and the guest can pause it. A banner linked to a dish or category on this menu opens it.
 */
export function BannerCarousel({ banners, menu, categoryIds, onOpenDish, onOpenCategory }: Props) {
  const { copy } = useOrder();
  const trackRef = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [paused, setPaused] = useState(false);
  const [touching, setTouching] = useState(false);
  const reducedMotion = useReducedMotion();
  const count = banners.length;
  const rotates = count > 1 && !reducedMotion;
  // One value drives both the timer and the live region, so they cannot disagree.
  const advancing = autoAdvancing(count, reducedMotion, { paused, hovered, focused, touching });

  const goTo = useCallback((next: number) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollTo({ left: next * track.clientWidth, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, []);

  useEffect(() => {
    if (!advancing) return;
    const timer = window.setTimeout(() => goTo((index + 1) % count), DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [advancing, index, count, goTo]);

  if (!count) return null;

  return (
    <section
      className="banner-carousel"
      aria-roledescription="carousel"
      aria-label={copy.bannersLabel}
      onPointerEnter={(event) => event.pointerType === "mouse" && setHovered(true)}
      onPointerLeave={(event) => event.pointerType === "mouse" && setHovered(false)}
      // A finger holds the slide for the whole swipe. Touch events keep firing once the browser takes the
      // gesture over as a scroll (which cancels the pointer), so they set and clear the hold for touch.
      onTouchStart={() => setTouching(true)}
      onTouchEnd={() => setTouching(false)}
      onTouchCancel={() => setTouching(false)}
      onPointerDown={(event) => event.pointerType === "pen" && setTouching(true)}
      onPointerUp={(event) => event.pointerType === "pen" && setTouching(false)}
      onPointerCancel={(event) => event.pointerType === "pen" && setTouching(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div
        className="banner-carousel__track"
        ref={trackRef}
        // Announce a slide change only when the guest made it, not every few seconds.
        aria-live={carouselLive(advancing)}
        onScroll={(event) => {
          const track = event.currentTarget;
          const next = Math.round(track.scrollLeft / Math.max(track.clientWidth, 1));
          if (next !== index) setIndex(Math.min(Math.max(next, 0), count - 1));
        }}
      >
        {banners.map((banner, position) => {
          const target = resolveBannerTarget(banner, menu, categoryIds);
          const dish = target?.kind === "dish" ? target.menuItem : undefined;
          const category = target?.kind === "category" ? target.category : undefined;
          const image = (
            // eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image.
            <img
              src={banner.imageUrl}
              alt={dish || category ? "" : banner.name}
              loading={position === 0 ? "eager" : "lazy"}
              fetchPriority={position === 0 ? "high" : "auto"}
              decoding="async"
              draggable={false}
            />
          );
          return (
            <div
              className="banner-slide"
              key={banner.id}
              role="group"
              aria-roledescription="slide"
              aria-label={count > 1 ? copy.bannerSlide(position + 1, count) : banner.name}
            >
              {dish ? (
                <button type="button" className="banner-slide__open" onClick={() => onOpenDish(dish)} aria-label={copy.bannerOpen(banner.name, dish.name)}>
                  {image}
                </button>
              ) : category ? (
                <button
                  type="button"
                  className="banner-slide__open"
                  onClick={() => onOpenCategory(category.id)}
                  aria-label={copy.bannerOpen(banner.name, category.name)}
                >
                  {image}
                </button>
              ) : (
                <div className="banner-slide__frame">{image}</div>
              )}
            </div>
          );
        })}
      </div>
      {count > 1 ? (
        <div className="banner-carousel__controls">
          <div className="banner-carousel__dots">
            {banners.map((banner, position) => (
              <button
                key={banner.id}
                type="button"
                className="banner-carousel__dot"
                aria-label={copy.bannerDot(position + 1, banner.name)}
                aria-current={position === index ? "true" : undefined}
                onClick={() => goTo(position)}
              />
            ))}
          </div>
          {rotates ? (
            <button
              type="button"
              className="banner-carousel__pause"
              onClick={() => setPaused((value) => !value)}
              aria-label={paused ? copy.playBanners : copy.pauseBanners}
            >
              {paused ? <CirclePlay size={16} strokeWidth={1.75} aria-hidden="true" /> : <CirclePause size={16} strokeWidth={1.75} aria-hidden="true" />}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
