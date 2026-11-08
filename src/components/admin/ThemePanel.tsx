"use client";

import { useId, useMemo, useState, type CSSProperties } from "react";
import { AlertTriangle } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";
import {
  CARD_LAYOUTS,
  DENSITIES,
  HEADER_STYLES,
  RADIUS_MAX,
  RADIUS_MIN,
  THEME_TEMPLATES,
  getTemplate,
  previewApply,
  resolveThemeSelection,
  themeCssVars,
  type ResolvedSelection,
  type ThemeSelection,
} from "@/lib/brand/themes";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const LAYOUT_LABEL = { daftar: "Daftar", kisi: "Kisi dua kolom", "foto-lebar": "Foto lebar" } as const;
const DENSITY_LABEL = { rapat: "Rapat", biasa: "Biasa", lega: "Lega" } as const;
const HEADER_LABEL = {
  kompak: "Kompak: logo dan nama di atas warna brand",
  sampul: "Sampul: foto sampul toko, nama di bawahnya",
  tengah: "Tengah: logo dan nama rata tengah",
} as const;
const TOKEN_LABEL = { onPrimary: "Warna utama", onSecondary: "Warna kedua" } as const;

export interface ThemePanelProps {
  action: Action;
  brandId: string | null;
  version: number;
  live: ThemeSelection;
  draft: ThemeSelection | null;
  /** ISO time until "Kembalikan" is offered, or null. */
  canRevertUntil: string | null;
  updateAvailable: boolean;
  disabled?: boolean;
}

/** A few words of what a template sets, for the radio list. */
function summary(key: string) {
  const { structure } = getTemplate(key);
  return `${LAYOUT_LABEL[structure.cardLayout]} · ${DENSITY_LABEL[structure.density].toLowerCase()} · sudut ${structure.radius} px`;
}

/** The guest menu drawn small with the numbers of a resolved theme; only placeholder words, no dish or price. */
function Sample({ title, resolved }: { title: string; resolved: ResolvedSelection }) {
  const { structure, contrast: shade } = resolved;
  const detail = getTemplate(resolved.templateKey).detail;
  const vars = themeCssVars(resolved);
  const style = {
    "--sample-primary": shade.primaryText,
    "--sample-on-primary": "#ffffff",
    "--sample-secondary": resolved.colors.secondary,
    "--sample-accent": resolved.colors.accent,
    "--sample-radius": `${structure.radius}px`,
    "--sample-button-radius": vars["--theme-button-radius"] ?? "12px",
    "--sample-gap": vars["--theme-gap"] ?? "6px",
    "--sample-photo": vars["--theme-photo-h"] ?? "34px",
  } as CSSProperties;
  const cards = structure.cardLayout === "kisi" ? 2 : 1;
  return (
    <figure className="studio-theme-sample" aria-label={title}>
      <figcaption>{title}</figcaption>
      <div className="studio-theme-sample__phone" style={style} data-layout={structure.cardLayout}>
        <div className="studio-theme-sample__head" data-tone={detail?.headerTone ?? "terang"}>
          <span>Nama brand</span>
        </div>
        <div className="studio-theme-sample__list" style={{ gridTemplateColumns: `repeat(${cards}, minmax(0, 1fr))` }}>
          {Array.from({ length: cards === 2 ? 2 : 2 }, (_, i) => (
            <div key={i} className="studio-theme-sample__card">
              <span className="studio-theme-sample__photo" aria-hidden="true" />
              <span>Nama menu</span>
              <span className="studio-theme-sample__add">Tambah</span>
            </div>
          ))}
        </div>
      </div>
    </figure>
  );
}

/**
 * Theme template of one brand: pick and preview a template, tune the layout in a draft, publish.
 * Guests only see what is published. The merchant's colours are never rewritten here: a template brings
 * its colours only when "Pakai juga saran warna" is ticked, and a colour no text reads on is a warning
 * with a suggestion, not a refusal.
 */
