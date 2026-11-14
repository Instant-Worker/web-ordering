/** An error the API answers with a stable code (openapi.yaml, Error). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly param?: string,
    /** Numbers a client can show or act on, such as the `min` and `max` of an amount that is out of range. */
    readonly details?: Record<string, number | string>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
