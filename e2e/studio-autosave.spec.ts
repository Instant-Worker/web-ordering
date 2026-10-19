import { expect, test, type Page, type Route } from "@playwright/test";
import { OWNER } from "./env";
import { autoSave, signInToStudio, studio } from "./helpers";

/*
 * The item editor saves itself (#189). An edit must not be lost when staff type while a save is
 * running, or leave the editor before a save is done (#257). The page is held on one save at a time
 * (page.route), so each case runs with the timing it names:
 *
 *   typed during a running save     queued, then sent after it with the newer values
 *   left with an edit queued        the editor's unmount sends it after the running save
 *   left while a save is refused    the next page says which form did not save, and why
 *   left while a save is cut off    "Simpan lagi" on the next page sends the same values again
 *
 * Self-contained: it signs in on its own and only edits Hot Americano's price.
 */

test.describe.configure({ mode: "serial" });

let owner: Page;
let hold: ((route: Route) => void) | null = null;

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ reducedMotion: "reduce" })).newPage();
  await signInToStudio(owner, OWNER.email, OWNER.password);
  await owner.route("**/*", (route) => {
    const request = route.request();
    if (!hold || request.method() !== "POST" || !request.headers()["next-action"]) return route.fallback();
    const caught = hold;
    hold = null;
    caught(route);
  });
});

test.afterAll(async () => {
  // Back to the price order-to-crm.spec.ts sets, even when a step failed half-way, so a red run here
  // does not show up as a wrong price in the next spec.
  try {
    hold = null;
    const price = await hotAmericanoPrice();
    if ((await price.inputValue()) !== "27000") {
      await price.fill("27000");
      await autoSave(price);
    }
  } finally {
    await owner.context().close();
  }
});
/** Holds the page's next save (a server action POST) until the test lets it go or cuts it off. */
function holdNextSave(): Promise<Route> {
  return new Promise<Route>((resolve) => (hold = resolve));
}

/** The Hot Americano editor's "Info dan harga" price field, opened from the menu list. */
const hotAmericano = () => owner.getByRole("link").filter({ has: owner.locator("strong", { hasText: /^Hot Americano$/ }) });
async function hotAmericanoPrice() {
  await owner.goto(studio("/menu"));
  await hotAmericano().click();
  return owner.getByRole("region", { name: "Info & harga" }).getByLabel("Harga jual (Rp)");
}

const leaveEditor = () => owner.getByRole("navigation", { name: "Lokasi" }).getByRole("link", { name: /^Menu / }).click();
const leaveNotice = () => owner.getByRole("alert").filter({ hasText: "Perubahan terakhir di Info dan harga belum tersimpan" });

test("Studio: edits typed while a save runs, or left behind in the editor, are saved or reported on the next page", async () => {
  // Typed while the first save is still on its way: queued, then sent after it with the newer price.
  let price = await hotAmericanoPrice();
  let held = holdNextSave();
  await price.fill("27100");
  await price.press("Tab");
  const first = await held;
  await price.fill("27200");
  await price.press("Tab");
  const queued = owner.waitForRequest((request) => request.method() === "POST" && Boolean(request.headers()["next-action"]));
  await first.continue();
  expect((await queued).postData()).toContain("27200");
  await expect(owner.locator(".studio-save-status [role=status]")).toHaveText(/^\s*Tersimpan$/);
  await owner.reload();
  await expect(owner.getByRole("region", { name: "Info & harga" }).getByLabel("Harga jual (Rp)")).toHaveValue("27200");

  // Left with an edit queued behind a running save: the editor's unmount sends it after that save.
  price = owner.getByRole("region", { name: "Info & harga" }).getByLabel("Harga jual (Rp)");
  held = holdNextSave();
  await price.fill("27300");
  await price.press("Tab");
  const running = await held;
  await price.fill("27400");
  await price.press("Tab");
  await leaveEditor();
  await expect(hotAmericano()).toBeVisible();
  // The unmount's own send, not the running save released next: it carries the queued price.
  const sentOnLeave = owner.waitForResponse((response) => {
    const request = response.request();
    return request.method() === "POST" && Boolean(request.headers()["next-action"]) && (request.postData() ?? "").includes("27400");
  });
  await running.continue();
  expect((await sentOnLeave).ok()).toBe(true);
  await expect.poll(async () => (await hotAmericanoPrice()).inputValue()).toBe("27400");
  await expect(leaveNotice()).toHaveCount(0);

  // Left while a save the server refuses is running: the menu page says so, and which form.
  price = owner.getByRole("region", { name: "Info & harga" }).getByLabel("Harga jual (Rp)");
  held = holdNextSave();
  await price.fill("dua puluh");
  await price.press("Tab");
  const refused = await held;
  await leaveEditor();
  await expect(hotAmericano()).toBeVisible();
  await refused.continue();
  await expect(leaveNotice()).toBeVisible();
  await leaveNotice().getByRole("button", { name: "Tutup pesan Info dan harga" }).click();
  await expect(leaveNotice()).toHaveCount(0);

  // Left while a save is cut off: "Simpan lagi" on the next page sends the same price again.
  price = await hotAmericanoPrice();
  await expect(price).toHaveValue("27400");
  held = holdNextSave();
  await price.fill("27500");
  await price.press("Tab");
  const cut = await held;
  expect(cut.request().postData()).toContain("27500");
  await leaveEditor();
  await expect(hotAmericano()).toBeVisible();
  await cut.abort("internetdisconnected");
  await expect(leaveNotice()).toContainText("koneksi terputus.");
  await leaveNotice().getByRole("button", { name: "Simpan lagi" }).click();
  await expect(leaveNotice()).toHaveCount(0);
  await expect.poll(async () => (await hotAmericanoPrice()).inputValue()).toBe("27500");

  // #285: a save the server refused while the editor was still open, then left at once. The refusal
  // was on the editor's status line, which goes with the editor: the menu page says it instead.
  price = owner.getByRole("region", { name: "Info & harga" }).getByLabel("Harga jual (Rp)");
  await price.fill("dua puluh");
  await price.press("Tab");
  await expect(owner.locator('.studio-save-status[data-state="error"]').first()).toBeVisible();
  await leaveEditor();
  await expect(hotAmericano()).toBeVisible();
  await expect(leaveNotice()).toBeVisible();
  await leaveNotice().getByRole("button", { name: "Tutup pesan Info dan harga" }).click();

  // #285: an edit the browser refuses (the price left empty) cannot be sent: the menu page says what
  // is wrong, offers the editor back, and no "Simpan lagi" that could not work.
  price = await hotAmericanoPrice();
  await expect(price).toHaveValue("27500");
  await price.fill("");
  await price.press("Tab");
  await expect(owner.locator('.studio-save-status[data-state="invalid"]').first()).toBeVisible();
  await leaveEditor();
  await expect(hotAmericano()).toBeVisible();
  await expect(leaveNotice()).toContainText("Harga jual (Rp) belum diisi.");
  await expect(leaveNotice().getByRole("button", { name: "Simpan lagi" })).toHaveCount(0);
  await leaveNotice().getByRole("link", { name: "Buka editor" }).click();
  await expect(owner.getByRole("region", { name: "Info & harga" }).getByLabel("Harga jual (Rp)")).toHaveValue("27500");
});
