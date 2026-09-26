/** A problem the staff member or guest can fix. Its message is shown as written. */
export class CrmError extends Error {
  constructor(
    message: string,
    readonly code: string = "invalid",
  ) {
    super(message);
  }
}
