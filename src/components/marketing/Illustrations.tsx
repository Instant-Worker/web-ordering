import type { ReactNode } from "react";

/**
 * Flat restaurant scenes for the public site. They are decorative: the text beside each one carries
 * the meaning, so every scene is hidden from screen readers. Colours come from the site's tokens
 * (marketing.css, `.site-illo`), and no scene shows a dish name, a price or a claim.
 */
export type SceneName = "scan" | "addon" | "return" | "sync" | "hello" | "demo" | "live" | "welcome";

export const SCENES: readonly SceneName[] = ["scan", "addon", "return", "sync", "hello", "demo", "live", "welcome"];

export function Scene({ name, className }: { name: SceneName; className?: string }) {
  return (
    <svg
      className={`site-illo site-illo--${name}${className ? ` ${className}` : ""}`}
      viewBox="0 0 240 150"
      aria-hidden="true"
      focusable="false"
    >
      <ellipse className="site-illo__ground" cx="120" cy="140" rx="104" ry="7" />
      {scenes[name]}
    </svg>
  );
}

type PersonProps = {
  x: number;
  /** Where the feet (or, seated, the hips) sit. */
  y: number;
  skin?: "light" | "deep";
  shirt?: "green" | "saffron" | "tomato" | "ink";
  hair?: "short" | "long" | "hijab";
  seated?: boolean;
  /** An arm raised toward something, by its offset from the shoulder. */
  reach?: [number, number];
  children?: ReactNode;
};

export function Person({ x, y, skin = "light", shirt = "green", hair = "short", seated = false, reach, children }: PersonProps) {
  const torsoTop = seated ? y - 40 : y - 62;
  const headY = torsoTop - 14;
  const shoulderY = torsoTop + 8;
  return (
    <g>
      {seated ? null : (
        <>
          <rect className="site-illo__legs" x={x - 11} y={y - 24} width="9" height="24" rx="4" />
          <rect className="site-illo__legs" x={x + 2} y={y - 24} width="9" height="24" rx="4" />
        </>
      )}
      <rect className={`site-illo__shirt--${shirt}`} x={x - 15} y={torsoTop} width="30" height={seated ? 40 : 42} rx="13" />
      {hair === "hijab" ? (
        <>
          <path className={`site-illo__shirt--${shirt === "tomato" ? "saffron" : "tomato"}`} d={`M${x - 14} ${headY}a14 14 0 0 1 28 0v6c0 6-6 12-14 14c-8-2-14-8-14-14z`} />
          <circle className={`site-illo__skin--${skin}`} cx={x} cy={headY + 2} r="8" />
        </>
      ) : (
        <circle className={`site-illo__skin--${skin}`} cx={x} cy={headY} r="11" />
      )}
      {hair === "short" ? <path className="site-illo__hair" d={`M${x - 11} ${headY - 1}a11 11 0 0 1 22 0c-6-4-14-4-22 0z`} /> : null}
      {hair === "long" ? (
        <path className="site-illo__hair" d={`M${x - 12} ${headY + 8}v-9a12 12 0 0 1 24 0v9c-3-6-4-10-4-12c-5 2-11 2-16 0c0 2-1 6-4 12z`} />
      ) : null}
      {reach ? (
        <path
          className={`site-illo__arm site-illo__arm--${skin}`}
          d={`M${x + 10} ${shoulderY}l${reach[0]} ${reach[1]}`}
        />
      ) : null}
      {children}
    </g>
  );
}

export function Phone({ x, y, w = 22, h = 38, children }: { x: number; y: number; w?: number; h?: number; children?: ReactNode }) {
  return (
    <g>
      <rect className="site-illo__device" x={x} y={y} width={w} height={h} rx="4" />
      <rect className="site-illo__screen" x={x + 2.5} y={y + 4} width={w - 5} height={h - 8} rx="2" />
      {children}
    </g>
  );
}

export function Table({ x, y, w = 90 }: { x: number; y: number; w?: number }) {
  return (
    <g>
      <rect className="site-illo__table" x={x} y={y} width={w} height="7" rx="3" />
      <rect className="site-illo__table-leg" x={x + w / 2 - 3} y={y + 7} width="6" height={140 - y - 7} />
    </g>
  );
}

export function Plate({ x, y, r = 10, food = "saffron" }: { x: number; y: number; r?: number; food?: "saffron" | "tomato" | "green" }) {
  return (
    <g>
      <ellipse className="site-illo__plate" cx={x} cy={y} rx={r + 4} ry={(r + 4) / 3} />
      <path className={`site-illo__food--${food}`} d={`M${x - r} ${y - 1}a${r} ${r * 0.7} 0 0 1 ${r * 2} 0z`} />
    </g>
  );
}

