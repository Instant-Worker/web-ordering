import { useId } from "react";

/**
 * The picture a dish or a customization option shows when the merchant has no photo, or the photo fails
 * to load (ORD2-15a). Drawn inline so its accent follows the brand colour (`--art-accent`, globals.css) and it
 * costs no request. Static: nothing moves, so there is no motion to spare. It is never a photo of the food.
 * With `label` it is an image for a reader; without it, decoration beside a name the page already shows.
 * The kind of dish (food, hot drink ...) comes with ORD2-15b; until then every dish and option is "umum".
 */
export function DefaultArt({ kind, label }: { kind: "dish" | "option"; label?: string }) {
  const id = useId();
  const dish = kind === "dish";
  const size = dish ? [1200, 900] : [96, 96];
  return (
    <svg
      className="default-art"
      viewBox={`0 0 ${size[0]} ${size[1]}`}
      preserveAspectRatio="xMidYMid slice"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-default-art={kind}
    >
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#EFE8DA" />
          <stop offset="1" stopColor="#E4DAC7" />
        </linearGradient>
        <pattern id={`${id}p`} width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(20)">
          <circle cx="3" cy="3" r="1.6" fill="#6B5E4C" opacity=".07" />
        </pattern>
      </defs>
      <rect width={size[0]} height={size[1]} fill={`url(#${id}g)`} />
      <rect width={size[0]} height={size[1]} fill={`url(#${id}p)`} />
      {dish ? (
        <g transform="translate(600 440) scale(4.2)">
          <ellipse cx="0" cy="36" rx="84" ry="12" fill="#6B5E4C" opacity=".12" />
          <circle r="62" fill="#FFFFFF" />
          <circle r="42" fill="#EFE8DA" />
          <circle r="14" fill="var(--art-accent)" />
        </g>
      ) : (
        <g transform="translate(48 48)">
          <circle r="26" fill="#FFFFFF" />
          <circle r="10" fill="var(--art-accent)" />
        </g>
      )}
    </svg>
  );
}
