import type { CSSProperties, ReactNode } from "react";
import { Bubble, Check, Cup, Lines, Person, Phone, Plate, QrStand, Table } from "./Illustrations";

/**
 * The order-to-meal story as six looping beats: the guest orders, scans the QR, the payment goes
 * through, the payment is confirmed, the order is created at the counter, and the food is ready.
 * The scenes are decorative (the numbered captions carry the meaning). Motion is in marketing.css,
 * driven by the shared motion tokens, and stops on a readable frame under reduced motion.
 */
export type PayFlowCopy = { eyebrow: string; title: string; body: string; label: string; steps: { title: string; body: string }[] };

const beats: ReactNode[] = [
  /* 1. The guest orders from the phone. */
  <>
    <Table x={40} y={104} w={120} />
    <Person x={70} y={140} shirt="saffron" hair="long" reach={[22, -8]}>
      <Phone x={96} y={52} w={20} h={34} />
    </Person>
    <Bubble x={124} y={22} w={72}>
      <Plate x={160} y={42} r={11} food="tomato" />
    </Bubble>
  </>,
  /* 2. The guest scans the QR on the table. */
  <>
    <Table x={24} y={104} w={130} />
    <g transform="translate(160 104) scale(2.2)">
      <QrStand x={0} y={0} />
    </g>
    <Person x={58} y={140} shirt="green" hair="short" reach={[28, -6]}>
      <Phone x={88} y={54} w={22} h={36}>
        <rect className="payflow__scan" x={91} y={62} width="16" height="2.5" rx="1.25" />
      </Phone>
    </Person>
    <path className="site-illo__flow" d="M114 70C128 62 142 66 150 72" />
  </>,
  /* 3. The payment goes through. */
  <>
    <Phone x={92} y={20} w={56} h={108}>
      <rect className="site-illo__tile" x={100} y={34} width={40} height={26} rx="4" />
      <Lines x={100} y={68} widths={[34, 22]} />
    </Phone>
    <g className="payflow__pop" transform="translate(120 100)">
      <g transform="scale(2.2)">
        <Check x={0} y={0} />
      </g>
    </g>
    <path className="site-illo__spark payflow__spark" d="M58 40l3 6l6 3l-6 3l-3 6l-3-6l-6-3l6-3z" />
    <path className="site-illo__spark--small payflow__spark" d="M186 56l2 4l4 2l-4 2l-2 4l-2-4l-4-2l4-2z" />
  </>,
  /* 4. The payment is confirmed. */
  <>
    <Phone x={26} y={46} w={30} h={52}>
      <Lines x={31} y={58} widths={[20, 14]} />
    </Phone>
    <path className="site-illo__flow" d="M62 72H92" />
    <rect className="site-illo__ticket" x={98} y={22} width={92} height={104} rx="8" />
    <Lines x={110} y={38} widths={[50, 66, 40]} gap={9} />
    <g className="payflow__pop" transform="translate(166 102)">
      <g transform="scale(1.4)">
        <Check x={0} y={0} />
      </g>
    </g>
  </>,
  /* 5. The order is created and the kitchen ticket prints. */
  <>
    <rect className="site-illo__device" x={52} y={72} width={100} height={48} rx="8" />
    <rect className="site-illo__screen" x={64} y={84} width={76} height={6} rx="3" />
    <g className="payflow__slide">
      <rect className="site-illo__ticket" x={78} y={30} width={50} height={60} rx="3" />
      <Lines x={86} y={40} widths={[34, 26, 30, 20]} gap={8} />
    </g>
    <rect className="site-illo__device" x={46} y={88} width={112} height={10} rx="5" />
    <path className="site-illo__spark" d="M182 48l4 8l8 4l-8 4l-4 8l-4-8l-8-4l8-4z" />
  </>,
  /* 6. The food is ready and the guest eats. */
  <>
    <Table x={40} y={104} w={140} />
    <Person x={72} y={104} shirt="tomato" hair="hijab" seated />
    <g transform="translate(130 104) scale(1.5)">
      <Plate x={0} y={-4} r={12} food="saffron" />
    </g>
    <g transform="translate(168 104) scale(1.3)">
      <Cup x={0} y={0} />
    </g>
    <path className="payflow__steam" d="M126 64c-4-6 4-8 0-14M138 64c-4-6 4-8 0-14" />
    <path className="site-illo__heart payflow__pop" d="M192 40c-4-8-14-2-8 6l8 8l8-8c6-8-4-14-8-6z" />
  </>,
];

export function PayFlow({ copy }: { copy: PayFlowCopy }) {
  return (
    <ol className="payflow" aria-label={copy.label}>
      {copy.steps.map((step, i) => (
        <li key={step.title} className="payflow__beat" style={{ "--beat": i } as CSSProperties}>
          <svg className="site-illo payflow__scene" viewBox="0 0 240 150" aria-hidden="true" focusable="false">
            <ellipse className="site-illo__ground" cx="120" cy="140" rx="104" ry="7" />
            {beats[i] ?? beats[0]}
          </svg>
          <span className="payflow__num" aria-hidden="true">
            {i + 1}
          </span>
          <h3>{step.title}</h3>
          <p>{step.body}</p>
        </li>
      ))}
    </ol>
  );
}
