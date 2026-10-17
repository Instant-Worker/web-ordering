import Image from "next/image";
import type { MenuItem } from "@/types/ordering";

export function PreviewArtwork({
  menuItem,
  variant = "compact",
  playAnimation = false,
  illustrativeLabel,
  priority = false,
}: {
  menuItem: MenuItem;
  variant?: "compact" | "row" | "feature" | "hero";
  playAnimation?: boolean;
  /** Shown on generated pictures so guests can tell them from merchant photos. */
  illustrativeLabel?: string;
  priority?: boolean;
}) {
  const animated = playAnimation && Boolean(menuItem.animatedImageSrc);
  const imageSrc = animated ? menuItem.animatedImageSrc! : menuItem.imageSrc;
  const sizes = {
    compact: "66px",
    row: "104px",
    feature: "220px",
    hero: "(max-width: 620px) 100vw, 620px",
  }[variant];

  return (
    <span className={`preview-artwork preview-artwork--${variant}`}>
      <Image
        src={imageSrc}
        alt={variant === "hero" || variant === "feature" ? menuItem.imageAlt : ""}
        fill
        priority={priority}
        // A photo staff just picked in Studio is a blob: URL the image optimiser cannot fetch.
        unoptimized={animated || imageSrc.startsWith("blob:")}
        sizes={sizes}
      />
      {illustrativeLabel && menuItem.imageSource === "GENERATED" ? (
        <span className="preview-artwork__label">{illustrativeLabel}</span>
      ) : null}
    </span>
  );
}
