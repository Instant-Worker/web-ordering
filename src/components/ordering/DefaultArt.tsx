import { useId } from "react";
import type { ArtKind, OptionArtKind } from "@/lib/menu/art-kind";
import { DISH_ART_MARKUP, OPTION_ART_MARKUP, withAccent } from "@/lib/menu/default-art-motifs";

/**
 * The picture a dish or a customization option shows when the merchant has no photo, or the photo fails
 * to load (ORD2-15). Drawn inline so its accent follows the brand colour (`--art-accent`, globals.css) and it
 * costs no request. Static: nothing moves, so there is no motion to spare. It is never a photo of the food and
 * carries no text. With `label` it is an image for a reader; without it, decoration beside a name the page
 * already shows.
 *
 * A dish takes the kind of its category (Studio's "Jenis gambar contoh"). An option takes the picture its
 * dish's category points to (`optionArtOf`), or the plain one without a category. The motifs are the design
 * files `dish-<kind>.svg` and `opsi-<kind>.svg` (servana-design/gambar-default), without their metadata.
 */

const INK = "#6B5E4C";
const ACCENT = "var(--art-accent)";

export function DefaultArt(props: ({ kind: "dish"; art?: ArtKind } | { kind: "option"; art?: OptionArtKind }) & { label?: string }) {
  const { label } = props;
  const id = useId();
  const dish = props.kind === "dish";
  const [width, height] = dish ? [1200, 900] : [96, 96];
  const motif = withAccent(props.kind === "dish" ? DISH_ART_MARKUP[props.art ?? "umum"] : OPTION_ART_MARKUP[props.art ?? "umum"], ACCENT);
  return (
    <svg
      className="default-art"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid slice"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-default-art={props.kind}
      data-art-kind={props.art ?? "umum"}
    >
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#EFE8DA" />
          <stop offset="1" stopColor="#E4DAC7" />
        </linearGradient>
        <pattern id={`${id}p`} width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(20)">
          <circle cx="3" cy="3" r="1.6" fill={INK} opacity=".07" />
        </pattern>
      </defs>
      <rect width={width} height={height} fill={`url(#${id}g)`} />
      <rect width={width} height={height} fill={`url(#${id}p)`} />
      <g transform={dish ? "translate(600 440) scale(4.2)" : "translate(48 48)"} dangerouslySetInnerHTML={{ __html: motif }} />
    </svg>
  );
}
