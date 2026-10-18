"use client";

import { useId, useState } from "react";
import {
  SELECTION_LIMIT,
  describeRange,
  guestRuleSentence,
  rangeFromRule,
  ruleFromRange,
  type SelectionRule,
} from "@/lib/menu/selection-rule";
import { defaultLocale, getOrderingCopy } from "@/lib/ordering/copy";

type Choice = "one" | "skip-one" | "some" | "must-some";

const CHOICES: { value: Choice; label: string; rule: Pick<SelectionRule, "required" | "multiple"> }[] = [
  { value: "one", label: "Wajib pilih satu", rule: { required: true, multiple: false } },
  { value: "skip-one", label: "Boleh dilewati, pilih satu", rule: { required: false, multiple: false } },
  { value: "some", label: "Boleh pilih beberapa", rule: { required: false, multiple: true } },
  { value: "must-some", label: "Wajib pilih beberapa", rule: { required: true, multiple: true } },
];

const choiceOf = (rule: SelectionRule): Choice =>
  CHOICES.find((choice) => choice.rule.required === rule.required && choice.rule.multiple === rule.multiple)!.value;

const guestCopy = getOrderingCopy(defaultLocale);

/**
 * The selection rule of a customization group in plain words ("Wajib pilih satu", "Boleh dilewati,
 * pilih satu", "Boleh pilih beberapa" with a limit), with "Yang tamu lihat" saying back what the
 * guest sees. Submits `minSelect` and `maxSelect`.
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
  const chosen = choiceOf(rule);

  return (
    <div className="studio-rule admin-span">
      <fieldset className="studio-rule-question">
        <legend>Aturan pilihan</legend>
        <div className="studio-rule-choices">
          {CHOICES.map((choice) => (
            <label key={choice.value}>
              <input type="radio" name={`${id}-rule`} checked={chosen === choice.value} onChange={() => change(choice.rule)} disabled={disabled} />
              <span>{choice.label}</span>
            </label>
          ))}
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
        <strong>{describeRange(range.min, range.max)}.</strong> Yang tamu lihat: {guestRuleSentence(range.min, range.max, guestCopy)}
      </p>
      <input type="hidden" name="minSelect" value={range.min} />
      <input type="hidden" name="maxSelect" value={range.max} />
    </div>
  );
}
