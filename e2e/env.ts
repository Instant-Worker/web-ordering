/** Settings shared by the E2E server script, the Playwright config and the specs. */

export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
/** Test-only: the scheduler secret the CRM tick is called with. Long enough for cronAuthorized. */
export const E2E_CRON_SECRET = "e2e-crm-cron-secret-0123456789abcdef";

export const MERCHANT_SLUG = "nostro-cafe";
export const STORE_ID = "4e0d0000-0000-4000-8000-000000000101";
export const STORE_CODE = "TBT";

/** The Owner the specs sign in as, in Servana Studio and on Counter. Created by scripts/e2e-prepare.mts. */
export const OWNER = { email: "owner.e2e@nostro.test", name: "Owner E2E", password: "e2e-owner-password-1" };

export function e2eDatabaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) {
    throw new Error("E2E_DATABASE_URL is not set. Point it at a disposable PostgreSQL database: the E2E run drops and rebuilds its schema.");
  }
  return url;
}
