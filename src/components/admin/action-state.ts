/** What a Servana Studio server action returns to its form. */
export interface ActionState {
  error?: string;
  /** The `name` of the field the error is about; ActionField shows the error under that field. */
  field?: string;
  /** Set on success so the form can show "Tersimpan" once per save. */
  saved?: number;
  /** Replaces "Tersimpan." when a save has something to say, such as the price it just set. */
  notice?: string;
}
