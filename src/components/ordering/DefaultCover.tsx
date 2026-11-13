import { useId } from "react";

/**
 * The picture a store cover or a promo banner shows when the merchant has none (ORD2-15c): the same warm ground
 * and flat motifs as `DefaultArt`, from the design files `sampul-toko.svg` and `banner-promo.svg`. Inline so its
 * accent follows the brand colour (`--art-accent`); static; no text; never a photo of the store. Decoration beside
 * a name the page already shows, so it is hidden from readers.
 */
const COVER_MOTIF = "<g opacity='.9'><g transform='translate(300 310) scale(2.6)'><ellipse cx='0' cy='28' rx='86' ry='14' fill='#6B5E4C' opacity='.12'/><circle cx='0' cy='0' r='70' fill='#FFFFFF'/><circle cx='0' cy='0' r='50' fill='#EFE8DA'/><path d='M-26 8c6-26 46-26 52 0z' fill='var(--art-accent)'/><path d='M-30 14h60' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round'/><path d='M-96-40v70M-104-40v22a8 8 0 0 0 16 0v-22M96-40c-10 8-14 24-12 44h12z' stroke='#6B5E4C' stroke-width='5' stroke-linecap='round' stroke-linejoin='round' fill='none'/></g><g transform='translate(800 330) scale(2.8)'><ellipse cx='0' cy='64' rx='60' ry='10' fill='#6B5E4C' opacity='.12'/><path d='M-44-40h88l-10 100h-68z' fill='#FFFFFF'/><path d='M-40-4h80l-4 40h-72z' fill='var(--art-accent)' opacity='.9'/><rect x='-18' y='-6' width='22' height='22' rx='5' fill='#FFFFFF' opacity='.8'/><rect x='6' y='10' width='20' height='20' rx='5' fill='#FFFFFF' opacity='.65'/><path d='M14-40l22-44' stroke='#6B5E4C' stroke-width='7' stroke-linecap='round'/></g><g transform='translate(1300 320) scale(2.5)'><ellipse cx='0' cy='52' rx='86' ry='11' fill='#6B5E4C' opacity='.12'/><path d='M-70 44L-50-8a16 16 0 0 1 14-10h72a16 16 0 0 1 14 10l20 52z' fill='#FFFFFF'/><path d='M-60 20h120' stroke='var(--art-accent)' stroke-width='8'/><path d='M-42-18c0-22 84-22 84 0' fill='var(--art-accent)' opacity='.9'/><circle cx='0' cy='-34' r='9' fill='#6B5E4C' opacity='.55'/></g></g>";
const BANNER_MOTIF = "<g><g transform='translate(850 300) scale(3.2)'><ellipse cx='0' cy='54' rx='100' ry='12' fill='#6B5E4C' opacity='.12'/><rect x='-96' y='-12' width='192' height='64' rx='16' fill='#FFFFFF'/><circle cx='-48' cy='20' r='24' fill='#EFE8DA'/><path d='M-66 22c4-18 32-18 36 0z' fill='var(--art-accent)'/><path d='M24-14h48v56a8 8 0 0 1-8 8H32a8 8 0 0 1-8-8z' fill='var(--art-accent)' opacity='.9'/><path d='M60-14l12-34' stroke='#6B5E4C' stroke-width='6' stroke-linecap='round'/></g></g><rect x='72' y='220' width='360' height='20' rx='10' fill='#6B5E4C' opacity='.25'/><rect x='72' y='262' width='260' height='20' rx='10' fill='#6B5E4C' opacity='.15'/><rect x='72' y='320' width='160' height='52' rx='26' fill='var(--art-accent)'/>";

export function DefaultCover({ kind, className }: { kind: "cover" | "banner"; className?: string }) {
  const id = useId();
  const [width, height] = kind === "cover" ? [1600, 600] : [1200, 600];
  return (
    <svg className={className ?? "default-art"} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-default-art={kind}>
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#EFE8DA" />
          <stop offset="1" stopColor="#E4DAC7" />
        </linearGradient>
        <pattern id={`${id}p`} width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(20)">
          <circle cx="3" cy="3" r="1.6" fill="#6B5E4C" opacity=".07" />
        </pattern>
      </defs>
      <rect width={width} height={height} fill={`url(#${id}g)`} />
      <rect width={width} height={height} fill={`url(#${id}p)`} />
      <g dangerouslySetInnerHTML={{ __html: kind === "cover" ? COVER_MOTIF : BANNER_MOTIF }} />
    </svg>
  );
}
