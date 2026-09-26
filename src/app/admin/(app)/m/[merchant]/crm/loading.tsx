import type { CSSProperties } from "react";

/** Shown while a CRM page loads: the shape of the page, shimmering, instead of a blank screen. */
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Memuat">
      <span className="crm-skeleton" style={{ "--h": "34px", width: "40%", marginBottom: 16 } as CSSProperties} />
      <div className="crm-grid crm-kpis">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="crm-skeleton" />
        ))}
      </div>
      <span className="crm-skeleton" style={{ "--h": "220px", marginTop: 12 } as CSSProperties} />
    </div>
  );
}
