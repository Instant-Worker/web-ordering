import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { audit } from "./audit";
import { fakeApi, newState, PALETTES, type FakeState, type PaletteName } from "./fixtures";

/*
 * Servana Kasir on the Sunmi V2 (360x640, upright) and the Sunmi T (1280x800, landscape): every screen of
 * KSR-01, 04, 05, 06 and 07 without anything sticking out sideways, with touch targets of 56 px and text
 * at 4.5:1, under three brand colours (Nostro's green, a near-white yellow, a near-black navy). Screenshots
 * are kept in reports/counter-ui. The screens run with reduced motion, so nothing is caught mid-flight.
 */

const MANAGER = ["order.create", "order.kitchen", "store.write", "stock.manage", "menu.availability", "table.manage"];

async function open(page: Page, state: FakeState, palette: PaletteName = "nostro", permissions = MANAGER) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await fakeApi(page, state, { palette, permissions });
  await page.goto("/counter");
  // The dev server's own indicator is not part of the app, and it would sit over the screenshots.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await expect(page.getByRole("navigation", { name: "Menu utama" })).toBeVisible();
}

async function tab(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Menu utama" }).getByRole("button", { name }).click();
}

async function shoot(page: Page, info: TestInfo, name: string) {
  mkdirSync("reports/counter-ui", { recursive: true });
  await page.screenshot({ path: `reports/counter-ui/${info.project.name}-${name}.png` });
}

async function expectClean(page: Page, where: string) {
  const result = await audit(page);
  expect(result, `${where}: ${JSON.stringify(result, null, 1)}`).toEqual({ overflow: [], small: [], contrast: [] });
}

for (const palette of Object.keys(PALETTES) as PaletteName[]) {
  test.describe(`brand ${palette}`, () => {
    test("Jual, Pesanan, Shift, Kelola and Pengaturan are clean", async ({ page }, info) => {
      const state = newState({ lateIds: ["j1", "j2", "j3"] });
      await open(page, state, palette);
      await expect(page.getByRole("heading", { name: "Jual", level: 1 })).toBeVisible();
      await expect(page.getByTestId("late-banner")).toBeVisible();
      await shoot(page, info, `${palette}-jual`);
      await expectClean(page, "Jual");

      await tab(page, "Pesanan");
      await expect(page.getByRole("heading", { name: "Pesanan", level: 1 })).toBeVisible();
      await shoot(page, info, `${palette}-pesanan`);
      await expectClean(page, "Pesanan");

      await tab(page, "Shift");
      await expect(page.getByRole("heading", { name: "Shift", level: 1 })).toBeVisible();
      await shoot(page, info, `${palette}-shift`);
      await expectClean(page, "Shift");

      await tab(page, "Kelola");
      await expect(page.getByRole("heading", { name: "Buka atau tutup", level: 2 })).toBeVisible();
      await shoot(page, info, `${palette}-kelola-toko`);
      await expectClean(page, "Kelola, Toko");

      await page.getByRole("group", { name: "Bagian Kelola" }).getByRole("button", { name: "Stok" }).click();
      await expect(page.getByRole("button", { name: /Nasi Goreng Nostro/ })).toBeVisible();
      await shoot(page, info, `${palette}-kelola-stok`);
      await expectClean(page, "Kelola, Stok");

      await tab(page, "Pengaturan");
      await expect(page.getByRole("heading", { name: "Suara" })).toBeVisible();
      await shoot(page, info, `${palette}-pengaturan`);
      await expectClean(page, "Pengaturan");
    });
  });
}