export function ThemePanel({ action, brandId, version, live, draft, canRevertUntil, updateAvailable, disabled }: ThemePanelProps) {
  const base = draft ?? live;
  const [templateKey, setTemplateKey] = useState(live.templateKey);
  const [withColors, setWithColors] = useState(false);
  const resolvedBase = useMemo(() => resolveThemeSelection(base), [base]);
  const [structure, setStructure] = useState(resolvedBase.structure);
  const preview = useMemo(() => previewApply(base, templateKey, withColors ? "struktur-font-warna" : "struktur-font"), [base, templateKey, withColors]);
  const warnings = resolvedBase.issues.filter((i) => i.severity === "warning");
  const uid = useId();
  const dateFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric" });

  return (
    <ActionForm action={action} className="admin-form studio-theme" aria-label="Template tema">
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="brandId" value={brandId ?? ""} />

      <fieldset className="studio-brand-group" disabled={disabled}>
        <legend>Pilih template</legend>
        <p className="studio-theme__help">
          Template mengatur susunan menu, kepadatan, sudut, dan font judul. Warna Anda tidak berubah kecuali Anda mencentang saran warna. Foto, menu, harga, dan
          label alergi tidak diatur template.
        </p>
        <div className="studio-theme__choices" role="radiogroup" aria-label="Template tema">
          {THEME_TEMPLATES.map((t) => (
            <label key={t.key} className="studio-theme__choice">
              <input type="radio" name="templateKey" value={t.key} checked={templateKey === t.key} onChange={() => setTemplateKey(t.key)} />
              <span>
                <strong>{t.label}</strong>
                <small>{t.key === "kustom" ? "Tampilan yang ada sekarang" : summary(t.key)}</small>
              </span>
            </label>
          ))}
        </div>
        <label className="studio-theme__check">
          <input type="checkbox" name="scope" value="warna" checked={withColors} onChange={(event) => setWithColors(event.target.checked)} />
          <span>Pakai juga saran warna template (mengganti warna di draf, bukan di brand sebelum diterbitkan)</span>
        </label>

        <div className="studio-theme__compare" aria-live="polite">
          <Sample title="Sekarang" resolved={preview.before} />
          <Sample title="Sesudah diterapkan" resolved={preview.after} />
        </div>
        <p className="studio-theme__help" role="status">
          {preview.changed ? "Tampilan tamu akan berubah setelah Anda menerbitkan." : "Pilihan ini sama dengan tampilan sekarang."}
        </p>
        <SubmitButton name="intent" value="apply" disabled={disabled}>
          Terapkan ke draf
        </SubmitButton>
      </fieldset>

      <fieldset className="studio-brand-group" disabled={disabled}>
        <legend>Susunan menu</legend>
        <p className="studio-theme__help">
          Mengubah salah satunya memindahkan brand ke Kustom, dengan nilai awal dari template terakhir.
        </p>
        <div className="studio-theme__tune">
          <label>
            Susunan kartu
            <select name="cardLayout" value={structure.cardLayout} onChange={(e) => setStructure({ ...structure, cardLayout: e.target.value as typeof structure.cardLayout })}>
              {CARD_LAYOUTS.map((v) => (
                <option key={v} value={v}>
                  {LAYOUT_LABEL[v]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Kepadatan
            <select name="density" value={structure.density} onChange={(e) => setStructure({ ...structure, density: e.target.value as typeof structure.density })}>
              {DENSITIES.map((v) => (
                <option key={v} value={v}>
                  {DENSITY_LABEL[v]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Gaya kepala
            <select name="headerStyle" value={structure.headerStyle} onChange={(e) => setStructure({ ...structure, headerStyle: e.target.value as typeof structure.headerStyle })}>
              {HEADER_STYLES.map((v) => (
                <option key={v} value={v}>
                  {HEADER_LABEL[v]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Sudut kartu: {structure.radius} px
            <input
              type="range"
              name="radius"
              min={RADIUS_MIN}
              max={RADIUS_MAX}
              step={1}
              value={structure.radius}
              onChange={(e) => setStructure({ ...structure, radius: Number(e.target.value) })}
              aria-describedby={`${uid}-radius`}
            />
            <small id={`${uid}-radius`}>Antara {RADIUS_MIN} dan {RADIUS_MAX} px. Area sentuh tidak berubah.</small>
          </label>
        </div>
        <SubmitButton name="intent" value="save" variant="quiet" disabled={disabled}>
          Simpan draf
        </SubmitButton>
      </fieldset>

      {warnings.length > 0 && (
        <section className="studio-theme__warnings" aria-labelledby={`${uid}-warn`}>
          <h3 id={`${uid}-warn`}>
            <AlertTriangle size={16} aria-hidden="true" /> Warna yang sulit dibaca
          </h3>
          {warnings.map((w) => {
            const token = w.token === "onPrimary" ? "primary" : "secondary";
            const chosen = resolvedBase.colors[token];
            return (
              <div key={w.token} className="studio-theme__warning">
                <p>
                  {TOKEN_LABEL[w.token as keyof typeof TOKEN_LABEL]} <code>{chosen}</code> tidak punya teks yang terbaca di atasnya. Warna ini tetap disimpan; tombol di halaman tamu memakai warna yang sedikit
                  digeser supaya teksnya terbaca.
                </p>
                <div className="studio-theme__samples">
                  <span className="studio-theme__text-sample" style={{ background: chosen, color: "#ffffff" }}>
                    Contoh teks
                  </span>
                  {w.suggestion ? (
                    <span className="studio-theme__text-sample" style={{ background: w.suggestion, color: resolvedBase.contrast.onPrimary }}>
                      Contoh teks
                    </span>
                  ) : null}
                </div>
                {w.suggestion ? (
                  <SubmitButton name="intent" value={`color:${token}:${w.suggestion}`} variant="quiet" disabled={disabled} aria-label={`Pakai warna ${w.suggestion} untuk ${TOKEN_LABEL[w.token as keyof typeof TOKEN_LABEL].toLowerCase()}`}>
                    Pakai warna ini
                  </SubmitButton>
                ) : null}
              </div>
            );
          })}
        </section>
      )}

      <section className="studio-theme__state" aria-label="Draf dan penerbitan">
        {draft ? (
          <p className="studio-notice" data-tone="warning" role="status">
            Ada draf yang belum diterbitkan. Tamu masih melihat tampilan lama.
          </p>
        ) : (
          <p className="studio-theme__help">Tidak ada draf. Tamu melihat tampilan yang diterbitkan.</p>
        )}
        <div className="studio-theme__buttons">
          <SubmitButton name="intent" value="publish" disabled={disabled || !draft}>
            Terbitkan
          </SubmitButton>
          <SubmitButton name="intent" value="discard" variant="quiet" disabled={disabled || !draft}>
            Buang draf
          </SubmitButton>
          {canRevertUntil ? (
            <SubmitButton name="intent" value="revert" variant="quiet" disabled={disabled}>
              Kembalikan tampilan sebelumnya
            </SubmitButton>
          ) : null}
          {updateAvailable ? (
            <SubmitButton name="intent" value="update" variant="quiet" disabled={disabled}>
              Perbarui template
            </SubmitButton>
          ) : null}
        </div>
        {canRevertUntil ? <p className="studio-theme__help">Bisa dikembalikan sampai {dateFormat.format(new Date(canRevertUntil))}.</p> : null}
        {updateAvailable ? <p className="studio-theme__help">Template punya versi baru. Tampilan toko tidak berubah sebelum Anda memperbaruinya dan menerbitkan.</p> : null}
      </section>
    </ActionForm>
  );
}
