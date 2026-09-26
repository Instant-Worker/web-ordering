"use client";

import { useMemo, useState } from "react";
import { Copy, Plus, X } from "lucide-react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";
import { DAY_NAMES, RANGES_PER_DAY_MAX, hoursProblem, minutes, type HoursRange } from "@/server/stores/hours";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

interface Row extends HoursRange {
  key: number;
}

let nextKey = 1;
const withKeys = (ranges: HoursRange[]): Row[] => ranges.map((range) => ({ ...range, key: nextKey++ }));

/** The same ranges in any order compare equal, so a saved week reads as saved. */
function canonical(ranges: readonly HoursRange[]): string {
  return ranges
    .map(({ day, open, close }) => `${day} ${open} ${close}`)
    .sort()
    .join(",");
}

/** Bars for one day on a 24-hour strip. A range past midnight is drawn to the end of the day. */
function Timeline({ ranges }: { ranges: Row[] }) {
  return (
    <div className="studio-timeline" aria-hidden="true">
      {ranges.map((range) => {
        const start = minutes(range.open);
        let end = minutes(range.close);
        if (Number.isNaN(start) || Number.isNaN(end)) return null;
        if (end <= start) end = 1440;
        return <span key={range.key} style={{ left: `${(start / 1440) * 100}%`, width: `${((end - start) / 1440) * 100}%` }} />;
      })}
    </div>
  );
}

/**
 * The week's opening hours. Each day holds up to four ranges (for a split shift); a close time before the
 * open time runs past midnight. Problems show while typing, with the same rule the server applies.
 */
export function HoursEditor({
  action,
  fields,
  initial,
  disabled,
  label = "Jam buka",
  emptyText = "Belum ada jam buka, jadi toko dianggap selalu buka. Tambahkan jam di hari mana saja.",
  saveLabel = "Simpan jam buka",
  resetLabel,
}: {
  action: Action;
  /** Hidden fields sent with the ranges, such as the store or dish id. */
  fields: Record<string, string>;
  initial: HoursRange[];
  disabled?: boolean;
  label?: string;
  emptyText?: string;
  saveLabel?: string;
  /** Shows a button that submits `intent=reset`, for a store that should follow the merchant again. */
  resetLabel?: string;
}) {
  const [rows, setRows] = useState<Row[]>(() => withKeys(initial));
  const problem = useMemo(() => hoursProblem(rows), [rows]);
  const payload = JSON.stringify(rows.map(({ day, open, close }) => ({ day, open, close })));
  const dirty = canonical(rows) !== canonical(initial);

  const update = (key: number, patch: Partial<HoursRange>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const add = (day: number) =>
    setRows((current) => {
      const last = current.filter((row) => row.day === day).at(-1);
      const range = last ? { day, open: last.close, close: "23:00" } : { day, open: "10:00", close: "22:00" };
      return [...current, ...withKeys([range])];
    });
  const copyToAll = (day: number) =>
    setRows((current) => {
      const source = current.filter((row) => row.day === day);
      return withKeys(
        [1, 2, 3, 4, 5, 6, 7].flatMap((target) => source.map(({ open, close }) => ({ day: target, open, close }))),
      );
    });

  return (
    <ActionForm action={action} className="admin-form" aria-label={label}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <input type="hidden" name="ranges" value={payload} />
      {rows.length === 0 && (
        <p className="studio-empty">{emptyText}</p>
      )}
      <div className="studio-week">
        {DAY_NAMES.map((name, index) => {
          const day = index + 1;
          const dayRows = rows.filter((row) => row.day === day);
          return (
            <div key={day} className="studio-day" role="group" aria-label={name}>
              <strong>{name}</strong>
              <div className="studio-day-ranges">
                <Timeline ranges={dayRows} />
                {dayRows.length === 0 && <span className="admin-muted">Tutup</span>}
                {dayRows.map((row) => (
                  <div key={row.key} className="studio-range">
                    <input
                      type="time"
                      aria-label={`${name} buka`}
                      value={row.open}
                      onChange={(event) => update(row.key, { open: event.target.value })}
                      disabled={disabled}
                      required
                    />
                    <span aria-hidden="true">–</span>
                    <input
                      type="time"
                      aria-label={`${name} tutup`}
                      value={row.close}
                      onChange={(event) => update(row.key, { close: event.target.value })}
                      disabled={disabled}
                      required
                    />
                    {row.close && row.open && row.close < row.open && <span className="studio-chip" data-tone="accent">lewat tengah malam</span>}
                    {!disabled && (
                      <button
                        type="button"
                        className="admin-button admin-button-quiet studio-icon-button"
                        aria-label={`Hapus jam ${name} ${row.open}–${row.close}`}
                        onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
                {!disabled && (
                  <div className="studio-day-actions">
                    {dayRows.length < RANGES_PER_DAY_MAX && (
                      <button type="button" className="admin-button admin-button-quiet" onClick={() => add(day)}>
                        <Plus size={16} aria-hidden="true" /> {dayRows.length ? "Tambah shift" : "Buka hari ini"}
                      </button>
                    )}
                    {dayRows.length > 0 && (
                      <button type="button" className="admin-button admin-button-quiet" onClick={() => copyToAll(day)}>
                        <Copy size={16} aria-hidden="true" /> Salin ke semua hari
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {problem && (
        <p className="admin-error" role="alert">
          {problem}
        </p>
      )}
      {!disabled && (
        <div className="studio-form-actions">
          <SubmitButton>{saveLabel}</SubmitButton>
          {resetLabel && (
            <SubmitButton variant="quiet" name="intent" value="reset">
              {resetLabel}
            </SubmitButton>
          )}
          {dirty && !problem && <span className="studio-chip" data-tone="warning">Belum disimpan</span>}
          {rows.length > 0 && (
            <button type="button" className="admin-button admin-button-quiet" onClick={() => setRows([])}>
              Hapus semua jam
            </button>
          )}
        </div>
      )}
    </ActionForm>
  );
}
