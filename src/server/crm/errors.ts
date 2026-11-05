/** A problem the staff member or guest can fix. Its message is shown as written. */
export class CrmError extends Error {
  constructor(
    message: string,
    readonly code: string = "invalid",
    /** The `name` of the form field the problem is about, so the form can show it there (`ActionState.field`). */
    readonly field?: string,
  ) {
    super(message);
  }
}
