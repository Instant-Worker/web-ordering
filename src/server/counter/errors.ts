/**
 * An error the Counter API reports to the app: a stable `code` the app can branch on, and a message in
 * Indonesian the cashier can read. Anything else thrown is a server fault (500) and is not shown.
 */
export class CounterError extends Error {
  constructor(
    readonly code: CounterErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CounterError";
  }

  get status(): number {
    return STATUS[this.code];
  }
}

const STATUS = {
  invalid_input: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  price_changed: 409,
  unavailable: 409,
  invalid_state: 409,
  unprocessable: 422,
  rate_limited: 429,
} as const;

export type CounterErrorCode = keyof typeof STATUS;

export const notFound = (what: string) => new CounterError("not_found", `${what} tidak ditemukan.`);

/** A test order is deleted, never voided, cancelled, discounted or approved (ADR-058). */
export const TEST_ORDER_UNCHANGEABLE = "Pesanan uji tidak bisa diubah. Hapus pesanan ini, lalu buat pesanan uji baru.";
