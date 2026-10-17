import { LABEL_TEXT, type AnomalyLabel } from "@/lib/anomaly/rules";

/** The owner's label on a flagged shift, or that it has none yet. */
export function LabelBadge({ label }: { label: AnomalyLabel | null }) {
  if (!label) return <span className="crm-status">Belum dinilai</span>;
  return (
    <span className="crm-status" data-tone={label === "wajar" ? "good" : "warn"}>
      {LABEL_TEXT[label]}
    </span>
  );
}
