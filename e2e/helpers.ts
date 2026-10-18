import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { E2E_CRON_SECRET, MERCHANT_SLUG } from "./env";

export const studio = (path = "") => `/admin/m/${MERCHANT_SLUG}${path}`;

/** "Rp64.700", as Servana Order and Studio write rupiah. */
export const rp = (amount: number) => `Rp${amount.toLocaleString("id-ID")}`;

/** Counter writes "Rp 64.700", with a space. */
export const counterRp = (amount: number) => new RegExp(`Rp\\s${amount.toLocaleString("id-ID").replaceAll(".", "\\.")}`);

export async function signInToStudio(page: Page, email: string, password: string) {
  await page.goto("/admin/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page).not.toHaveURL(/\/admin\/login/);
}

/** Submits a Studio form (ActionForm) and waits for its own "Tersimpan." */
export async function save(form: Locator, button: string | RegExp) {
  await form.getByRole("button", { name: button }).click();
  await expect(form.getByRole("status")).toHaveText("Tersimpan.");
}

/**
 * Leaves a field of a Studio form that saves itself (the item editor) and waits until that save is
 * back and the editor says "Tersimpan".
 */
export async function autoSave(field: Locator) {
  const page = field.page();
  const answered = page.waitForResponse((response) => response.request().method() === "POST" && Boolean(response.request().headers()["next-action"]));
  await field.press("Tab");
  await answered;
  await expect(page.locator(".studio-save-status [role=status]")).toHaveText(/^\s*Tersimpan$/);
}

/** Opens a Studio <details> sheet by its summary text, if it is not open already. */
export async function openSheet(page: Page | Locator, summary: string) {
  const toggle = page.locator(`summary:text-is("${summary}")`).first();
  const details = toggle.locator("xpath=..");
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await toggle.click();
  return details;
}

/** Runs the CRM scheduler once, as the Coolify task does every minute. */
export async function crmTick(request: APIRequestContext) {
  const response = await request.post("/api/internal/crm/tick", { headers: { authorization: `Bearer ${E2E_CRON_SECRET}` } });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as { relay: { applied: number; failed: number }; errors: unknown[] };
}

/** The tokens the Counter web app keeps after pairing and sign-in, to call its API the way the app does. */
export async function counterTokens(page: Page) {
  const [device, session] = await page.evaluate(() => [localStorage.getItem("servana.counter.device"), localStorage.getItem("servana.counter.session")]);
  expect(device, "Counter is paired").toBeTruthy();
  expect(session, "a cashier is signed in").toBeTruthy();
  return { device: device!, session: session! };
}

export async function counterApi(
  request: APIRequestContext,
  tokens: { device: string; session: string },
  method: "GET" | "POST",
  route: string,
  body?: unknown,
) {
  const response = await request.fetch(`/api/counter/v1/${route}`, {
    method,
    headers: {
      "x-device-token": tokens.device,
      authorization: `Bearer ${tokens.session}`,
      ...(method === "POST" ? { "idempotency-key": randomUUID(), "content-type": "application/json" } : {}),
    },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  expect(response.ok(), JSON.stringify(json)).toBe(true);
  return json.data;
}
