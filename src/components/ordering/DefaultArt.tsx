import { useId, type ReactNode } from "react";
import type { ArtKind, OptionArtKind } from "@/lib/menu/art-kind";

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

/** Centred at the middle of the 1200x900 frame; the card crops the sides, so the motif stays inside the centre. */
const DISH_MOTIFS: Record<ArtKind, ReactNode> = {
  umum: (
    <>
      <ellipse cx="0" cy="36" rx="84" ry="12" fill={INK} opacity=".12" />
      <circle r="62" fill="#FFFFFF" />
      <circle r="42" fill="#EFE8DA" />
      <circle r="14" fill={ACCENT} />
    </>
  ),
  makanan: (
    <>
      <ellipse cx="0" cy="28" rx="86" ry="14" fill={INK} opacity=".12" />
      <circle r="70" fill="#FFFFFF" />
      <circle r="50" fill="#EFE8DA" />
      <path d="M-26 8c6-26 46-26 52 0z" fill={ACCENT} />
      <path d="M-30 14h60" stroke={INK} strokeWidth="5" strokeLinecap="round" />
      <path
        d="M-96-40v70M-104-40v22a8 8 0 0 0 16 0v-22M96-40c-10 8-14 24-12 44h12z"
        stroke={INK}
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),
  minuman_panas: (
    <>
      <ellipse cx="0" cy="56" rx="78" ry="12" fill={INK} opacity=".12" />
      <path d="M-52-20h96v44a38 38 0 0 1-38 38h-20a38 38 0 0 1-38-38z" fill="#FFFFFF" />
      <path d="M44-4h14a18 18 0 0 1 0 36H42" fill="none" stroke="#FFFFFF" strokeWidth="10" />
      <path d="M-52 0h96" stroke={ACCENT} strokeWidth="8" />
      <path d="M-24-50c-10-10 10-14 0-28M8-50c-10-10 10-14 0-28" stroke={INK} strokeWidth="5" strokeLinecap="round" fill="none" opacity=".55" />
    </>
  ),
  minuman_dingin: (
    <>
      <ellipse cx="0" cy="64" rx="60" ry="10" fill={INK} opacity=".12" />
      <path d="M-44-40h88l-10 100h-68z" fill="#FFFFFF" />
      <path d="M-40-4h80l-4 40h-72z" fill={ACCENT} opacity=".9" />
      <rect x="-18" y="-6" width="22" height="22" rx="5" fill="#FFFFFF" opacity=".8" />
      <rect x="6" y="10" width="20" height="20" rx="5" fill="#FFFFFF" opacity=".65" />
      <path d="M14-40l22-44" stroke={INK} strokeWidth="7" strokeLinecap="round" />
    </>
  ),
  pastry: (
    <>
      <ellipse cx="0" cy="52" rx="86" ry="11" fill={INK} opacity=".12" />
      <path d="M-70 44L-50-8a16 16 0 0 1 14-10h72a16 16 0 0 1 14 10l20 52z" fill="#FFFFFF" />
      <path d="M-60 20h120" stroke={ACCENT} strokeWidth="8" />
      <path d="M-42-18c0-22 84-22 84 0" fill={ACCENT} opacity=".9" />
      <circle cy="-34" r="9" fill={INK} opacity=".55" />
    </>
  ),
  paket: (
    <>
      <ellipse cx="0" cy="54" rx="100" ry="12" fill={INK} opacity=".12" />
      <rect x="-96" y="-12" width="192" height="64" rx="16" fill="#FFFFFF" />
      <circle cx="-48" cy="20" r="24" fill="#EFE8DA" />
      <path d="M-66 22c4-18 32-18 36 0z" fill={ACCENT} />
      <path d="M24-14h48v56a8 8 0 0 1-8 8H32a8 8 0 0 1-8-8z" fill={ACCENT} opacity=".9" />
      <path d="M60-14l12-34" stroke={INK} strokeWidth="6" strokeLinecap="round" />
    </>
  ),
};

const OPTION_MOTIFS: Record<OptionArtKind, ReactNode> = {
  umum: (
    <>
      <circle r="26" fill="#FFFFFF" />
      <circle r="10" fill={ACCENT} />
    </>
  ),
  topping: (
    <>
      <circle cx="-18" cy="8" r="14" fill={ACCENT} />
      <circle cx="16" cy="-6" r="12" fill={ACCENT} opacity=".75" />
      <circle cx="12" cy="22" r="10" fill={INK} opacity=".5" />
    </>
  ),
  ukuran: (
    <>
      <path d="M-22-26h44l-6 52h-32z" fill="#FFFFFF" />
      <path d="M-20 0h40l-3 26h-34z" fill={ACCENT} />
    </>
  ),
  level: (
    <>
      <path d="M-24 18c4-30 34-34 40-34-2 10-4 20-14 28z" fill={ACCENT} />
      <path d="M16-16c4-8 10-10 14-10" stroke={INK} strokeWidth="5" strokeLinecap="round" fill="none" />
    </>
  ),
  tambahan: (
    <>
      <circle r="26" fill="#FFFFFF" />
      <path d="M-12 0h24M0-12v24" stroke={ACCENT} strokeWidth="7" strokeLinecap="round" />
    </>
  ),
};

export function DefaultArt(props: ({ kind: "dish"; art?: ArtKind } | { kind: "option"; art?: OptionArtKind }) & { label?: string }) {
  const { label } = props;
  const id = useId();
  const dish = props.kind === "dish";
  const [width, height] = dish ? [1200, 900] : [96, 96];
  const motif = props.kind === "dish" ? DISH_MOTIFS[props.art ?? "umum"] : OPTION_MOTIFS[props.art ?? "umum"];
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
      <g transform={dish ? "translate(600 440) scale(4.2)" : "translate(48 48)"}>{motif}</g>
    </svg>
  );
}
