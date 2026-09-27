import type { CSSProperties } from "react";

/**
 * Servana's loaders, drawn as small serving scenes instead of a bare spinner (ADR-030). Each scene
 * says what kind of wait it is:
 * - `cloche`: a page is being brought out. The lid lifts on a steaming dish, then settles again.
 * - `wok`: something is being worked on (a total, an order being sent). Food hops in the pan.
 * - `bowl`: waiting on something live (an order in the kitchen, new orders). Steam keeps rising.
 *
 * Plain SVG and CSS on the motion tokens: no player to download, and the colours follow the brand in
 * every service (--brand-* in Order and Studio, --c-* in Counter). With reduced motion the scene holds
 * one still frame, the lid lifted and the steam showing. Styles live in `src/app/serving-loader.css`.
 */

export type ServingScene = "cloche" | "wok" | "bowl";

interface ServingLoaderProps {
  scene?: ServingScene;
  /** Read out to screen readers and shown under the scene, e.g. "Menyiapkan menu…". */
  label: string;
  /** Hides the label visually while screen readers still hear it, for tight spots. */
  hideLabel?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function ServingLoader({ scene = "cloche", label, hideLabel = false, size = "md", className }: ServingLoaderProps) {
  return (
    <div className={["sl", `sl--${size}`, `sl--${scene}`, className].filter(Boolean).join(" ")} role="status" aria-live="polite">
      <ServingArt scene={scene} />
      <span className={hideLabel ? "sl__label sl__label--hidden" : "sl__label"}>{label}</span>
    </div>
  );
}

/**
 * The scene alone, silent to screen readers, for a spot where the words already sit beside it
 * (the order status on the guest's receipt). Wrap it in an element with `sl` and `sl--<scene>`.
 */
export function ServingArt({ scene }: { scene: ServingScene }) {
  return (
    <svg className="sl__art" viewBox="0 0 80 64" aria-hidden="true" focusable="false">
      {scene === "cloche" ? <Cloche /> : scene === "wok" ? <Wok /> : <Bowl />}
    </svg>
  );
}

/** Staggers a repeated part (a wisp of steam, a piece of food) by its index. */
const nth = (i: number) => ({ "--i": i }) as CSSProperties;

function Steam({ x, y }: { x: number[]; y: number }) {
  return (
    <g className="sl__steam">
      {x.map((left, i) => (
        <path key={left} style={nth(i)} d={`M${left} ${y} q-3 -4 0 -8 t0 -8`} />
      ))}
    </g>
  );
}

function Cloche() {
  return (
    <>
      <ellipse className="sl__shadow" cx="40" cy="55" rx="30" ry="3" />
      <path className="sl__food" d="M26 50 q14 -14 28 0 Z" />
      <Steam x={[26, 33, 40]} y={46} />
      <g className="sl__lid">
        <path className="sl__dome" d="M14 50 a26 25 0 0 1 52 0 Z" />
        <path className="sl__shine" d="M22 42 a18 17 0 0 1 9 -11" />
        <circle className="sl__knob" cx="40" cy="22" r="3.5" />
      </g>
      <path className="sl__plate" d="M8 51 H72" />
    </>
  );
}

function Wok() {
  return (
    <>
      <g className="sl__flames">
        <path style={nth(0)} d="M30 60 q-3 -4 0 -8 q3 4 0 8 Z" />
        <path style={nth(1)} d="M40 61 q-4 -5 0 -10 q4 5 0 10 Z" />
        <path style={nth(2)} d="M50 60 q-3 -4 0 -8 q3 4 0 8 Z" />
      </g>
      <g className="sl__bits">
        <circle style={nth(0)} cx="30" cy="31" r="3.5" />
        <rect style={nth(1)} x="37" y="27" width="7" height="5" rx="1.5" />
        <path style={nth(2)} d="M49 32 q3 -7 8 -6 q-1 6 -8 6 Z" />
      </g>
      <g className="sl__pan">
        <path className="sl__pan-body" d="M12 35 H60 Q58 50 36 50 Q14 50 12 35 Z" />
        <path className="sl__handle" d="M60 37 L75 31" />
      </g>
    </>
  );
}

function Bowl() {
  return (
    <>
      <Steam x={[30, 40, 50]} y={28} />
      <g className="sl__sticks">
        <path d="M46 32 L68 10" />
        <path d="M50 33 L73 13" />
      </g>
      <ellipse className="sl__soup" cx="40" cy="35" rx="27" ry="3" />
      <path className="sl__bowl" d="M12 35 H68 Q66 55 40 55 Q14 55 12 35 Z" />
      <path className="sl__band" d="M17 44 H63" />
      <path className="sl__plate" d="M30 58 H50" />
    </>
  );
}

/**
 * A plate seen from above with a bite going round it: the small loader for buttons and rows, where
 * a whole scene would not fit. Silent unless given a label, since the button beside it already says
 * what is happening.
 */
export function ServingSpinner({ label, className }: { label?: string; className?: string }) {
  return (
    <span
      className={["sl-spin", className].filter(Boolean).join(" ")}
      {...(label ? { role: "status", "aria-label": label } : { "aria-hidden": true })}
    >
      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <circle className="sl-spin__rim" cx="12" cy="12" r="10" />
        <circle className="sl-spin__well" cx="12" cy="12" r="6" />
        <g className="sl-spin__orbit">
          <circle cx="12" cy="4.6" r="2.4" />
        </g>
      </svg>
    </span>
  );
}
