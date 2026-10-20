import type { CSSProperties } from "react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { DEFAULT_THRESHOLDS, formatThreshold, SIGNAL_RULES, THRESHOLD_SIGNALS, type Signal, type ThresholdSignal } from "@/lib/anomaly/rules";
import type { thresholdPanel } from "@/server/anomaly/shifts";
import { resetThresholdsAction, saveThresholdsAction } from "./actions";

export const SIGNAL_NAME: Record<Signal, string> = {
  void_after_print: "Item dibatalkan",
  manual_discount: "Diskon manual",
  cash_difference: "Selisih kas",
  void_in_window: "Item dibatalkan dalam 2 menit",
};

const HINT: Record<ThresholdSignal, string> = {
  void_after_print: "Jumlah item per shift, 1 sampai 50.",
  manual_discount: "Rupiah per shift.",
  cash_difference: "Rupiah, kurang atau lebih.",
};

const day = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "Asia/Jakarta" });

/** "Ambang peringatan": what starts a warning, who changed it and back to the defaults (ADR-053). */
export function ThresholdPanel({
  slug,
  panel,
  canEdit,
  lockedReason,
}: {
  slug: string;
  panel: Awaited<ReturnType<typeof thresholdPanel>>;
  canEdit: boolean;
  /** Shown instead of the edit form to staff who may label shifts but not change the thresholds. */
  lockedReason?: string;
}) {
  const anyChanged = THRESHOLD_SIGNALS.some((s) => panel.changed[s]);
  return (
    <section className="crm-card crm-section crm-rise" style={{ "--i": 12 } as CSSProperties} aria-labelledby="thresholds">
      <h2 id="thresholds">Ambang peringatan</h2>
      <ul className="anomaly-thresholds">
        {THRESHOLD_SIGNALS.map((signal) => (
          <li key={signal}>
            <span>{SIGNAL_NAME[signal]}</span>
            <strong>
              mulai {formatThreshold(signal, panel.values[signal])} {panel.changed[signal] ? "(diubah)" : "· bawaan"}
            </strong>
          </li>
        ))}
      </ul>
      {!canEdit && lockedReason && <p className="admin-muted">{lockedReason}</p>}
      {canEdit && (
        <details className="anomaly-edit">
          <summary>Ubah ambang</summary>
          <ActionForm action={saveThresholdsAction.bind(null, slug)} className="anomaly-threshold-form" aria-label="Ubah ambang peringatan">
            <div className="reports-fields">
              {THRESHOLD_SIGNALS.map((signal) => (
                <ActionField
                  key={signal}
                  name={signal}
                  label={SIGNAL_NAME[signal]}
                  hint={`${HINT[signal]} Bawaan ${formatThreshold(signal, DEFAULT_THRESHOLDS[signal])}.`}
                  defaultValue={String(panel.values[signal])}
                  inputMode="numeric"
                  required
                  {...(SIGNAL_RULES[signal].unit === "count" ? { type: "number", min: SIGNAL_RULES[signal].min, max: SIGNAL_RULES[signal].max, step: 1 } : { type: "text" })}
                />
              ))}
            </div>
            <div className="reports-actions">
              <SubmitButton>Simpan ambang</SubmitButton>
            </div>
          </ActionForm>
        </details>
      )}
      {canEdit && anyChanged && (
        <ActionForm action={resetThresholdsAction.bind(null, slug)} aria-label="Kembalikan ambang ke bawaan" confirm="Kembalikan semua ambang ke nilai bawaan?">
          <SubmitButton variant="quiet">Kembalikan ambang ke bawaan</SubmitButton>
        </ActionForm>
      )}
      <h3>Riwayat ambang</h3>
      {panel.history.length === 0 ? (
        <p className="admin-muted">Belum pernah diubah; semua memakai nilai bawaan.</p>
      ) : (
        <ul className="anomaly-history">
          {panel.history.map((change, i) => (
            <li key={i}>
              {day.format(change.changedAt)} · {change.changedByName ?? "Staf"}: {SIGNAL_NAME[change.signal].toLowerCase()} {formatThreshold(change.signal, change.previous)} →{" "}
              {change.value === null ? `bawaan (${formatThreshold(change.signal, DEFAULT_THRESHOLDS[change.signal])})` : formatThreshold(change.signal, change.value)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
