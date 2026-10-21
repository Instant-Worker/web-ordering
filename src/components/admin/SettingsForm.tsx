"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";
import {
  lockedSettingNote,
  overMaxHint,
  SETTING_GROUPS,
  SHOWN_FIELDS,
  SHOWN_STORE_FIELDS,
  shownChoice,
  shownOptions,
  type SettingField,
  type SettingKey,
  type SettingValue,
  type SettingValues,
} from "@/server/settings/fields";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

interface SettingsFormProps {
  action: Action;
  /** Merchant defaults. For a store, these are what "follow all stores" means. */
  merchant: SettingValues;
  /** Store overrides; absent for the merchant form. */
  overrides?: Partial<Record<SettingKey, SettingValue>>;
  storeId?: string;
  version?: number;
  disabled?: boolean;
  /** Settings this viewer may see but not change (`lockedSettingKeys`); the server refuses them too. */
  locked?: readonly SettingKey[];
}

function describe(field: SettingField, value: SettingValue): string {
  const kind = field.kind;
  if ((value === null || value === "") && kind.type === "url") return "Tidak ada";
  if (value === null || value === "") return "Tidak dibatasi";
  if (kind.type === "bool") return value ? "Ya" : "Tidak";
  if (kind.type === "enum") {
    const shown = shownChoice(kind.options, String(value));
    return kind.options.find((option) => option.value === shown)?.label ?? String(value);
  }
  if (kind.type === "int" && kind.unit) return `${value} ${kind.unit}`;
  return String(value);
}