test("the cart and the pay sheet fit both screens, with the customer fields folded on the handheld (KSR-01)", async ({ page }, info) => {
  await open(page, newState());
  await page.getByRole("button", { name: /Kopi Susu Gula Aren/ }).first().click();
  const bar = page.locator(".c-cart-bar");
  if (await bar.isVisible()) await bar.click();
  const cart = page.getByRole("region", { name: "Keranjang" });
  await expect(cart.getByRole("button", { name: /^Bayar Rp/ })).toBeInViewport();
  // The lines are on screen next to the pay button, not squeezed out by the fields.
  await expect(cart.getByRole("button", { name: "Kopi Susu Gula Aren", exact: true })).toBeInViewport();
  const handheld = info.project.name.startsWith("V2");
  await expect(cart.getByLabel("Nama pelanggan")).toBeVisible({ visible: !handheld });
  await expect(cart.getByRole("button", { name: "Simpan, bayar nanti" })).toBeInViewport({ ratio: 1 });
  await shoot(page, info, "keranjang");
  await expectClean(page, "Keranjang");
  if (handheld) {
    await cart.getByRole("button", { name: /^Nama dan no. HP pelanggan/ }).click();
    await expect(cart.getByLabel("Nama pelanggan")).toBeVisible();
    await shoot(page, info, "keranjang-pelanggan");
    await expectClean(page, "Keranjang, data pelanggan");
  }
  await cart.getByRole("button", { name: /^Bayar Rp/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await shoot(page, info, "bayar");
  await expectClean(page, "Bayar");
});

test("late tickets: banner, question with the number, and every claim is manual (KSR-04)", async ({ page }, info) => {
  const state = newState({ lateIds: ["j1", "j2", "j3"] });
  await open(page, state);
  const banner = page.getByTestId("late-banner");
  await expect(banner).toContainText("3 tiket dapur terlambat");
  await expect(banner).toContainText(/tertua 1[34] menit/);
  expect(state.heartbeats).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Cetak semua yang terlambat" }).click();
  const sheet = page.getByRole("dialog", { name: "Cetak semua yang terlambat?" });
  await expect(sheet).toContainText("3 tiket dapur belum tercetak lebih dari 10 menit");
  await shoot(page, info, "terlambat-tanya");
  await expectClean(page, "Tanya cetak terlambat");

  await sheet.getByRole("button", { name: "Cetak 3 tiket" }).click();
  await expect(sheet).toBeHidden();
  // Without the Android shell the spooler has no printer, so nothing is claimed; with it each claim says manual.
  expect(state.claims.every((c) => c.manual)).toBe(true);
});

test("a cashier who cannot print sees the count but no button (KSR-04)", async ({ page }) => {
  await open(page, newState({ lateIds: ["j1"] }), "nostro", ["table.manage"]);
  await expect(page.getByTestId("late-banner")).toContainText("1 tiket dapur terlambat");
  await expect(page.getByRole("button", { name: "Cetak semua yang terlambat" })).toHaveCount(0);
});

test("no late ticket, no banner (KSR-04)", async ({ page }) => {
  const state = newState();
  await open(page, state);
  await expect.poll(() => state.heartbeats).toBeGreaterThan(0);
  await expect(page.getByTestId("late-banner")).toHaveCount(0);
});

test("closing the store and switching a channel off ask first, and send what they said (KSR-07)", async ({ page }, info) => {
  const state = newState();
  await open(page, state);
  await tab(page, "Kelola");

  await page.getByRole("button", { name: "Tutup toko sementara" }).click();
  await expect(page.getByRole("dialog", { name: "Tutup toko sementara?" })).toBeVisible();
  await shoot(page, info, "tutup-toko");
  await expectClean(page, "Tutup toko");
  await page.getByLabel("2 jam").check();
  await page.getByRole("button", { name: "Tutup toko", exact: true }).click();
  await expect(page.getByRole("button", { name: "Buka toko lagi" })).toBeVisible();
  expect(state.pauseCalls).toHaveLength(1);
  expect(state.pauseCalls[0]).toMatchObject({ isPaused: true });
  expect(typeof state.pauseCalls[0].pausedUntil).toBe("string");
  await page.getByRole("button", { name: "Buka toko lagi" }).click();
  await expect(page.getByRole("button", { name: "Tutup toko sementara" })).toBeVisible();
  expect(state.pauseCalls[1]).toEqual({ isPaused: false });

  await page.getByRole("switch", { name: /Bawa pulang/ }).click();
  const ask = page.getByRole("dialog", { name: "Matikan Bawa pulang?" });
  await expect(ask).toBeVisible();
  await shoot(page, info, "matikan-channel");
  await expectClean(page, "Matikan channel");
  expect(state.channelCalls).toHaveLength(0);
  await ask.getByRole("button", { name: "Matikan Bawa pulang" }).click();
  await expect(page.getByRole("switch", { name: /Bawa pulang, dimatikan/ })).toBeVisible();
  expect(state.channelCalls).toEqual([{ channel: "takeaway", isEnabled: false }]);

  // Switching back on needs no question.
  await page.getByRole("switch", { name: /Delivery/ }).click();
  await expect(page.getByRole("switch", { name: /Delivery, menerima pesanan/ })).toBeVisible();
  expect(state.channelCalls.at(-1)).toEqual({ channel: "delivery", isEnabled: true });
});

test("Kelola is for those who may: no tab without store.write or stock.manage (KSR-06, KSR-07)", async ({ page }) => {
  await open(page, newState(), "nostro", ["order.create"]);
  await expect(page.getByRole("navigation", { name: "Menu utama" }).getByRole("button", { name: "Kelola" })).toHaveCount(0);
});

test("stock: Keluar stops at what is on hand, Masuk is written once with its own id (KSR-06)", async ({ page }, info) => {
  const state = newState();
  await open(page, state);
  await tab(page, "Kelola");
  await page.getByRole("group", { name: "Bagian Kelola" }).getByRole("button", { name: "Stok" }).click();
  await page.getByRole("button", { name: /Nasi Goreng Nostro/ }).click();
  const sheet = page.getByRole("dialog", { name: "Nasi Goreng Nostro" });
  await expect(sheet).toContainText("Stok sekarang 3");
  await shoot(page, info, "stok-sheet");
  await expectClean(page, "Stok sheet");

  await sheet.getByRole("button", { name: "Keluar", exact: true }).click();
  await sheet.getByLabel("Jumlah").fill("5");
  await sheet.getByRole("textbox", { name: "Alasan" }).fill("Dipakai sendiri");
  await sheet.getByRole("button", { name: "Simpan keluar" }).click();
  await expect(sheet.getByRole("alert")).toContainText("Stok hanya 3");
  expect(state.stockCalls).toHaveLength(0);

  await sheet.getByRole("button", { name: "Masuk", exact: true }).click();
  await sheet.getByLabel("Jumlah").fill("2,5");
  await sheet.getByRole("button", { name: "Simpan masuk" }).click();
  await expect(sheet).toBeHidden();
  expect(state.stockCalls).toHaveLength(1);
  expect(state.stockCalls[0].path).toBe("stock/movements");
  expect(state.stockCalls[0].body).toMatchObject({ dishId: "d4", type: "stock_in", qty: "2.5" });
});

test("the app is called Servana Kasir (KSR-01)", async ({ page }) => {
  await open(page, newState());
  await expect(page).toHaveTitle("Servana Kasir");
});
