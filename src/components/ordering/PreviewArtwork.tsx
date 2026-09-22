import Image from "next/image";
import type { MenuItem } from "@/types/ordering";

export function PreviewArtwork({
  menuItem,
  compact = false,
  playAnimation = false,
}: {
  menuItem: MenuItem;
  compact?: boolean;
  playAnimation?: boolean;
}) {
  const animated = playAnimation && Boolean(menuItem.animatedImageSrc);
  const imageSrc = animated ? menuItem.animatedImageSrc! : menuItem.imageSrc;

  return (
    <span
      className={`preview-artwork preview-artwork--${menuItem.animationVariant}${compact ? " preview-artwork--compact" : ""}${animated ? " preview-artwork--animated" : ""}`}
    >
      <Image
        src={imageSrc}
        alt={compact ? "" : menuItem.imageAlt}
        fill
        unoptimized={animated}
        sizes={compact ? "66px" : "(max-width: 374px) 100vw, (max-width: 620px) 50vw, 300px"}
      />
      {animated ? <span className="preview-artwork__motion" aria-hidden="true"><span /> Moving preview</span> : null}
      {menuItem.imageSource === "GENERATED" ? <span className="preview-artwork__label">Illustrative</span> : null}
    </span>
  );
}
