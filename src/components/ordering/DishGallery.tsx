"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { prefersReducedMotion } from "@/lib/motion";
import type { MenuItem } from "@/types/ordering";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";

/**
 * The dish's photos as a row the guest swipes through, with a page indicator and no play or pause
 * button (ORD2-12b, Figcraft "Detail dish: galeri tanpa tombol jeda"). An animated photo moves by
 * itself only while its slide is on screen, and stops (PreviewArtwork). The cover comes first.
 */
export function DishGallery({ item }: { item: MenuItem }) {
  const { copy } = useOrder();
  const images = item.images ?? [];
  const track = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const [loaded, setLoaded] = useState<ReadonlySet<number>>(new Set());
  const [broken, setBroken] = useState<ReadonlySet<number>>(new Set());
  const many = images.length > 1;

  function goTo(index: number) {
    const node = track.current;
    if (!node) return;
    const next = Math.min(Math.max(index, 0), images.length - 1);
    node.scrollTo({ left: next * node.clientWidth, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: images.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    goTo(target);
  }

  return (
    <div className="dish-gallery" role="group" aria-roledescription="carousel" aria-label={copy.galleryLabel(item.name)}>
      <div
        ref={track}
        className="dish-gallery__track"
        // The row scrolls sideways, so a keyboard needs a stop of its own to move it.
        tabIndex={many ? 0 : undefined}
        onKeyDown={many ? onKeyDown : undefined}
        onScroll={many ? (event) => setCurrent(Math.round(event.currentTarget.scrollLeft / event.currentTarget.clientWidth)) : undefined}
      >
        {images.map((image, index) => (
          <div
            key={`${index}:${image.still}`}
            className="dish-gallery__slide"
            role="group"
            aria-roledescription="slide"
            aria-label={many ? copy.gallerySlide(index + 1, images.length) : undefined}
            data-loading={!loaded.has(index) && !broken.has(index)}
          >
            {broken.has(index) ? (
              <span className="dish-gallery__failed" role="img" aria-label={`${image.alt}. ${copy.galleryError}`}>
                {copy.galleryError}
              </span>
            ) : (
              <PreviewArtwork
                menuItem={item}
                image={image}
                variant="hero"
                playAnimation
                illustrativeLabel={copy.illustrative}
                priority={index === 0}
                onStillLoad={() => setLoaded((set) => new Set(set).add(index))}
                onStillError={() => setBroken((set) => new Set(set).add(index))}
              />
            )}
          </div>
        ))}
      </div>
      {many ? (
        <>
          <div className="dish-gallery__dots" aria-hidden="true">
            {images.map((image, index) => (
              <span key={`${index}:${image.still}`} className={index === current ? "dish-gallery__dot dish-gallery__dot--active" : "dish-gallery__dot"} />
            ))}
          </div>
          <p className="sr-only" role="status">
            {copy.gallerySlide(current + 1, images.length)}
          </p>
        </>
      ) : null}
    </div>
  );
}
