/*
 * The motifs of the default pictures (ORD2-15b), as SVG markup: one source for the inline component the guest pages draw
 * (`DefaultArt`) and for the WhatsApp menu book, which needs the same picture as an image (ROB-14). They are the design
 * files `dish-<kind>.svg` and `opsi-<kind>.svg` (servana-design/gambar-default) without their frame; `ACCENT` stands
 * for the brand colour. Static text written here, never built from merchant data.
 */
import type { ArtKind, OptionArtKind } from "./art-kind";

export const ACCENT_TOKEN = "ACCENT";

/** Centred at the middle of the 1200x900 frame (`translate(600 440) scale(4.2)`). */
export const DISH_ART_MARKUP: Record<ArtKind, string> = {
  burger: "<ellipse cx='0' cy='62' rx='84' ry='11' fill='#6B5E4C' opacity='.12'/><path d='M-76 -10a76 56 0 0 1 152 0z' fill='ACCENT' opacity='.9'/><rect x='-80' y='-4' width='160' height='16' rx='8' fill='#FFFFFF'/><rect x='-76' y='16' width='152' height='18' rx='9' fill='#6B5E4C' opacity='.55'/><path d='M-76 38h152a0 26 0 0 1-0 0v4a18 18 0 0 1-18 18h-116a18 18 0 0 1-18-18z' fill='ACCENT' opacity='.9'/><circle cx='-30' cy='-34' r='4' fill='#FFFFFF'/><circle cx='10' cy='-42' r='4' fill='#FFFFFF'/><circle cx='40' cy='-28' r='4' fill='#FFFFFF'/>",
  dessert: "<ellipse cx='0' cy='62' rx='70' ry='11' fill='#6B5E4C' opacity='.12'/><path d='M-34 -6L0 66L34 -6z' fill='#FFFFFF'/><path d='M-20 4l20 40M0 -6l0 52M20 4l-20 40' stroke='#6B5E4C' stroke-width='3' opacity='.3'/><circle cx='0' cy='-24' r='34' fill='ACCENT'/><circle cx='-26' cy='-8' r='22' fill='ACCENT' opacity='.75'/><circle cx='26' cy='-8' r='22' fill='#EFE8DA'/><circle cx='0' cy='-62' r='8' fill='#6B5E4C' opacity='.55'/>",
  makanan: "<ellipse cx='0' cy='28' rx='86' ry='14' fill='#6B5E4C' opacity='.12'/><circle cx='0' cy='0' r='70' fill='#FFFFFF'/><circle cx='0' cy='0' r='50' fill='#EFE8DA'/><path d='M-26 8c6-26 46-26 52 0z' fill='ACCENT'/><path d='M-30 14h60' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round'/><path d='M-96-40v70M-104-40v22a8 8 0 0 0 16 0v-22M96-40c-10 8-14 24-12 44h12z' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round' stroke-linejoin='round' fill='none'/>",
  mangkuk: "<ellipse cx='0' cy='62' rx='90' ry='12' fill='#6B5E4C' opacity='.12'/><path d='M-84 -4h168a84 70 0 0 1-168 0z' fill='#FFFFFF'/><path d='M-84 -4h168' stroke='ACCENT' stroke-width='9' stroke-linecap='round'/><path d='M-50 -4c8-30 100-30 100 0z' fill='#EFE8DA'/><path d='M-30 -34c-10-10 10-14 0-28M0 -34c-10-10 10-14 0-28M30 -34c-10-10 10-14 0-28' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round' fill='none' opacity='.5'/><path d='M60 -70L96 20M76 -70L112 20' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round'/>",
  minuman_dingin: "<ellipse cx='0' cy='64' rx='60' ry='10' fill='#6B5E4C' opacity='.12'/><path d='M-44-40h88l-10 100h-68z' fill='#FFFFFF'/><path d='M-40-4h80l-4 40h-72z' fill='ACCENT' opacity='.9'/><rect x='-18' y='-6' width='22' height='22' rx='5' fill='#FFFFFF' opacity='.8'/><rect x='6' y='10' width='20' height='20' rx='5' fill='#FFFFFF' opacity='.65'/><path d='M14-40l22-44' stroke='#6B5E4C' stroke-width='7' stroke-linecap='round'/>",
  minuman_panas: "<ellipse cx='0' cy='56' rx='78' ry='12' fill='#6B5E4C' opacity='.12'/><path d='M-52-20h96v44a38 38 0 0 1-38 38h-20a38 38 0 0 1-38-38z' fill='#FFFFFF'/><path d='M44-4h14a18 18 0 0 1 0 36H42' fill='none' stroke='#FFFFFF' stroke-width='10'/><path d='M-52 0h96' stroke='ACCENT' stroke-width='8'/><path d='M-24-50c-10-10 10-14 0-28M8-50c-10-10 10-14 0-28' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round' fill='none' opacity='.55'/>",
  paket: "<ellipse cx='0' cy='54' rx='100' ry='12' fill='#6B5E4C' opacity='.12'/><rect x='-96' y='-12' width='192' height='64' rx='16' fill='#FFFFFF'/><circle cx='-48' cy='20' r='24' fill='#EFE8DA'/><path d='M-66 22c4-18 32-18 36 0z' fill='ACCENT'/><path d='M24-14h48v56a8 8 0 0 1-8 8H32a8 8 0 0 1-8-8z' fill='ACCENT' opacity='.9'/><path d='M60-14l12-34' stroke='#6B5E4C' stroke-width='6' stroke-linecap='round'/>",
  pastry: "<ellipse cx='0' cy='52' rx='86' ry='11' fill='#6B5E4C' opacity='.12'/><path d='M-70 44L-50-8a16 16 0 0 1 14-10h72a16 16 0 0 1 14 10l20 52z' fill='#FFFFFF'/><path d='M-60 20h120' stroke='ACCENT' stroke-width='8'/><path d='M-42-18c0-22 84-22 84 0' fill='ACCENT' opacity='.9'/><circle cx='0' cy='-34' r='9' fill='#6B5E4C' opacity='.55'/>",
  snack: "<ellipse cx='0' cy='60' rx='74' ry='11' fill='#6B5E4C' opacity='.12'/><path d='M-50 -4h100l-12 64h-76z' fill='ACCENT'/><path d='M-30 -4v-52M-14 -4v-64M2 -4v-48M18 -4v-60M34 -4v-44' stroke='#FFFFFF' stroke-width='11' stroke-linecap='round'/><path d='M-44 14h88' stroke='#FFFFFF' stroke-width='6' opacity='.7'/>",
  umum: "<ellipse cx='0' cy='36' rx='84' ry='12' fill='#6B5E4C' opacity='.12'/><circle cx='0' cy='0' r='62' fill='#FFFFFF'/><circle cx='0' cy='0' r='42' fill='#EFE8DA'/><circle cx='0' cy='0' r='14' fill='ACCENT'/>",
};

