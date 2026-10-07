/*
 * Order forms (ADR-038): the questions a merchant asks guests on a channel or order mode, such as a
 * room and bed number for room service. Pure, so Studio, the server and the guest page share one
 * rule. The guest page only uses these to hint; the server checks the answers again when the order
 * is created, against the template read from the database.
 */

export type FormFieldType = "text" | "number" | "choice";

export interface FormChoice {
  id: string;
  label: string;
  /** The merchant's English wording, shown when the guest reads the page in English. */
  labelEn: string | null;
}

export interface FormField {
  /** Stable within the template, so an answer still finds its field after the fields are reordered. */
  id: string;
  label: string;
  labelEn: string | null;
  type: FormFieldType;
  required: boolean;
  help: string | null;
  placeholder: string | null;
  /** Only for `choice`. */
  options: FormChoice[];
}

/** One answer as it is kept on the order: the label the guest saw and what they gave. */
export interface FormAnswer {
  fieldId: string;
  label: string;
  value: string;
}

export const FORM_LIMITS = {
  name: 60,
  fields: 10,
  label: 40,
  help: 120,
  placeholder: 40,
  choices: 20,
  /** Longest text answer a guest may give. */
  text: 80,
  /** Digits in a number answer: room 1205, bed 3. */
  digits: 9,
} as const;

export class FormRuleError extends Error {
  constructor(
    message: string,
    readonly fieldId: string | null = null,
  ) {
    super(message);
    this.name = "FormRuleError";
  }
}

const ID = /^[a-z0-9]{1,16}$/;
const TYPES: readonly FormFieldType[] = ["text", "number", "choice"];

function text(value: unknown, what: string, max: number, required: boolean): string | null {
  if (value === undefined || value === null) {
    if (required) throw new FormRuleError(`${what} wajib diisi.`);
    return null;
  }
  if (typeof value !== "string") throw new FormRuleError(`${what} harus teks.`);
  const clean = value.trim().replace(/\s+/g, " ");
  if (!clean) {
    if (required) throw new FormRuleError(`${what} wajib diisi.`);
    return null;
  }
  if (clean.length > max) throw new FormRuleError(`${what} maksimal ${max} karakter.`);
  return clean;
}

function id(value: unknown, what: string): string {
  if (typeof value !== "string" || !ID.test(value)) throw new FormRuleError(`${what} tidak valid. Muat ulang halaman.`);
  return value;
}

/** A short random id for a new field or choice. */
export function newFormId(): string {
  return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
}

/** Checks a template's name as Studio sends it. */
export function parseFormName(value: unknown): string {
  return text(value, "Nama form", FORM_LIMITS.name, true)!;
}

/**
 * Checks the fields of a template as Studio sends them (or as they come back from the database) and
 * returns them tidied, in the order given. Throws FormRuleError with the first problem.
 */
export function parseFormFields(value: unknown): FormField[] {
  if (!Array.isArray(value)) throw new FormRuleError("Isian form tidak terbaca. Muat ulang halaman.");
  if (value.length === 0) throw new FormRuleError("Tambahkan minimal satu pertanyaan.");
  if (value.length > FORM_LIMITS.fields) throw new FormRuleError(`Paling banyak ${FORM_LIMITS.fields} pertanyaan.`);
  const ids = new Set<string>();
  const labels = new Set<string>();
  return value.map((raw, index) => {
    if (typeof raw !== "object" || raw === null) throw new FormRuleError("Isian form tidak terbaca. Muat ulang halaman.");
    const field = raw as Record<string, unknown>;
    const where = `Pertanyaan ${index + 1}`;
    const fieldId = id(field.id, where);
    if (ids.has(fieldId)) throw new FormRuleError(`${where} tidak valid. Muat ulang halaman.`);
    ids.add(fieldId);
    const label = text(field.label, `Label ${where.toLowerCase()}`, FORM_LIMITS.label, true)!;
    if (labels.has(label.toLowerCase())) throw new FormRuleError(`Label "${label}" dipakai dua kali.`);
    labels.add(label.toLowerCase());
    const type = field.type as FormFieldType;
    if (!TYPES.includes(type)) throw new FormRuleError(`Jenis ${where.toLowerCase()} tidak dikenal.`);
    let options: FormChoice[] = [];
    if (type === "choice") {
      if (!Array.isArray(field.options) || field.options.length < 2) throw new FormRuleError(`"${label}" butuh minimal dua pilihan.`);
      if (field.options.length > FORM_LIMITS.choices) throw new FormRuleError(`"${label}" paling banyak ${FORM_LIMITS.choices} pilihan.`);
      const optionIds = new Set<string>();
      const optionLabels = new Set<string>();
      options = field.options.map((rawOption, optionIndex) => {
        const option = (typeof rawOption === "object" && rawOption !== null ? rawOption : {}) as Record<string, unknown>;
        const optionId = id(option.id, `Pilihan ${optionIndex + 1} di "${label}"`);
        const optionLabel = text(option.label, `Pilihan ${optionIndex + 1} di "${label}"`, FORM_LIMITS.label, true)!;
        if (optionIds.has(optionId) || optionLabels.has(optionLabel.toLowerCase())) {
          throw new FormRuleError(`Pilihan "${optionLabel}" di "${label}" dipakai dua kali.`);
        }
        optionIds.add(optionId);
        optionLabels.add(optionLabel.toLowerCase());
        return { id: optionId, label: optionLabel, labelEn: text(option.labelEn, `Pilihan ${optionIndex + 1} (English)`, FORM_LIMITS.label, false) };
      });
    }
    return {
      id: fieldId,
      label,
      labelEn: text(field.labelEn, `Label English ${where.toLowerCase()}`, FORM_LIMITS.label, false),
      type,
      required: field.required === true,
      help: text(field.help, `Keterangan ${where.toLowerCase()}`, FORM_LIMITS.help, false),
      // A choice is picked from a list, so it has nothing to type a placeholder into.
      placeholder: type === "choice" ? null : text(field.placeholder, `Contoh isian ${where.toLowerCase()}`, FORM_LIMITS.placeholder, false),
      options,
    };
  });
}