export function Cup({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <path className="site-illo__cup" d={`M${x - 6} ${y - 14}h12l-2 14h-8z`} />
      <path className="site-illo__steam" d={`M${x - 2} ${y - 18}c-2-3 2-4 0-7M${x + 3} ${y - 18}c-2-3 2-4 0-7`} />
    </g>
  );
}

export function QrStand({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <path className="site-illo__device" d={`M${x - 9} ${y}l3-22h12l3 22z`} />
      <rect className="site-illo__screen" x={x - 5} y={y - 19} width="10" height="10" rx="1" />
      <path className="site-illo__qr" d={`M${x - 4} ${y - 18}h3v3h-3zM${x + 1} ${y - 18}h3v3h-3zM${x - 4} ${y - 13}h3v3h-3zM${x + 1} ${y - 13}h1.5v1.5h-1.5zM${x + 2.5} ${y - 11.5}h1.5v1.5h-1.5z`} />
    </g>
  );
}

export function Bubble({ x, y, w, children, tone = "card" }: { x: number; y: number; w: number; children?: ReactNode; tone?: "card" | "green" }) {
  return (
    <g>
      <rect className={`site-illo__bubble--${tone}`} x={x} y={y} width={w} height="24" rx="10" />
      <path className={`site-illo__bubble--${tone}`} d={`M${x + 12} ${y + 22}l-5 9l14-9z`} />
      {children}
    </g>
  );
}

export function Check({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <circle className="site-illo__badge--green" cx={x} cy={y} r="9" />
      <path className="site-illo__tick" d={`M${x - 4} ${y}l3 3l5-6`} />
    </g>
  );
}

function Plus({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <circle className="site-illo__badge--saffron" cx={x} cy={y} r="9" />
      <path className="site-illo__tick site-illo__tick--ink" d={`M${x - 4} ${y}h8M${x} ${y - 4}v8`} />
    </g>
  );
}

export function Lines({ x, y, widths, gap = 6 }: { x: number; y: number; widths: number[]; gap?: number }) {
  return (
    <g className="site-illo__lines">
      {widths.map((w, i) => (
        <rect key={i} x={x} y={y + i * gap} width={w} height="3" rx="1.5" />
      ))}
    </g>
  );
}