/** Centred at the middle of the 96x96 frame (`translate(48 48)`). */
export const OPTION_ART_MARKUP: Record<OptionArtKind, string> = {
  level: "<path d='M-24 18c4-30 34-34 40-34-2 10-4 20-14 28z' fill='ACCENT'/><path d='M16-16c4-8 10-10 14-10' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round' fill='none'/>",
  tambahan: "<circle cx='0' cy='0' r='26' fill='#FFFFFF'/><path d='M-12 0h24M0-12v24' stroke='ACCENT' stroke-width='7' stroke-linecap='round'/>",
  topping: "<circle cx='-18' cy='8' r='14' fill='ACCENT'/><circle cx='16' cy='-6' r='12' fill='ACCENT' opacity='.75'/><circle cx='12' cy='22' r='10' fill='#6B5E4C' opacity='.5'/>",
  ukuran: "<path d='M-22-26h44l-6 52h-32z' fill='#FFFFFF'/><path d='M-20 0h40l-3 26h-34z' fill='ACCENT'/>",
  umum: "<circle cx='0' cy='0' r='26' fill='#FFFFFF'/><circle cx='0' cy='0' r='10' fill='ACCENT'/>",
};

/** The motif with the accent put in: `var(--art-accent)` for a page, a colour for a picture. */
export const withAccent = (markup: string, accent: string) => markup.split(ACCENT_TOKEN).join(accent);