const DIGITS = new RegExp(`^[0-9]{1,${FORM_LIMITS.digits}}$`);

/** Why one answer is not accepted, or null when it is. The guest page shows this before sending. */
export function answerProblem(field: FormField, raw: string | undefined): "required" | "number" | "choice" | "too_long" | null {
  const value = (raw ?? "").trim();
  if (!value) return field.required ? "required" : null;
  if (field.type === "number") return DIGITS.test(value) ? null : "number";
  if (field.type === "choice") return field.options.some((option) => option.id === value) ? null : "choice";
  return value.length > FORM_LIMITS.text ? "too_long" : null;
}

const PROBLEM_TEXT = {
  required: (label: string) => `${label} wajib diisi.`,
  number: (label: string) => `${label} diisi angka saja, paling banyak ${FORM_LIMITS.digits} digit.`,
  choice: (label: string) => `Pilihan ${label} tidak tersedia.`,
  too_long: (label: string) => `${label} maksimal ${FORM_LIMITS.text} karakter.`,
} as const;

/**
 * The guest's answers checked against the template, as the snapshot kept on the order: the label and,
 * for a choice, the option's label, in the template's order. An optional field left empty is left out;
 * an answer to a field the template no longer has is ignored. Throws FormRuleError naming the field.
 */
export function checkFormAnswers(fields: readonly FormField[], answers: Readonly<Record<string, string>>): FormAnswer[] {
  const result: FormAnswer[] = [];
  for (const field of fields) {
    const raw = answers[field.id];
    const problem = answerProblem(field, raw);
    if (problem) throw new FormRuleError(PROBLEM_TEXT[problem](field.label), field.id);
    const value = (raw ?? "").trim().replace(/\s+/g, " ");
    if (!value) continue;
    result.push({
      fieldId: field.id,
      label: field.label,
      value: field.type === "choice" ? field.options.find((option) => option.id === value)!.label : value,
    });
  }
  return result;
}

/**
 * Reads the guest's answers from a request body: an object of field id to text, or absent. Shape and
 * size only; whether they fit the template is checkFormAnswers' job.
 */
export function parseAnswerInput(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new FormRuleError("Jawaban form tidak terbaca.");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > FORM_LIMITS.fields) throw new FormRuleError("Jawaban form terlalu banyak.");
  const answers: Record<string, string> = {};
  for (const [key, answer] of entries) {
    if (!ID.test(key)) throw new FormRuleError("Jawaban form tidak terbaca.");
    if (typeof answer !== "string") throw new FormRuleError("Jawaban form harus teks.", key);
    // Longer than any field allows, so it is refused before it is trimmed or stored anywhere.
    if (answer.length > FORM_LIMITS.text * 2) throw new FormRuleError("Jawaban form terlalu panjang.", key);
    answers[key] = answer;
  }
  return answers;
}

/** Reads a snapshot back from `orders.form_answers`; anything malformed is left out rather than shown. */
export function readFormAnswers(value: unknown): FormAnswer[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const answer = item as Record<string, unknown> | null;
    return answer && typeof answer.label === "string" && typeof answer.value === "string"
      ? [{ fieldId: typeof answer.fieldId === "string" ? answer.fieldId : "", label: answer.label, value: answer.value }]
      : [];
  });
}