const scenes: Record<SceneName, ReactNode> = {
  /* A guest at a lunch-hour table orders from the QR code on the table; the clock says it's busy. */
  scan: (
    <>
      <circle className="site-illo__wall" cx="200" cy="34" r="17" />
      <path className="site-illo__clock-hands" d="M200 34v-10M200 34l7 4" />
      <Table x={40} y={98} w={110} />
      <QrStand x={128} y={98} />
      <Plate x={70} y={96} food="tomato" />
      <Cup x={100} y={98} />
      <Person x={60} y={98} shirt="saffron" hair="long" seated />
      <Person x={176} y={140} shirt="green" hair="short" reach={[-18, 14]}>
        <Phone x={144} y={62} w={16} h={27} />
      </Person>
      <Check x={170} y={40} />
    </>
  ),
  /* The phone offers a drink beside the dish already in the cart. */
  addon: (
    <>
      <Phone x={70} y={14} w={70} h={120}>
        <rect className="site-illo__tile" x={78} y={26} width={54} height={36} rx="4" />
        <Plate x={105} y={50} r={12} food="saffron" />
        <Lines x={78} y={68} widths={[44, 30]} />
        <rect className="site-illo__tile site-illo__tile--pick" x={78} y={86} width={54} height={30} rx="4" />
        <Cup x={92} y={110} />
        <Lines x={104} y={94} widths={[22, 14]} />
      </Phone>
      <Plus x={138} y={100} />
      <Person x={184} y={140} shirt="tomato" hair="hijab" reach={[-20, -6]} />
      <path className="site-illo__spark" d="M46 40l4 8l8 4l-8 4l-4 8l-4-8l-8-4l8-4z" />
    </>
  ),
  /* A guest walks back into the restaurant with a voucher on the phone. */
  return: (
    <>
      <rect className="site-illo__wall" x="24" y="30" width="120" height="110" rx="6" />
      <path className="site-illo__awning" d="M18 30h132l-8 18h-116z" />
      <path className="site-illo__awning-stripe" d="M40 30l-4 18M62 30l-2 18M84 30v18M106 30l2 18M128 30l4 18" />
      <rect className="site-illo__door" x="60" y="70" width="40" height="70" rx="4" />
      <circle className="site-illo__knob" cx="92" cy="106" r="2.5" />
      <Person x={180} y={140} shirt="saffron" hair="short" skin="deep" reach={[-16, 2]}>
        <Phone x={150} y={62} w={18} h={30}>
          <path className="site-illo__star" d="M159 72l2 4l4 .6l-3 3l.7 4l-3.7-2l-3.7 2l.7-4l-3-3l4-.6z" />
        </Phone>
      </Person>
      <path className="site-illo__heart" d="M206 46c-4-6-12-2-9 4l9 8l9-8c3-6-5-10-9-4z" />
    </>
  ),
  /* One switch in the back office changes the menu on the phone, the kiosk and the counter. */
  sync: (
    <>
      <rect className="site-illo__device" x="20" y="40" width="80" height="58" rx="5" />
      <rect className="site-illo__screen" x="25" y="45" width="70" height="46" rx="2" />
      <Lines x={31} y={52} widths={[36, 28, 32]} gap={12} />
      <rect className="site-illo__toggle" x="72" y="50" width="16" height="8" rx="4" />
      <circle className="site-illo__toggle-knob" cx="76" cy="54" r="3" />
      <rect className="site-illo__toggle site-illo__toggle--on" x="72" y="62" width="16" height="8" rx="4" />
      <circle className="site-illo__toggle-knob" cx="84" cy="66" r="3" />
      <rect className="site-illo__toggle site-illo__toggle--on" x="72" y="74" width="16" height="8" rx="4" />
      <circle className="site-illo__toggle-knob" cx="84" cy="78" r="3" />
      <rect className="site-illo__table-leg" x="56" y="98" width="8" height="12" />
      <rect className="site-illo__table" x="40" y="110" width="40" height="5" rx="2" />
      <path className="site-illo__flow" d="M106 70c16 0 16-34 32-34M106 70h32M106 70c16 0 16 34 32 34" />
      <Phone x={144} y={22} w={20} h={32} />
      <rect className="site-illo__device" x="146" y="60" width="44" height="28" rx="4" />
      <rect className="site-illo__screen" x="150" y="64" width="36" height="20" rx="2" />
      <rect className="site-illo__device" x="146" y="94" width="30" height="42" rx="4" />
      <rect className="site-illo__screen" x="150" y="98" width="22" height="24" rx="2" />
      <Check x={206} y={74} />
    </>
  ),
  /* A restaurant owner sends the first message. */
  hello: (
    <>
      <Bubble x={112} y={24} w={80}>
        <Lines x={120} y={32} widths={[60, 40]} />
      </Bubble>
      <Bubble x={140} y={66} w={60} tone="green">
        <Lines x={148} y={74} widths={[40, 26]} />
      </Bubble>
      <Person x={72} y={140} shirt="ink" hair="short" reach={[16, -10]}>
        <Phone x={88} y={68} w={18} h={30} />
      </Person>
    </>
  ),
  /* Two people look at the demo on a laptop together. */
  demo: (
    <>
      <Table x={50} y={104} w={140} />
      <path className="site-illo__device" d="M88 104h64l6 -4h-76z" />
      <rect className="site-illo__device" x="92" y="62" width="56" height="38" rx="3" />
      <rect className="site-illo__screen" x="96" y="66" width="48" height="30" rx="2" />
      <QrStand x={110} y={92} />
      <path className="site-illo__flow" d="M118 82h10" />
      <rect className="site-illo__ticket" x="130" y="72" width="10" height="18" rx="1" />
      <Person x={60} y={104} shirt="green" hair="long" seated />
      <Person x={180} y={104} shirt="saffron" hair="short" skin="deep" seated />
    </>
  ),
  /* The first table is ready: a QR code, a plate and a drink. */
  live: (
    <>
      <Table x={50} y={96} w={140} />
      <QrStand x={150} y={96} />
      <Plate x={96} y={94} r={14} food="green" />
      <Cup x={124} y={96} />
      <path className="site-illo__spark" d="M190 36l4 8l8 4l-8 4l-4 8l-4-8l-8-4l8-4z" />
      <path className="site-illo__spark site-illo__spark--small" d="M44 48l2.5 5l5 2.5l-5 2.5l-2.5 5l-2.5-5l-5-2.5l5-2.5z" />
    </>
  ),
  /* The Servana team at the door, ready to talk. */
  welcome: (
    <>
      <rect className="site-illo__wall" x="130" y="36" width="84" height="104" rx="6" />
      <rect className="site-illo__door" x="152" y="64" width="40" height="76" rx="4" />
      <Person x={96} y={140} shirt="green" hair="hijab" reach={[12, -30]} />
      <Bubble x={20} y={30} w={56} tone="green">
        <Lines x={28} y={38} widths={[38, 24]} />
      </Bubble>
    </>
  ),
};
