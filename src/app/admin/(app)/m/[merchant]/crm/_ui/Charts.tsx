import type { CSSProperties } from "react";
import { formatIdr, formatNumber } from "./format";

interface DailyPoint {
  day: string;
  memberOrders: number;
  newMembers: number;
  memberRevenue: number;
}

/**
 * Member orders per day as bars, new members as a line on top. Bars grow from the baseline one
 * after another and the line draws itself, so the eye follows time from left to right.
 */
export function DailyChart({ data }: { data: DailyPoint[] }) {
  const width = 640;
  const height = 180;
  const pad = { top: 12, right: 8, bottom: 22, left: 8 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const maxOrders = Math.max(1, ...data.map((d) => d.memberOrders));
  const maxNew = Math.max(1, ...data.map((d) => d.newMembers));
  const step = innerW / Math.max(1, data.length);
  const barW = Math.max(2, step * 0.62);
  const points = data
    .map((d, i) => `${pad.left + i * step + step / 2},${pad.top + innerH - (d.newMembers / maxNew) * innerH}`)
    .join(" ");
  const label = (day: string) => {
    const [, month, date] = day.split("-");
    return `${Number(date)}/${Number(month)}`;
  };
  const totalOrders = data.reduce((s, d) => s + d.memberOrders, 0);
  const totalNew = data.reduce((s, d) => s + d.newMembers, 0);
  return (
    <figure style={{ margin: 0 }}>
      <svg className="crm-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${formatNumber(totalOrders)} pesanan pelanggan terdaftar dan ${formatNumber(totalNew)} pelanggan terdaftar baru dalam ${data.length} hari`}>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="grid" x1={pad.left} x2={width - pad.right} y1={pad.top + innerH * f} y2={pad.top + innerH * f} />
        ))}
        {data.map((d, i) => {
          const h = (d.memberOrders / maxOrders) * innerH;
          return (
            <rect
              key={d.day}
              className="bar"
              style={{ "--i": i } as CSSProperties}
              x={pad.left + i * step + (step - barW) / 2}
              y={pad.top + innerH - h}
              width={barW}
              height={Math.max(h, d.memberOrders ? 1 : 0)}
              rx={Math.min(3, barW / 2)}
            >
              <title>{`${label(d.day)}: ${d.memberOrders} pesanan pelanggan terdaftar, ${d.newMembers} pelanggan terdaftar baru, ${formatIdr(d.memberRevenue)}`}</title>
            </rect>
          );
        })}
        {data.length > 1 && <polyline className="line" points={points} pathLength={1} />}
        {data.map((d, i) =>
          i % Math.ceil(data.length / 6) === 0 ? (
            <text key={d.day} className="axis" x={pad.left + i * step + step / 2} y={height - 6} textAnchor="middle">
              {label(d.day)}
            </text>
          ) : null,
        )}
      </svg>
      <ul className="crm-legend">
        <li style={{ "--swatch": "var(--crm-accent)" } as CSSProperties}>Pesanan pelanggan terdaftar</li>
        <li style={{ "--swatch": "var(--crm-warm)" } as CSSProperties}>Pelanggan terdaftar baru</li>
      </ul>
    </figure>
  );
}

/**
 * One bar per point, growing from the baseline left to right like `DailyChart`. Each bar names its
 * point and value on hover; `axis` labels every n-th point so the axis stays readable at phone width.
 */
export function BarChart({
  data,
  label,
  axisEvery = Math.max(1, Math.ceil(data.length / 7)),
}: {
  data: { key: string; axis: string; value: number; title: string }[];
  label: string;
  axisEvery?: number;
}) {
  const width = 640;
  const height = 180;
  const pad = { top: 12, right: 8, bottom: 22, left: 8 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...data.map((d) => d.value));
  const step = innerW / Math.max(1, data.length);
  const barW = Math.max(2, Math.min(56, step * 0.62));
  return (
    <svg className="crm-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} className="grid" x1={pad.left} x2={width - pad.right} y1={pad.top + innerH * f} y2={pad.top + innerH * f} />
      ))}
      {data.map((d, i) => {
        const h = (d.value / max) * innerH;
        return (
          <rect
            key={d.key}
            className="bar"
            style={{ "--i": i } as CSSProperties}
            x={pad.left + i * step + (step - barW) / 2}
            y={pad.top + innerH - h}
            width={barW}
            height={Math.max(h, d.value ? 1 : 0)}
            rx={Math.min(3, barW / 2)}
          >
            <title>{d.title}</title>
          </rect>
        );
      })}
      {data.map((d, i) =>
        i % axisEvery === 0 ? (
          <text key={d.key} className="axis" x={pad.left + i * step + step / 2} y={height - 6} textAnchor="middle">
            {d.axis}
          </text>
        ) : null,
      )}
    </svg>
  );
}

/** One horizontal bar per row, filled to its share of the largest. */
export function Meters({ rows }: { rows: { label: string; value: number; display: string; color?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div>
      {rows.map((row, i) => (
        <div className="crm-meter" key={row.label}>
          <span>{row.label}</span>
          <span className="crm-meter-track" aria-hidden="true">
            <span className="crm-meter-fill" style={{ "--value": row.value / max, "--swatch": row.color, "--i": i } as CSSProperties} />
          </span>
          <span className="crm-meter-value">{row.display}</span>
        </div>
      ))}
    </div>
  );
}

/** Shares of a whole as one stacked bar with a legend. */
export function StackBar({ parts, label }: { parts: { label: string; value: number; color: string }[]; label: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  return (
    <div>
      <div className="crm-stack" role="img" aria-label={`${label}: ${parts.map((p) => `${p.label} ${p.value}`).join(", ")}`}>
        {parts.map((p, i) =>
          p.value > 0 ? <span key={p.label} style={{ width: `${(p.value / Math.max(total, 1)) * 100}%`, "--swatch": p.color, "--i": i } as CSSProperties} /> : null,
        )}
      </div>
      <ul className="crm-legend">
        {parts.map((p) => (
          <li key={p.label} style={{ "--swatch": p.color } as CSSProperties}>
            {p.label} · {formatNumber(p.value)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Progress toward a goal as a ring, e.g. spend toward the next tier. */
export function Ring({ value, color, title, caption }: { value: number; color: string; title: string; caption: string }) {
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div className="crm-ring" style={{ "--value": clamped, "--ring": color } as CSSProperties}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="track" cx="60" cy="60" r="50" pathLength={100} />
        <circle className="progress" cx="60" cy="60" r="50" pathLength={100} />
      </svg>
      <p className="crm-ring-label">
        <strong>{title}</strong>
        {caption}
      </p>
    </div>
  );
}
