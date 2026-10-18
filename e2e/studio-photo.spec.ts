import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { OWNER } from "./env";
import { signInToStudio, studio } from "./helpers";

/*
 * A photo straight from a phone camera is large (#263). Quick add makes it smaller on the phone
 * before it is sent. Saving waits until that is done, so the original is never what travels. A photo
 * that reaches the server over 10 MB anyway (the editor's "Tambah foto" sends it as picked) is refused
 * with a sentence, not a 500.
 *
 * Photo upload has to be switched on: run the server with STORAGE_S3_ENDPOINT, _BUCKET, _ACCESS_KEY and
 * _SECRET_KEY set. Both checks here happen before anything is stored, so an endpoint nothing listens on
 * is enough (e2e/README.md). Without them this spec is skipped.
 */

test.describe.configure({ mode: "serial" });

const MB = 1024 * 1024;
let owner: Page;
let large: Buffer;

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ reducedMotion: "reduce", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  // Holds the phone's resize until the test lets it go, so the save button can be read while it runs.
  await owner.addInitScript(() => {
    const original = window.createImageBitmap.bind(window);
    const w = window as unknown as { releaseShrink?: () => void; createImageBitmap: typeof createImageBitmap };
    w.createImageBitmap = ((...args: Parameters<typeof createImageBitmap>) =>
      new Promise<void>((resolve) => (w.releaseShrink = resolve)).then(() => original(...args))) as typeof createImageBitmap;
  });
  await signInToStudio(owner, OWNER.email, OWNER.password);
  // A 5000 × 4000 JPEG of about 23 MB, as QA used: noise does not compress, so it is well over 10 MB.
  const noise = randomBytes(5000 * 4000 * 3);
  large = await sharp(noise, { raw: { width: 5000, height: 4000, channels: 3 } }).jpeg({ quality: 98 }).toBuffer();
  expect(large.length).toBeGreaterThan(12 * MB);
});

test.afterAll(async () => {
  await owner.context().close();
});

test("Studio: quick add waits for the phone to make a large photo smaller, and sends the smaller one", async () => {
  await owner.goto(studio("/menu/new"));
  const form = owner.getByRole("form", { name: "Item menu baru" });
  await expect(form).toBeVisible();
  test.skip((await form.getByText("Galeri").count()) === 0, "Photo upload is off on this server (STORAGE_S3_* not set).");

  await form.getByRole("textbox", { name: "Nama", exact: true }).fill("Nasi Goreng Kampung");
  await form.getByRole("textbox", { name: "Harga", exact: true }).fill("32000");
  await form.locator('input[name="photo"]:not([capture])').setInputFiles({ name: "kamera.jpg", mimeType: "image/jpeg", buffer: large });

  const save = form.getByRole("button", { name: "Menyiapkan foto…" });
  await expect(save).toBeDisabled();
  await owner.evaluate(() => (window as unknown as { releaseShrink: () => void }).releaseShrink());
  const ready = form.getByRole("button", { name: "Simpan dan tampilkan" });
  await expect(ready).toBeEnabled();

  // The form sends what the input holds (Playwright does not expose a multipart body with files).
  const held = await form.locator('input[name="photo"]:not([capture])').evaluate((input: HTMLInputElement) => ({ name: input.files?.[0]?.name, size: input.files?.[0]?.size ?? 0 }));
  expect(held.name).toBe("kamera.jpg");
  expect(held.size).toBeLessThan(10 * MB);
  expect(held.size).toBeGreaterThan(50_000);
  await expect(owner.getByRole("img", { name: "Foto yang dipilih" })).toBeVisible();

  // Saving answers with a sentence and keeps what was typed (nothing listens at this run's store).
  await ready.click();
  await expect(form.getByRole("status")).toContainText("Penyimpanan foto sedang bermasalah", { timeout: 30_000 });
  await expect(form.getByRole("textbox", { name: "Nama", exact: true })).toHaveValue("Nasi Goreng Kampung");
});

test("Studio: a photo over 10 MB sent from the item editor is refused with a sentence", async () => {
  await owner.goto(studio("/menu"));
  await owner.getByRole("link").filter({ has: owner.locator("strong", { hasText: /^Hot Americano$/ }) }).click();
  await expect(owner.getByRole("region", { name: "Info & harga" })).toBeVisible();
  const upload = owner.getByLabel("Tambah foto");
  test.skip((await upload.count()) === 0, "Photo upload is off on this server (STORAGE_S3_* not set).");
  await upload.setInputFiles({ name: "kamera.jpg", mimeType: "image/jpeg", buffer: large });
  await owner.getByRole("button", { name: "Upload foto" }).click();
  await expect(owner.getByText("Foto terlalu besar. Maksimal 10 MB.")).toBeVisible();
});
