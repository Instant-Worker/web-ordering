"use client";

import { useContext, useId, useMemo, useState } from "react";
import { ActionForm, ActionStateContext, SubmitButton } from "@/components/admin/ActionForm";
import { platformConfigAction } from "../actions";

export interface ConfigRow {
  key: string;
  group: string;
  label: string;
  /** What the input starts with: the number as shown, or "1" and "0" for a switch. */
  initial: string;
  defaultShown: string;
  min: number;
  max: number;
  percent: boolean;
  switch: boolean;
  risky: boolean;
  editable: boolean;
  changed: boolean;
  source: string;
  updatedAt: string | null;
  history: { at: string; by: string; from: string; to: string; reason: string | null }[];
}

export interface ConfigGroup {
  id: string;
  title: string;
  note: string;
}

const switchWord = (row: ConfigRow, value: string) => (row.risky ? (value === "1" ? "Jalan" : "Dijeda") : value === "1" ? "Hidup" : "Mati");
const shownValue = (row: ConfigRow, value: string) => (row.switch ? switchWord(row, value) : row.percent ? `${value}%` : value);

/**
 * The Konfigurasi form: one save bar for the whole page that says what will change, a search box, and a reason
 * for each kill switch that is being changed (#1541). The server checks every value again.
 */
export function ConfigForm({ groups, rows }: { groups: ConfigGroup[]; rows: ConfigRow[] }) {
  const fresh = (list: ConfigRow[]) => Object.fromEntries(list.map((row) => [row.key, row.initial]));
  const [values, setValues] = useState<Record<string, string>>(() => fresh(rows));
  const [reasons, setReasons] = useState<Record<string, string>>({});
  // A save or a reset makes the page ask the server again: start from what is in force now, not from what was typed.
  const [seen, setSeen] = useState(rows);
  if (seen !== rows) {
    setSeen(rows);
    setValues(fresh(rows));
    setReasons({});
  }
  const [query, setQuery] = useState("");
  const searchId = useId();
  const changes = rows.filter((row) => row.editable && values[row.key] !== row.initial);
  const pausing = changes.some((row) => row.risky && values[row.key] === "0");
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => rows.filter((row) => !needle || row.label.toLowerCase().includes(needle)), [rows, needle]);

  return (
    <ActionForm
      action={platformConfigAction}
      className="config-form"
      aria-label="Konfigurasi platform"
      confirmIf={{ field: "pausing", pattern: "^1$", message: "Pekerjaan yang dijeda berhenti untuk semua merchant sampai dinyalakan lagi. Alasan yang Anda tulis masuk ke riwayat. Lanjutkan?" }}
    >
      <input type="hidden" name="pausing" value={pausing ? "1" : "0"} />
      <div className="config-search">
        <label htmlFor={searchId}>Cari pengaturan</label>
        <input id={searchId} type="search" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" placeholder="Misalnya: email, AI, komisi" />
      </div>

      {visible.length === 0 ? (
        <div className="config-empty" role="status">
          <p>
            <strong>Tidak ada pengaturan untuk &ldquo;{query}&rdquo;.</strong>
          </p>
          <p className="admin-muted">Coba kata lain, atau hapus pencarian.</p>
          <button type="button" className="admin-button admin-button-quiet" onClick={() => setQuery("")}>
            Hapus pencarian
          </button>
        </div>
      ) : (
        groups.map((group) => {
          const inGroup = visible.filter((row) => row.group === group.id);
          if (inGroup.length === 0) return null;
          return (
            <section key={group.id} id={group.id} className="studio-section" aria-labelledby={`${group.id}-title`}>
              <header>
                <div>
                  <h2 id={`${group.id}-title`}>{group.title}</h2>
                  <p>{group.note}</p>
                </div>
              </header>
              <ul className="platform-people">
                {inGroup.map((row) => {
                  const value = values[row.key] ?? row.initial;
                  const dirty = value !== row.initial;
                  const inputId = `${row.key}-input`;
                  const hintId = `${row.key}-hint`;
                  return (
                    <li key={row.key} className={dirty ? "config-row config-row-dirty" : "config-row"}>
                      <p className="config-source">
                        <span className="config-chip">{row.source}</span>
                        {row.changed && row.updatedAt ? <small className="admin-muted"> {row.updatedAt}</small> : null}
                      </p>
                      {!row.editable ? (
                        <p>
                          <strong>{row.label}</strong>
                          <br />
                          <span>{shownValue(row, row.initial)}</span>
                          <br />
                          <small className="admin-muted">Hanya dibaca. Bawaan {row.defaultShown}.</small>
                        </p>
                      ) : (
                        <div className="config-field">
                          <label htmlFor={inputId}>{row.label}</label>
                          {row.switch ? (
                            <select id={inputId} name={`v.${row.key}`} value={value} onChange={(event) => setValues({ ...values, [row.key]: event.target.value })} aria-describedby={hintId}>
                              <option value="1">{switchWord(row, "1")}</option>
                              <option value="0">{switchWord(row, "0")}</option>
                            </select>
                          ) : (
                            <input
                              id={inputId}
                              name={`v.${row.key}`}
                              value={value}
                              inputMode={row.percent ? "decimal" : "numeric"}
                              autoComplete="off"
                              aria-describedby={hintId}
                              onChange={(event) => setValues({ ...values, [row.key]: event.target.value })}
                            />
                          )}
                          <small id={hintId} className="admin-muted">
                            Bawaan {row.defaultShown}. {row.switch ? "" : `Antara ${row.min} dan ${row.max}.`}
                          </small>
                          {row.risky && (dirty || row.changed) ? (
                            <label className="config-reason">
                              Alasan (wajib)
                              <input name={`r.${row.key}`} value={reasons[row.key] ?? ""} maxLength={300} autoComplete="off" required={dirty} placeholder="Misalnya: gangguan di penyedia pembayaran" onChange={(event) => setReasons({ ...reasons, [row.key]: event.target.value })} />
                            </label>
                          ) : null}
                          {row.changed ? (
                            <SubmitButton variant="quiet" name="reset" value={row.key}>
                              Kembalikan ke bawaan
                            </SubmitButton>
                          ) : null}
                        </div>
                      )}
                      {row.history.length > 0 ? (
                        <details className="config-history">
                          <summary>Riwayat</summary>
                          <ol>
                            {row.history.map((entry, index) => (
                              <li key={index}>
                                {entry.at} · {entry.by}: {entry.from} menjadi {entry.to}
                                {entry.reason ? ` (${entry.reason})` : ""}
                              </li>
                            ))}
                          </ol>
                        </details>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}

      <SaveBar
        changes={changes.map((row) => ({ key: row.key, label: row.label, from: shownValue(row, row.initial), to: shownValue(row, values[row.key] ?? row.initial) }))}
        onCancel={() => {
          setValues(fresh(rows));
          setReasons({});
        }}
      />
    </ActionForm>
  );
}

function SaveBar({ changes, onCancel }: { changes: { key: string; label: string; from: string; to: string }[]; onCancel: () => void }) {
  const state = useContext(ActionStateContext);
  if (changes.length === 0 && !state.error) return null;
  return (
    <div className="config-bar" role="region" aria-label="Perubahan belum disimpan">
      {state.error ? <p className="admin-error">{state.error}</p> : null}
      {changes.length > 0 ? (
        <>
          <p>
            <strong>
              {changes.length} perubahan belum disimpan
            </strong>
          </p>
          <ul>
            {changes.map((change) => (
              <li key={change.key}>
                {change.label}: {change.from} menjadi {change.to}
              </li>
            ))}
          </ul>
          <span className="platform-actions">
            <button type="button" className="admin-button admin-button-quiet" onClick={onCancel}>
              Batalkan
            </button>
            <SubmitButton>Simpan perubahan</SubmitButton>
          </span>
        </>
      ) : null}
    </div>
  );
}
