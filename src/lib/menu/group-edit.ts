/*
 * Two tabs editing the same group (#449, R-STU-5-10): each form says what it loaded ("seen"), so a
 * save changes only the fields typed in that tab and keeps what another tab saved meanwhile in the
 * others. When both changed the same field to different values, the later save is refused with the
 * value now saved, instead of both tabs saying "Tersimpan" while one of them lost.
 */

export interface GroupValues {
  name: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
}

export type GroupEdit = Omit<GroupValues, "nameEn"> & { nameEn?: string | null };

const LABEL: Record<keyof GroupValues, string> = {
  name: "Nama grup",
  nameEn: "Nama grup (English)",
  minSelect: "Aturan pilihan",
  maxSelect: "Aturan pilihan",
};

/** Reads the form's "seen" field; anything malformed is treated as not sent (no check). */
export function parseGroupSeen(raw: unknown): GroupValues | undefined {
  if (typeof raw !== "string" || raw === "") return undefined;
  try {
    const value = JSON.parse(raw) as Partial<GroupValues>;
    if (
      typeof value.name === "string" &&
      (value.nameEn === null || typeof value.nameEn === "string") &&
      Number.isInteger(value.minSelect) &&
      Number.isInteger(value.maxSelect)
    ) {
      return { name: value.name, nameEn: value.nameEn, minSelect: value.minSelect!, maxSelect: value.maxSelect! };
    }
  } catch {
    // Not JSON: no check, as before.
  }
  return undefined;
}

export type GroupMerge = { ok: true; values: GroupValues } | { ok: false; error: string };

/**
 * The values to save: this tab's own changes over what is saved now. Without `seen` the edit is
 * taken as it is (an older form, or a caller without one).
 */
export function mergeGroupEdit(saved: GroupValues, edit: GroupEdit, seen: GroupValues | undefined): GroupMerge {
  const typed: GroupValues = { ...edit, nameEn: edit.nameEn === undefined ? saved.nameEn : edit.nameEn };
  if (!seen) return { ok: true, values: typed };
  const values = { ...saved };
  for (const key of ["name", "nameEn", "minSelect", "maxSelect"] as const) {
    if (typed[key] === seen[key]) continue;
    // Changed here; also changed elsewhere since this page loaded, to something else.
    if (saved[key] !== seen[key] && saved[key] !== typed[key]) {
      const now = key === "minSelect" || key === "maxSelect" ? `${saved.minSelect} sampai ${saved.maxSelect}` : `“${saved[key] ?? ""}”`;
      return { ok: false, error: `${LABEL[key]} baru saja diubah di tempat lain menjadi ${now}. Muat ulang halaman, lalu ubah lagi kalau masih perlu.` };
    }
    (values as Record<string, unknown>)[key] = typed[key];
  }
  // The rule's two counts go together: a merge never pairs this tab's minimum with another's maximum.
  if (values.minSelect > values.maxSelect) {
    return { ok: false, error: "Aturan pilihan baru saja diubah di tempat lain. Muat ulang halaman, lalu ubah lagi kalau masih perlu." };
  }
  return { ok: true, values };
}
