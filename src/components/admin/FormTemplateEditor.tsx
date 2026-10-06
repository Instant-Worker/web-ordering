"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Hash, ListChecks, Plus, Trash2, Type, X } from "lucide-react";
import { FORM_LIMITS, newFormId, type FormField, type FormFieldType } from "@/lib/ordering/forms";
import type { ActionState } from "./action-state";
import { ActionForm, SubmitButton } from "./ActionForm";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/** A field as the editor holds it: every text box is a string, empty until filled. */
interface DraftChoice {
  id: string;
  label: string;
  labelEn: string;
}

interface DraftField {
  id: string;
  label: string;
  labelEn: string;
  type: FormFieldType;
  required: boolean;
  help: string;
  placeholder: string;
  options: DraftChoice[];
}

const TYPE_NAMES: Record<FormFieldType, string> = { text: "Teks", number: "Angka", choice: "Pilihan" };
const TYPE_ICONS = { text: Type, number: Hash, choice: ListChecks } as const;

const blankChoice = (): DraftChoice => ({ id: newFormId(), label: "", labelEn: "" });
const blankField = (): DraftField => ({
  id: newFormId(),
  label: "",
  labelEn: "",
  type: "text",
  required: true,
  help: "",
  placeholder: "",
  options: [],
});

function draftOf(field: FormField): DraftField {
  return {
    ...field,
    labelEn: field.labelEn ?? "",
    help: field.help ?? "",
    placeholder: field.placeholder ?? "",
    options: field.options.map((o) => ({ ...o, labelEn: o.labelEn ?? "" })),
  };
}

/** The editor's fields as the server reads them; blank optional text is sent as null. */
function serialize(fields: readonly DraftField[]) {
  const orNull = (text: string) => text.trim() || null;
  return JSON.stringify(
    fields.map((f) => ({
      id: f.id,
      label: f.label,
      labelEn: orNull(f.labelEn),
      type: f.type,
      required: f.required,
      help: orNull(f.help),
      placeholder: f.type === "choice" ? null : orNull(f.placeholder),
      options: f.type === "choice" ? f.options.map((o) => ({ id: o.id, label: o.label, labelEn: orNull(o.labelEn) })) : [],
    })),
  );
}

/**
 * Builds one order form (ADR-038): its name and up to ten questions, each typed text, number or a
 * single choice, required or optional, in the order guests see them. The server checks everything
 * again; the preview shows the questions as the guest's checkout lists them.
 */