function Control({ field, value, disabled }: { field: SettingField; value: SettingValue; disabled?: boolean }) {
  const kind = field.kind;
  const id = `setting-${field.key}`;
  if (kind.type === "bool") {
    return (
      <label className="studio-switch">
        {/* Disabled with the checkbox: a locked yes/no must send nothing, not "false" (review of #391). */}
        <input type="hidden" name={field.key} value="false" disabled={disabled} />
        <input id={id} type="checkbox" name={field.key} value="true" defaultChecked={value === true} disabled={disabled} />
        <span className="studio-switch-track" aria-hidden="true" />
        <span className="admin-visually-hidden">{field.label}</span>
      </label>
    );
  }
  if (kind.type === "enum") {
    const options = shownOptions(kind.options);
    const stored = String(value ?? "");
    const shown = shownChoice(kind.options, stored);
    // A stored hidden choice shows as what it does; this marker keeps it unless another is picked.
    const kept = shown !== stored && <input type="hidden" name={`kept:${field.key}`} value={stored} disabled={disabled} />;
    if (options.length <= 3 && options.every((o) => o.label.length <= 26)) {
      return (
        <div className="studio-segments" role="radiogroup" aria-label={field.label}>
          {kept}
          {options.map((option) => (
            <label key={option.value}>
              <input type="radio" name={field.key} value={option.value} defaultChecked={shown === option.value} disabled={disabled} />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      );
    }
    return (
      <>
        {kept}
        <select id={id} name={field.key} defaultValue={shown} disabled={disabled}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </>
    );
  }
  if (kind.type === "int") {
    // A value saved before the field's maximum was lowered: say so here, not only when the page is saved.
    const hint = overMaxHint(field, value);
    return (
      <>
        <span className="studio-input-unit">
          <input
            id={id}
            name={field.key}
            type="number"
            inputMode="numeric"
            min={kind.min}
            max={kind.max}
            step={1}
            defaultValue={value === null ? "" : String(value)}
            placeholder={kind.optional ? "Tidak dibatasi" : undefined}
            disabled={disabled}
            aria-invalid={hint ? true : undefined}
            aria-describedby={hint ? `${id}-hint` : undefined}
          />
          {kind.unit && <span aria-hidden="true">{kind.unit}</span>}
        </span>
        {hint && (
          <>
            {/* What the field was shown with, so a save it blocks names the saved number (#267). */}
            <input type="hidden" name={`saved:${field.key}`} value={String(value)} />
            <small className="studio-setting-warning" id={`${id}-hint`}>
              {hint}
            </small>
          </>
        )}
      </>
    );
  }
  if (kind.type === "time") {
    return <input id={id} name={field.key} type="time" defaultValue={String(value ?? "")} disabled={disabled} />;
  }
  if (kind.type === "url") {
    // The server checks it again; type="url" only helps the phone keyboard and catches typos early.
    return (
      <input
        id={id}
        name={field.key}
        type="url"
        inputMode="url"
        maxLength={kind.max}
        defaultValue={String(value ?? "")}
        placeholder="https://"
        autoComplete="url"
        spellCheck={false}
        disabled={disabled}
      />
    );
  }
  return field.kind.type === "text" && field.kind.max > 60 ? (
    <textarea id={id} name={field.key} maxLength={field.kind.max} rows={2} defaultValue={String(value ?? "")} disabled={disabled} />
  ) : (
    <input
      id={id}
      name={field.key}
      type="text"
      maxLength={kind.max}
      defaultValue={String(value ?? "")}
      style={kind.upper ? { textTransform: "uppercase" } : undefined}
      disabled={disabled}
    />
  );
}

/** Serialises what the form would send, to count unsaved changes. */
function snapshot(form: HTMLFormElement | null): Map<string, string> {
  const result = new Map<string, string>();
  if (!form) return result;
  for (const [key, value] of new FormData(form)) {
    if (typeof value !== "string") continue;
    result.set(key, result.has(key) ? `${result.get(key)}|${value}` : value);
  }
  return result;
}

/** Settings whose submitted value or source differs; a setting's mode and value count once. */
function countChanges(before: Map<string, string>, after: Map<string, string>): number {
  const changed = new Set<string>();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (key === "storeId" || key === "version") continue;
    if (before.get(key) !== after.get(key)) changed.add(key.replace(/^mode:/, ""));
  }
  return changed.size;
}

/**
 * The ordering settings grouped by topic. For a store, every row can follow the merchant default or
 * hold its own value; the rows a store overrides are tinted so staff see at a glance what differs.
 * A bar at the bottom counts unsaved changes and stays in reach while scrolling.
 */
export function SettingsForm({ action, merchant, overrides, storeId, version, disabled, locked = [] }: SettingsFormProps) {
  const perStore = overrides !== undefined;
  // Settings no code reads yet are not shown (#368); the save reads the same list, so their values stay.
  const fields = perStore ? SHOWN_STORE_FIELDS : SHOWN_FIELDS;
  const groups = SETTING_GROUPS.filter((group) => fields.some((field) => field.group === group.id));
  const [own, setOwn] = useState<Set<SettingKey>>(() => new Set(Object.keys(overrides ?? {}) as SettingKey[]));
  const [changes, setChanges] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const initial = useRef<Map<string, string>>(new Map());
  const revision = JSON.stringify([merchant, overrides ?? null, version ?? null]);

  const recount = useCallback(() => setChanges(countChanges(initial.current, snapshot(anchor.current?.closest("form") ?? null))), []);

  // A save reloads the props; what is on screen is then the saved state.
  const [seenRevision, setSeenRevision] = useState(revision);
  if (seenRevision !== revision) {
    setSeenRevision(revision);
    setOwn(new Set(Object.keys(overrides ?? {}) as SettingKey[]));
  }
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      initial.current = snapshot(anchor.current?.closest("form") ?? null);
      setChanges(0);
    });
    return () => cancelAnimationFrame(frame);
  }, [revision]);

  useEffect(() => {
    const frame = requestAnimationFrame(recount);
    return () => cancelAnimationFrame(frame);
  }, [own, recount]);

  return (
    <ActionForm action={action} className="admin-form studio-settings-form" aria-label={perStore ? "Pengaturan toko" : "Pengaturan semua toko"}>
      <div ref={anchor} onInput={recount} onChange={recount}>
        {storeId && <input type="hidden" name="storeId" value={storeId} />}
        {version !== undefined && <input type="hidden" name="version" value={version} />}
        <ul className="studio-anchor-nav" aria-label="Kelompok pengaturan">
          {groups.map((group) => (
            <li key={group.id}>
              <a href={`#grup-${group.id}`}>{group.title}</a>
            </li>
          ))}
        </ul>
        {groups.map((group) => {
          const inGroup = fields.filter((field) => field.group === group.id);
          return (
            <section key={group.id} id={`grup-${group.id}`} className="studio-section studio-settings-group" aria-labelledby={`judul-${group.id}`}>
              <header>
                <h2 id={`judul-${group.id}`}>{group.title}</h2>
              </header>
              {inGroup.map((field) => {
                const isOwn = perStore && own.has(field.key);
                const fieldDisabled = disabled || locked.includes(field.key);
                const value = perStore ? (isOwn ? (overrides?.[field.key] ?? merchant[field.key]) : merchant[field.key]) : merchant[field.key];
                return (
                  <div key={field.key} className="studio-setting" data-overridden={isOwn}>
                    <div>
                      <label className="studio-setting-label" htmlFor={`setting-${field.key}`}>
                        {field.label}
                      </label>
                      {field.help && <small>{field.help}</small>}
                      {!disabled && locked.includes(field.key) && <small className="admin-muted">{lockedSettingNote(field)}</small>}
                      {perStore && (
                        <span className="studio-source">
                          <input type="hidden" name={`mode:${field.key}`} value={isOwn ? "own" : "inherit"} />
                          <button
                            type="button"
                            className="studio-source-toggle"
                            aria-pressed={isOwn}
                            disabled={fieldDisabled}
                            onClick={() =>
                              setOwn((current) => {
                                const next = new Set(current);
                                if (next.has(field.key)) next.delete(field.key);
                                else next.add(field.key);
                                return next;
                              })
                            }
                          >
                            {isOwn ? "Khusus toko ini · kembalikan ke default" : "Ikut default semua toko · ubah untuk toko ini"}
                          </button>
                        </span>
                      )}
                    </div>
                    <div className="studio-setting-control" key={isOwn ? "own" : "inherit"}>
                      {perStore && !isOwn ? (
                        <p className="studio-inherited" id={`setting-${field.key}`}>
                          {describe(field, merchant[field.key])}
                        </p>
                      ) : (
                        <Control field={field} value={value} disabled={fieldDisabled} />
                      )}
                    </div>
                  </div>
                );
              })}
            </section>
          );
        })}
        {!disabled && (
          <div className="studio-sticky-save" data-dirty={changes > 0}>
            <p aria-live="polite">
              {changes > 0 ? (
                <>
                  <span className="studio-dot" data-live="true" aria-hidden="true" /> {changes} perubahan belum disimpan
                </>
              ) : (
                <span className="admin-muted">Semua tersimpan</span>
              )}
            </p>
            <SubmitButton>Simpan pengaturan</SubmitButton>
          </div>
        )}
      </div>
    </ActionForm>
  );
}
