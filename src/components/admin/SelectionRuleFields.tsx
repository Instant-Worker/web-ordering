"use client";

import { useId, useState } from "react";
import {
  SELECTION_LIMIT,
  describeRange,
  rangeFromRule,
  ruleFromRange,
  type SelectionRule,
} from "@/lib/menu/selection-rule";

/**
 * The selection rule of a customization group as two plain questions, "must the guest choose?" and
 * "one or several?", with the resulting rule said back in words. Submits `minSelect` and `maxSelect`.
 */
export function SelectionRuleFields({
  min = 0,
  max = 1,
  disabled = false,
}: {
  min?: number;
  max?: number;
  disabled?: boolean;
}) {
  const id = useId();
  const [rule, setRule] = useState<SelectionRule>(() => ruleFromRange(min, max));
  const range = rangeFromRule(rule);
  const change = (patch: Partial<SelectionRule>) => setRule((current) => ({ ...current, ...patch }));
  const count = (value: string) => Number.parseInt(value, 10) || 0;

  return (
    <div className="studio-rule admin-span">
      <fieldset className="studio-rule-question">
        <legend>Tamu wajib memilih?</legend>
        <div className="studio-segments">
          <label>
            <input
              type="radio"
              name={`${id}-required`}
              checked={rule.required}
              onChange={() => change({ required: true })}
              disabled={disabled}
            />
            <span>Wajib</span>
          </label>
          <label>
            <input
              type="radio"
              name={`${id}-required`}
              checked={!rule.required}
              onChange={() => change({ required: false })}
              disabled={disabled}
            />
            <span>Boleh dilewati</span>
          </label>
        </div>
      </fieldset>
      <fieldset className="studio-rule-question">
        <legend>Berapa pilihan yang boleh diambil?</legend>
        <div className="studio-segments">
          <label>
            <input
              type="radio"
              name={`${id}-multiple`}
              checked={!rule.multiple}
              onChange={() => change({ multiple: false })}
              disabled={disabled}
            />
            <span>Satu saja</span>
          </label>
          <label>
            <input
              type="radio"
              name={`${id}-multiple`}
              checked={rule.multiple}
              onChange={() => change({ multiple: true })}
              disabled={disabled}
            />
            <span>Lebih dari satu</span>
          </label>
        </div>
      </fieldset>
      {rule.multiple && (
        <div className="studio-rule-counts studio-reveal">
          {rule.required && (
            <label>
              Paling sedikit
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={range.max}
                value={rule.atLeast}
                onChange={(event) => change({ atLeast: count(event.target.value) })}
                disabled={disabled}
              />
            </label>
          )}
          <label>
            Paling banyak
            <input
              type="number"
              inputMode="numeric"
              min={2}
              max={SELECTION_LIMIT}
              value={rule.atMost}
              onChange={(event) => change({ atMost: count(event.target.value) })}
              disabled={disabled}
            />
          </label>
        </div>
      )}
      <p className="studio-rule-preview" aria-live="polite">
        Yang tamu lihat: <strong>{describeRange(range.min, range.max)}</strong>
      </p>
      <input type="hidden" name="minSelect" value={range.min} />
      <input type="hidden" name="maxSelect" value={range.max} />
    </div>
  );
}