export function FormTemplateEditor({
  action,
  template,
  disabled = false,
}: {
  action: Action;
  template: { id: string; name: string; fields: FormField[] } | null;
  disabled?: boolean;
}) {
  const [name, setName] = useState(template?.name ?? "");
  const [fields, setFields] = useState<DraftField[]>(() => (template ? template.fields.map(draftOf) : [blankField()]));

  const update = (index: number, change: Partial<DraftField>) =>
    setFields((list) =>
      list.map((f, i) => {
        if (i !== index) return f;
        const next = { ...f, ...change };
        // A choice needs two options to start from; switching away keeps nothing hidden.
        if (change.type === "choice" && next.options.length < 2) next.options = [blankChoice(), blankChoice()];
        return next;
      }),
    );
  const move = (index: number, by: number) =>
    setFields((list) => {
      const target = index + by;
      if (target < 0 || target >= list.length) return list;
      const next = [...list];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  const updateChoice = (index: number, choiceIndex: number, change: Partial<DraftChoice>) =>
    update(index, { options: fields[index].options.map((o, i) => (i === choiceIndex ? { ...o, ...change } : o)) });

  return (
    <div className="studio-form-editor">
      <ActionForm action={action} className="admin-form studio-form-builder" aria-label={template ? `Form ${template.name}` : "Form baru"}>
        {template && <input type="hidden" name="templateId" value={template.id} />}
        <input type="hidden" name="fields" value={serialize(fields)} />
        <label className="studio-form-name">
          Nama form
          <input
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={FORM_LIMITS.name}
            placeholder="Contoh: Room Service"
            required
            disabled={disabled}
          />
        </label>

        <ol className="studio-form-fields" aria-label="Pertanyaan">
          {fields.map((f, index) => {
            const Icon = TYPE_ICONS[f.type];
            const title = f.label.trim() || `Pertanyaan ${index + 1}`;
            return (
              <li key={f.id} className="studio-form-field">
                <div className="studio-form-field-head">
                  <span className="studio-icon-tile" aria-hidden="true">
                    <Icon size={18} />
                  </span>
                  <strong>{title}</strong>
                  {!disabled && (
                    <span className="studio-form-field-tools">
                      <button type="button" className="admin-button admin-button-quiet studio-icon-button" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Naikkan ${title}`}>
                        <ArrowUp size={16} aria-hidden="true" />
                      </button>
                      <button type="button" className="admin-button admin-button-quiet studio-icon-button" onClick={() => move(index, 1)} disabled={index === fields.length - 1} aria-label={`Turunkan ${title}`}>
                        <ArrowDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="admin-button admin-button-quiet studio-icon-button"
                        onClick={() => setFields((list) => list.filter((_, i) => i !== index))}
                        disabled={fields.length === 1}
                        aria-label={`Hapus ${title}`}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </span>
                  )}
                </div>
                <div className="studio-form-grid">
                  <label>
                    Label
                    <input value={f.label} onChange={(e) => update(index, { label: e.target.value })} maxLength={FORM_LIMITS.label} placeholder="Contoh: Nomor kamar" required disabled={disabled} />
                  </label>
                  <label>
                    Label bahasa Inggris (opsional)
                    <input value={f.labelEn} onChange={(e) => update(index, { labelEn: e.target.value })} maxLength={FORM_LIMITS.label} placeholder="Contoh: Room number" disabled={disabled} />
                  </label>
                  <label>
                    Jenis jawaban
                    <select value={f.type} onChange={(e) => update(index, { type: e.target.value as FormFieldType })} disabled={disabled}>
                      {(Object.keys(TYPE_NAMES) as FormFieldType[]).map((type) => (
                        <option key={type} value={type}>
                          {TYPE_NAMES[type]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="studio-switch studio-switch-row">
                    <input type="checkbox" checked={f.required} onChange={(e) => update(index, { required: e.target.checked })} disabled={disabled} />
                    <span className="studio-switch-track" aria-hidden="true" />
                    Wajib diisi
                  </label>
                  <label>
                    Keterangan untuk tamu (opsional)
                    <input value={f.help} onChange={(e) => update(index, { help: e.target.value })} maxLength={FORM_LIMITS.help} placeholder="Contoh: Lihat di gelang pasien" disabled={disabled} />
                  </label>
                  {f.type !== "choice" && (
                    <label>
                      Contoh isian (opsional)
                      <input value={f.placeholder} onChange={(e) => update(index, { placeholder: e.target.value })} maxLength={FORM_LIMITS.placeholder} placeholder={f.type === "number" ? "Contoh: 1205" : "Contoh: B"} disabled={disabled} />
                    </label>
                  )}
                </div>
                {f.type === "choice" && (
                  <fieldset className="studio-option-rows">
                    <legend>Pilihan jawaban</legend>
                    <ol>
                      {f.options.map((o, choiceIndex) => (
                        <li key={o.id} className="studio-option-row studio-choice-row">
                          <input
                            value={o.label}
                            onChange={(e) => updateChoice(index, choiceIndex, { label: e.target.value })}
                            aria-label={`Pilihan ${choiceIndex + 1} untuk ${title}`}
                            placeholder={`Pilihan ${choiceIndex + 1}`}
                            maxLength={FORM_LIMITS.label}
                            required
                            disabled={disabled}
                          />
                          <input
                            value={o.labelEn}
                            onChange={(e) => updateChoice(index, choiceIndex, { labelEn: e.target.value })}
                            aria-label={`Pilihan ${choiceIndex + 1} dalam bahasa Inggris`}
                            placeholder="English (opsional)"
                            maxLength={FORM_LIMITS.label}
                            disabled={disabled}
                          />
                          <button
                            type="button"
                            className="admin-button admin-button-quiet studio-icon-button"
                            onClick={() => update(index, { options: f.options.filter((_, i) => i !== choiceIndex) })}
                            disabled={disabled || f.options.length <= 2}
                            aria-label={`Hapus pilihan ${choiceIndex + 1} untuk ${title}`}
                          >
                            <X size={16} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ol>
                    {!disabled && f.options.length < FORM_LIMITS.choices && (
                      <button type="button" className="admin-button admin-button-quiet" onClick={() => update(index, { options: [...f.options, blankChoice()] })}>
                        <Plus size={16} aria-hidden="true" /> Tambah pilihan
                      </button>
                    )}
                  </fieldset>
                )}
              </li>
            );
          })}
        </ol>

        {!disabled && (
          <div className="studio-form-actions">
            {fields.length < FORM_LIMITS.fields && (
              <button type="button" className="admin-button admin-button-quiet" onClick={() => setFields((list) => [...list, blankField()])}>
                <Plus size={16} aria-hidden="true" /> Tambah pertanyaan
              </button>
            )}
            <SubmitButton>{template ? "Simpan form" : "Buat form"}</SubmitButton>
          </div>
        )}
      </ActionForm>

      <aside className="studio-form-preview" aria-label={`Pratinjau ${name.trim() || "form"} di checkout tamu`}>
        <p className="studio-eyebrow">Pratinjau di checkout</p>
        {fields.map((f) => (
          <div key={f.id} className="studio-form-preview-field">
            <span>
              {f.label.trim() || "Label pertanyaan"}
              {!f.required && <small> (opsional)</small>}
            </span>
            {f.type === "choice" ? (
              <span className="studio-form-preview-choices">
                {f.options.map((o, i) => (
                  <span key={o.id}>{o.label.trim() || `Pilihan ${i + 1}`}</span>
                ))}
              </span>
            ) : (
              <span className="studio-form-preview-input">{f.placeholder.trim() || " "}</span>
            )}
            {f.help.trim() && <small>{f.help}</small>}
          </div>
        ))}
      </aside>
    </div>
  );
}
