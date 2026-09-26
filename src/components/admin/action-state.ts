/** What a Servana Studio server action returns to its form. */
export interface ActionState {
  error?: string;
  /** Set on success so the form can show "Tersimpan" once per save. */
  saved?: number;
}
