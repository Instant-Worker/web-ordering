"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  describeRange,
  guestRuleSentence,
  rangeFromRule,
  ruleFromRange,
  ruleProblem,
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
 *
 * A rule that needs counts ("beberapa") is one change: picking it fills in default counts, and the
 * person goes on to type their own. The hidden fields therefore keep the rule last committed until
 * focus leaves the rule or the form is submitted, so a form that saves itself never stores the
 * default counts on the way, or a half-typed count (#268). A rule without counts commits at once. Committing fires a `change`
 * event on the form, which is what a form that saves itself listens for.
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
  // Counts typed out of range are named, not pulled in silently, and are never saved (#449).
  const problem = ruleProblem(rule);
  const typed = rangeFromRule(rule);
  // What minSelect and maxSelect send: the rule as last committed.
  const [committed, setCommitted] = useState(typed);
  const range = problem ? committed : typed;
  const pending = !problem && (committed.min !== range.min || committed.max !== range.max);
  const root = useRef<HTMLDivElement>(null);
  const [commits, setCommits] = useState(0);
  const commit = (next: { min: number; max: number }) => {
    setCommitted(next);
    setCommits((count) => count + 1);
  };
  // A choice with counts picked by a tap takes focus to its first count, so the rule commits when
  // focus leaves it (tapping a radio's label does not focus the radio in every phone browser). Arrow
  // keys move between the choices as usual.
  const tapped = useRef(false);
  const [focusCounts, setFocusCounts] = useState(0);
  useEffect(() => {
    if (focusCounts > 0) root.current?.querySelector<HTMLInputElement>(".studio-rule-counts input")?.focus();
  }, [focusCounts]);
  // Leaving with the rule still being filled in keeps it as it stands (#295 review): on unmount the
  // hidden fields take the shown rule directly (a state update would not land any more); when the
  // page is hidden (app switch, phone back), it commits.
  const minField = useRef<HTMLInputElement>(null);
  const maxField = useRef<HTMLInputElement>(null);
  const shown = useRef(range);
  useEffect(() => {
    shown.current = range;
  });
  const problemRef = useRef(problem);
  useEffect(() => {
    problemRef.current = problem;
  });
  // A layout effect: its cleanup runs while React removes the tree, before any passive cleanup, so
  // before the form's own unmount (a passive effect) reads the fields.
  useLayoutEffect(() => {
    const min = minField.current;
    const max = maxField.current;
    return () => {
      if (min) min.value = String(shown.current.min);
      if (max) max.value = String(shown.current.max);
    };
  }, []);
  // Enter in a count submits the form with focus still in the rule, so no blur commits it (#295
  // review): the form's submit writes the shown rule into the fields first. A native listener on the
  // form runs before React's onSubmit, which is delegated to the root; ActionForm and AutoSaveForm
  // both read the fields there. It sets the committed rule without the change event: the submit is
  // already the save.
  useEffect(() => {
    const form = minField.current?.form;
    if (!form) return;
    const flush = (event: Event) => {
      // Counts out of range stop the save; the line under them says why, and focus goes to them.
      if (problemRef.current) {
        event.preventDefault();
        event.stopPropagation();
        root.current?.querySelector<HTMLInputElement>(".studio-rule-counts input[aria-invalid]")?.focus();
        return;
      }
      if (minField.current) minField.current.value = String(shown.current.min);
      if (maxField.current) maxField.current.value = String(shown.current.max);
      setCommitted(shown.current);
    };
    form.addEventListener("submit", flush, { capture: true });
    return () => form.removeEventListener("submit", flush, { capture: true });
  }, []);
  const commitRef = useRef(() => {});
  useEffect(() => {
    commitRef.current = () => {
      if (pending) commit(range);
    };
  });
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") commitRef.current();
    };
    const onPageHide = () => commitRef.current();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);
  // After the hidden fields hold the committed rule, tell the form it changed.
  useEffect(() => {
    if (commits > 0) root.current?.dispatchEvent(new Event("change", { bubbles: true }));
  }, [commits]);
  const change = (patch: Partial<SelectionRule>) => setRule((current) => ({ ...current, ...patch }));
  const count = (value: string) => Number.parseInt(value, 10) || 0;
  const chosen = choiceOf(rule);

  return (
    <div
      ref={root}
      className="studio-rule admin-span"
      onBlur={(event) => {
        // Moving between the rule's own choices and counts is still the same change.
        if (pending && !event.currentTarget.contains(event.relatedTarget as Node | null)) commit(range);
      }}
    >
      <fieldset className="studio-rule-question">
        <legend>Aturan pilihan</legend>
        <div className="studio-rule-choices" onPointerDown={() => (tapped.current = true)}>
          {CHOICES.map((choice) => (
            <label key={choice.value}>
              <input
                type="radio"
                name={`${id}-rule`}
                checked={chosen === choice.value}
                onChange={() => {
                  change(choice.rule);
                  // No counts to wait for: this choice is the whole change.
                  if (!choice.rule.multiple) commit(rangeFromRule({ ...rule, ...choice.rule }));
                  else if (tapped.current) setFocusCounts((count) => count + 1);
                  tapped.current = false;
                }}
                disabled={disabled}
              />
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
                value={rule.atLeast}
                onChange={(event) => change({ atLeast: count(event.target.value) })}
                aria-invalid={problem?.startsWith("Paling sedikit") || undefined}
                aria-describedby={problem ? `${id}-problem` : undefined}
                disabled={disabled}
              />
            </label>
          )}
          <label>
            Paling banyak
            <input
              type="number"
              inputMode="numeric"
              value={rule.atMost}
              onChange={(event) => change({ atMost: count(event.target.value) })}
              aria-invalid={problem?.startsWith("Paling banyak") || undefined}
              aria-describedby={problem ? `${id}-problem` : undefined}
              disabled={disabled}
            />
          </label>
        </div>
      )}
      {problem ? (
        <p id={`${id}-problem`} className="admin-field-error" role="alert">
          {problem} Belum disimpan.
        </p>
      ) : (
        <p className="studio-rule-preview" aria-live="polite">
          <strong>{describeRange(range.min, range.max)}.</strong> Yang tamu lihat: {guestRuleSentence(range.min, range.max, guestCopy)}
          {pending && <span className="admin-muted"> Disimpan setelah jumlahnya selesai diisi.</span>}
        </p>
      )}
      <input ref={minField} type="hidden" name="minSelect" value={committed.min} />
      <input ref={maxField} type="hidden" name="maxSelect" value={committed.max} />
    </div>
  );
}
