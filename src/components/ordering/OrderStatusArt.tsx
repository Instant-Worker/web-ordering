export type OrderArtKind = "receipt" | "wok" | "cloche" | "bag";

/** The step of the kitchen's path an order is at, as the illustration that goes with it. */
export const artForStatus = (status: string): OrderArtKind | null =>
  status === "placed" || status === "sent_to_pos" || status === "pos_failed" ? "receipt" : status === "preparing" ? "wok" : status === "ready" ? "cloche" : status === "completed" ? "bag" : null;

/**
 * One illustration per step on a brand-coloured panel (#1438). Colours come from the brand tokens, the
 * drawing is decorative (hidden from screen readers; the status is in the text beside it), and its
 * loops use the motion tokens, so reduced motion stops them (motion.css).
 */
export function OrderArt({ kind, muted = false }: { kind: OrderArtKind; muted?: boolean }) {
  return (
    <div className="order-art" data-kind={kind} data-muted={muted || undefined} aria-hidden="true">
      <svg viewBox="0 0 190 150" focusable="false">
        {kind === "receipt" ? (
          <g className="order-art__float">
            <rect x="52" y="26" width="86" height="104" rx="10" className="order-art__paper" />
            <path d="M52 122l9 8 9-8 9 8 9-8 9 8 9-8 9 8 9-8" className="order-art__edge" />
            <rect x="66" y="44" width="58" height="6" rx="3" className="order-art__ink" />
            <rect x="66" y="58" width="40" height="5" rx="2.5" className="order-art__line" />
            <rect x="66" y="70" width="48" height="5" rx="2.5" className="order-art__line" />
            <rect x="66" y="82" width="34" height="5" rx="2.5" className="order-art__line" />
            <circle cx="132" cy="38" r="20" className="order-art__accent" />
            <path d="M123 38l6 6 11-12" className="order-art__tick" />
          </g>
        ) : null}
        {kind === "wok" ? (
          <>
            <g className="order-art__steam">
              <path className="order-art__wisp" d="M78 50c-6-8 6-12 0-22" />
              <path className="order-art__wisp order-art__wisp--b" d="M96 50c-6-8 6-12 0-22" />
              <path className="order-art__wisp order-art__wisp--c" d="M114 50c-6-8 6-12 0-22" />
            </g>
            <g className="order-art__pulse">
              <path d="M45 74h100c0 28-22 40-50 40c-28 0-50-12-50-40z" className="order-art__paper" />
              <rect x="40" y="68" width="110" height="10" rx="5" className="order-art__accent" />
            </g>
            <path d="M150 82h26" className="order-art__handle" />
          </>
        ) : null}
        {kind === "cloche" ? (
          <>
            <rect x="38" y="104" width="114" height="12" rx="6" className="order-art__paper" />
            <g className="order-art__pulse">
              <path d="M52 104c0-30 18-50 43-50s43 20 43 50z" className="order-art__paper" />
              <circle cx="95" cy="48" r="7" className="order-art__accent" />
            </g>
            <path className="order-art__float order-art__spark" d="M150 40l4 8 9 1-7 6 2 9-8-5-8 5 2-9-7-6 9-1z" />
          </>
        ) : null}
        {kind === "bag" ? (
          <g className="order-art__float">
            <path d="M62 50h66l8 74H54z" className="order-art__paper" />
            <path d="M78 50c0-18 34-18 34 0" className="order-art__handle order-art__handle--thin" />
            <circle cx="84" cy="86" r="4" className="order-art__ink" />
            <circle cx="106" cy="86" r="4" className="order-art__ink" />
            <path d="M82 100q13 12 26 0" className="order-art__smile" />
          </g>
        ) : null}
      </svg>
    </div>
  );
}
