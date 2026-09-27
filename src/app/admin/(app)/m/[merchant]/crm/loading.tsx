import type { CSSProperties } from "react";
import { ServingLoader } from "@/components/motion/ServingLoader";

/** Shown while a CRM page loads: numbers being cooked up in the pan, over the shape of the page. */
export default function Loading() {
  return (
    <div className="studio-loading" aria-busy="true">
      <ServingLoader scene="wok" label="Mengolah data pelanggan…" />
      <div aria-hidden="true">
        <span className="crm-skeleton" style={{ "--h": "34px", width: "40%", marginBottom: 16 } as CSSProperties} />
        <div className="crm-grid crm-kpis">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className="crm-skeleton" />
          ))}
        </div>
        <span className="crm-skeleton" style={{ "--h": "220px", marginTop: 12 } as CSSProperties} />
      </div>
    </div>
  );
}
