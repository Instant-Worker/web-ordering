import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { MERCHANT_SLUG, OWNER, STORE_ID } from "./env";
import { autoSave, counterApi, counterRp, counterTokens, crmTick, openSheet, rp, save, signInToStudio, studio } from "./helpers";

/*
 * One working day at Nostro Cafe Tebet, from set-up to loyalty points, through the real screens:
 *
 *   Servana Studio  the Owner sets payment at the counter, cash, PB1 and service charge, rounding,
 *                   sugar and extra-shot choices on Kopi Susu Gula Aren, a Counter device and a cashier.
 *   Servana Counter the cashier pairs the tablet, signs in and opens a shift.
 *   Servana Order   a guest scans table 1, orders with choices, leaves a phone number for points.
 *   Counter         the order shows up by itself (live socket, or polling when the socket is dropped), the cashier takes cash; the kitchen serves it.
 *   Order           the guest's status page follows along to "Selesai" and "Lunas".
 *   CRM             the scheduler relays the order; the guest is a member with the points in Studio.
 *                   A second order the cashier cancels earns nothing, and running the tick again changes nothing.
 *
 * The steps share one database and run in order (playwright.config.ts).
 */

test.describe.configure({ mode: "serial" });

const CASHIER = { email: "rina.kasir@nostro.test", name: "Rina", password: "rina-kasir-password" };
const GUEST_PHONE_TYPED = "0812 3456 7890";
const GUEST_PHONE = "+6281234567890";
const DEVICE = { name: "Kasir depan", code: "POS-01" };

// Kopi Susu Gula Aren 20.000 + Extra shot 6.000, and Ice Americano 30.000: subtotal 56.000.
// Dine in: service 5% of the subtotal = 2.800, then PB1 10% of the running total 58.800 = 5.880.
// 64.680 rounded to the nearest Rp100 = 64.700.
const SUBTOTAL = 56_000;
const SERVICE = 2_800;
const PB1 = 5_880;
const TOTAL = 64_700;
// Takeaway Ice Americano 30.000 + PB1 3.000, no service charge.
const TAKEAWAY_TOTAL = 33_000;
// 1 point per Rp10.000 spent (the program's default).
const POINTS = Math.floor(TOTAL / 10_000);

let browser: Browser;
let owner: Page;
let counter: Page;
let pairingCode = "";
let orderNo = "";

/** The Owner signed in on the same tablet, for the kitchen steps Rina's Kasir role may not do. */
async function kitchenTokens(request: APIRequestContext) {
  const { device } = await counterTokens(counter);
  const login = await request.post("/api/counter/v1/auth/login", {
    headers: { "x-device-token": device, "content-type": "application/json" },
    data: JSON.stringify({ email: OWNER.email, password: OWNER.password }),
  });
  expect(login.ok(), await login.text()).toBe(true);
  return { device, session: (await login.json()).data.sessionToken as string };
}

/** The member page's points figure: the value screen readers get, not the animation. */
const memberPoints = () => owner.getByRole("region", { name: "Poin" }).locator(".crm-points-line strong .admin-visually-hidden").first();
/** The member page's finished orders, one row each; a cancelled one is listed too. */
const memberOrders = () => owner.getByRole("region", { name: "Pesanan" }).locator("li").filter({ hasText: "Selesai" });
/** The member page's summary sentence, "... Total belanja Rp64.700." */
const memberSpend = () => owner.getByRole("region", { name: "Ringkasan orang ini" });

/** Back to Counter's screen underneath, with any order or payment sheet closed. */
async function closeCounterSheets() {
  const sheet = counter.getByRole("dialog");
  if (await sheet.isVisible()) await sheet.getByRole("button", { name: "Tutup" }).click();
  await expect(sheet).toBeHidden();
}

async function newPage(options: Parameters<Browser["newContext"]>[0] = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  return { context, page: await context.newPage() };
}

test.beforeAll(async ({ browser: b }) => {
  browser = b;
  owner = (await newPage()).page;
  counter = (await newPage({ viewport: { width: 1280, height: 800 } })).page;
});

test.afterAll(async () => {
  await browser.contexts().reduce((p, c) => p.then(() => c.close()), Promise.resolve());
});

test("Studio: the Owner sets up the store for orders paid at the counter", async () => {
  await signInToStudio(owner, OWNER.email, OWNER.password);

  // Both channels paid at the counter, so guest orders go straight to the kitchen.
  await owner.goto(studio(`/stores/${STORE_ID}?tab=cara-pesan`));
  for (const [name, button] of [
    ["Makan di tempat", "Simpan makan di tempat"],
    ["Bawa pulang", "Simpan bawa pulang"],
  ]) {
    const form = owner.getByRole("form", { name });
    await form.getByRole("radio", { name: /^Bayar di kasir/ }).check({ force: true });
    await save(form, button);
  }

  // Cash at the counter, for Counter's pay sheet.
  await owner.goto(studio("/payments"));
  const methods = owner.getByRole("form", { name: "Metode untuk semua toko" });
  await methods.getByLabel("Tunai", { exact: true }).check({ force: true });
  await save(methods, "Simpan metode");

  // Service 5% on dine in, then PB1 10% on the running total, rounded to Rp100.
  await owner.goto(studio("/charges"));
  for (const charge of [
    { name: "Service", code: "service", type: "service", rate: "5", base: "subtotal", takeaway: false },
    { name: "PB1", code: "pb1", type: "tax", rate: "10", base: "running_total", takeaway: true },
  ]) {
    await openSheet(owner, "Tambah biaya");
    const form = owner.getByRole("form", { name: "Tambah biaya" });
    await form.getByLabel("Nama di struk").fill(charge.name);
    await form.getByLabel("Kode").fill(charge.code);
    await form.getByLabel("Jenis").selectOption(charge.type);
    await form.getByRole("textbox", { name: "Besar biaya" }).fill(charge.rate);
    await form.getByLabel("Dihitung dari").selectOption(charge.base);
    await form.getByLabel("Bawa pulang").setChecked(charge.takeaway, { force: true });
    await save(form, "Tambah biaya");
  }
  const rounding = owner.getByRole("form", { name: "Pembulatan semua toko" });
  await rounding.getByRole("radio", { name: "Ke Rp100 terdekat" }).check({ force: true });
  await save(rounding, "Simpan");

  // Kopi Susu Gula Aren: sugar is required (one of two), extra shot is optional at Rp6.000.
  await owner.goto(studio("/menu"));
  await owner.getByRole("link", { name: /^Kopi Susu Gula Aren/ }).first().click();
  await expect(owner).toHaveURL(/\/menu\/[0-9a-f-]{36}$/);
  for (const group of [
    { name: "Gula", rule: "Wajib pilih satu", max: 1, options: [["Gula normal", ""], ["Less sugar", ""]] },
    { name: "Tambahan", rule: "Boleh pilih beberapa", max: 2, options: [["Extra shot", "6000"]] },
  ]) {
    // A group and its options go in one form, and the rule is one plain question.
    const add = await openSheet(owner, "Tambah grup pilihan");
    await add.getByLabel("Nama grup", { exact: true }).fill(group.name);
    await add.getByRole("radio", { name: group.rule }).check({ force: true });
    if (group.max > 1) await add.getByLabel("Paling banyak").fill(String(group.max));
    for (const [index, [option, delta]] of group.options.entries()) {
      await add.getByLabel(`Nama pilihan ${index + 1}`, { exact: true }).fill(option);
      if (delta) await add.getByLabel(`Tambahan harga pilihan ${index + 1}`).fill(delta);
    }
    // The page re-renders with the new group and folds this sheet away, so the group itself is the confirmation.
    await add.getByRole("button", { name: "Simpan grup dan pilihannya" }).click();
    const article = owner.locator("article", { has: owner.getByRole("heading", { level: 3, name: new RegExp(`^${group.name} ·`) }) });
    await expect(article).toBeVisible();
    for (const [option] of group.options) await expect(article).toContainText(option);
  }

  // A Counter tablet for the front till.
  await owner.goto(studio(`/stores/${STORE_ID}/devices`));
  await openSheet(owner, "Tambah perangkat");
  const device = owner.getByRole("form", { name: "Perangkat baru" });
  await device.getByLabel("Nama", { exact: true }).fill(DEVICE.name);
  await device.getByRole("textbox", { name: /Kode Nama singkat/ }).fill(DEVICE.code);
  await device.getByRole("button", { name: "Buat kode pasang" }).click();
  const code = owner.getByLabel(`Kode pasang ${DEVICE.name}`);
  await expect(code).toHaveText(/^[A-Z2-9]{8}$/);
  pairingCode = (await code.textContent())!.trim();

  // A cashier, invited by link (no email is sent) and joining with her own password.
  await owner.goto(studio("/staff"));
  const invite = owner.getByRole("form", { name: "Undang staf" });
  await invite.getByLabel("Email").fill(CASHIER.email);
  await invite.getByLabel("Nama (opsional)").fill(CASHIER.name);
  await invite.getByLabel("Semua cabang, termasuk cabang baru nanti").check();
  await invite.getByRole("button", { name: "Buat link undangan" }).click();
  const link = await owner.getByRole("region", { name: `Link untuk ${CASHIER.email}` }).getByLabel("Link undangan").inputValue();
  const { context, page: joining } = await newPage();
  await joining.goto(link);
  await joining.getByLabel("Nama Anda").fill(CASHIER.name);
  await joining.getByLabel("Password", { exact: true }).fill(CASHIER.password);
  await joining.getByLabel("Ulangi password").fill(CASHIER.password);
  await joining.getByRole("button", { name: "Buat akun dan gabung" }).click();
  await expect(joining).not.toHaveURL(/\/admin\/invite\//);
  await context.close();

  // Loyalty points are on from the start.
  await owner.goto(studio("/crm/program"));
  await expect(owner.getByText(/belanja Rp10\.000 = 1 poin/)).toBeVisible();
});

test("Counter: the cashier pairs the tablet, signs in and opens a shift", async () => {
  await counter.goto("/counter");
  await expect(counter.getByRole("heading", { name: "Hubungkan perangkat ini" })).toBeVisible();
  await counter.getByLabel("Kode pasang", { exact: true }).fill(pairingCode);
  await counter.getByRole("button", { name: "Hubungkan" }).click();

  await expect(counter.getByRole("heading", { name: "Masuk sebagai kasir" })).toBeVisible();
  await counter.getByLabel("Email").fill(CASHIER.email);
  await counter.getByLabel("Kata sandi").fill(CASHIER.password);
  await counter.getByRole("button", { name: "Masuk" }).click();

  await expect(counter.getByRole("heading", { name: "Buka shift" })).toBeVisible();
  await counter.getByLabel("Kas awal", { exact: true }).fill("200000");
  await counter.getByRole("button", { name: "Buka shift" }).click();

  await counter.getByRole("navigation", { name: "Menu utama" }).getByRole("button", { name: "Pesanan" }).click();
  await expect(counter.getByRole("group", { name: "Lihat" })).toBeVisible();
});

test("Order: a guest at table 1 orders with choices and a phone number; Counter sees it without reloading", async () => {
  const { page: guest } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await guest.goto(`/order/${MERCHANT_SLUG}?t=dev-table-1`);
  await expect(guest).toHaveURL(new RegExp(`/order/${MERCHANT_SLUG}/menu$`));

  // A dish with required choices opens its sheet; the add button waits for the sugar choice.
  await guest.getByRole("button", { name: "Tambah Kopi Susu Gula Aren" }).first().click();
  const sheet = guest.getByRole("dialog", { name: "Kopi Susu Gula Aren" });
  await sheet.getByLabel("Less sugar").check();
  await sheet.getByLabel("Extra shot").check();
  await sheet.getByRole("button", { name: `Tambah · ${rp(26_000)}` }).click();
  await expect(sheet).toBeHidden();

  // A plain dish is added in one tap.
  await guest.getByRole("button", { name: "Tambah Ice Americano" }).first().click();

  await guest.getByRole("button", { name: /Lihat keranjang/ }).click();
  await expect(guest.getByRole("heading", { name: "Keranjang" })).toBeVisible();
  await guest.getByRole("button", { name: "Lanjut", exact: true }).click();

  await expect(guest.getByRole("heading", { name: "Bayar di kasir" })).toBeVisible();
  const bill = guest.locator(".checkout-bill");
  await expect(bill).toContainText(rp(SUBTOTAL));
  await expect(bill).toContainText(rp(SERVICE));
  await expect(bill).toContainText(rp(PB1));
  await expect(guest.locator(".checkout-bill__total")).toContainText(rp(TOTAL));

  await guest.getByLabel("Nama untuk dipanggil").fill("Sari");
  // A typo is caught on the page and nothing is sent.
  const phone = guest.getByLabel(/^Nomor HP/);
  await phone.fill("12345");
  await guest.getByRole("button", { name: "Kirim pesanan" }).click();
  await expect(guest.getByText("Nomor HP belum benar")).toBeVisible();
  await expect(phone).toHaveAttribute("aria-invalid", "true");
  await phone.fill(GUEST_PHONE_TYPED);

  const sentAt = Date.now();
  await guest.getByRole("button", { name: "Kirim pesanan" }).click();
  await expect(guest).toHaveURL(new RegExp(`/order/${MERCHANT_SLUG}/status/[0-9a-f-]{36}$`));
  const number = guest.getByRole("heading", { name: /^Nomor pesanan / });
  await expect(number).toBeVisible();
  orderNo = (await number.getAttribute("aria-label"))!.replace("Nomor pesanan ", "");
  const status = guest.getByRole("region", { name: "Pesananmu", exact: true });
  await expect(status).toContainText("Diterima");
  await expect(status).toContainText("Bayar di kasir");

  // Counter was left on its order list: the live socket brings the order in, no reload.
  const row = counter.getByRole("button", { name: /^Meja 1, .*Buka detail$/ });
  await expect(row).toBeVisible({ timeout: 5_000 });
  expect(Date.now() - sentAt, "order reaches Counter within 5 seconds").toBeLessThan(5_000);
  await expect(row).toContainText(counterRp(TOTAL));
  await expect(row).toContainText("Bayar di kasir");

  // Keep the guest's page open for the next step.
  test.info().annotations.push({ type: "order", description: orderNo });
  guestPage = guest;
});

let guestPage: Page;

test("Counter: the cashier takes cash, the kitchen serves, and the guest's page says it is done", async ({ request }) => {
  await counter.getByRole("button", { name: /^Meja 1, .*Buka detail$/ }).click();
  await counter.getByRole("button", { name: new RegExp(`^Bayar ${counterRp(TOTAL).source}`) }).click();
  await counter.getByRole("radiogroup", { name: "Metode bayar" }).getByRole("radio", { name: "Tunai", exact: true }).click();
  await counter.getByRole("group", { name: "Uang pas dan pecahan" }).getByRole("button", { name: "Uang pas" }).click();
  await counter.getByRole("button", { name: new RegExp(`^Terima ${counterRp(TOTAL).source}`) }).click();
  await expect(counter.getByRole("heading", { name: "Lunas" })).toBeVisible();
  await counter.getByRole("button", { name: "Pesanan baru" }).click();
  await closeCounterSheets();

  // The kitchen marks the items served. Rina's Kasir role cannot; the Owner signs in on the same tablet
  // (the kitchen screen lives in the Android app and uses this API).
  const tokens = await kitchenTokens(request);
  const open = (await counterApi(request, tokens, "GET", "orders?scope=today")) as { id: string; orderNo: string }[];
  const order = open.find((o) => o.orderNo === orderNo)!;
  expect(order, `order ${orderNo} is on Counter`).toBeTruthy();
  const detail = await counterApi(request, tokens, "GET", `orders/${order.id}`);
  expect(detail).toMatchObject({ status: "placed", paymentStatus: "paid", grandTotal: TOTAL, paidTotal: TOTAL, outstanding: 0 });
  const itemIds = (detail.items as { id: string }[]).map((item) => item.id);
  await counterApi(request, tokens, "POST", "kitchen/items/status", { itemIds, status: "served" });
  expect(await counterApi(request, tokens, "GET", `orders/${order.id}`)).toMatchObject({ status: "completed", paymentStatus: "paid" });

  // The guest's page polls every 10 seconds.
  const status = guestPage.getByRole("region", { name: "Pesananmu", exact: true });
  await expect(status).toContainText("Selesai", { timeout: 20_000 });
  await expect(status).toContainText("Lunas");
});

test("CRM: the scheduler relays the order and the guest is a member with points", async ({ request }) => {
  const report = await crmTick(request);
  expect(report.errors).toEqual([]);
  expect(report.relay.failed).toBe(0);
  expect(report.relay.applied).toBeGreaterThanOrEqual(1);

  await owner.goto(studio("/crm/customers"));
  await owner.getByLabel("Cari").fill(GUEST_PHONE_TYPED);
  await owner.getByRole("button", { name: "Terapkan" }).click();
  const member = owner.getByRole("row", { name: /Sari/ });
  await expect(member).toContainText(rp(TOTAL));
  await member.getByRole("link").first().click();
  await owner.getByRole("link", { name: "Buka detail lengkap" }).click();

  await expect(owner.getByRole("heading", { level: 1, name: "Sari" })).toBeVisible();
  await expect(memberPoints()).toHaveText(String(POINTS));
  await expect(memberOrders()).toHaveCount(1);
  await expect(owner.getByText("0812-3456-7890")).toBeVisible();
  // The order is listed with the points it earned.
  await expect(owner.getByText(new RegExp(`QR meja · ${orderNo} · \\+${POINTS} poin`))).toBeVisible();
  test.info().annotations.push({ type: "member", description: GUEST_PHONE });
});

test("CRM: a cancelled order earns nothing, and running the tick again changes nothing", async ({ request }) => {
  test.setTimeout(120_000);
  // Counter loses its live socket (a proxy that drops WebSockets); its order list still polls.
  await counter.routeWebSocket(/\/api\/counter\/v1\/live/, (ws) => ws.close());
  await counter.reload();
  await counter.getByRole("navigation", { name: "Menu utama" }).getByRole("button", { name: "Pesanan" }).click();
  await expect(counter.getByRole("banner").getByRole("status")).toHaveText("Live terputus", { timeout: 15_000 });

  // The same guest orders a takeaway, then changes their mind at the counter.
  const { page: guest } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await guest.goto(`/order/${MERCHANT_SLUG}?store=TBT&channel=takeaway`);
  await guest.getByRole("button", { name: "Tambah Ice Americano" }).first().click();
  await guest.getByRole("button", { name: /Lihat keranjang/ }).click();
  await guest.getByRole("button", { name: "Lanjut", exact: true }).click();
  await expect(guest.locator(".checkout-bill__total")).toContainText(rp(TAKEAWAY_TOTAL));
  await guest.getByLabel("Nama untuk dipanggil").fill("Sari");
  await guest.getByLabel(/^Nomor HP/).fill("+62 812-3456-7890");
  await guest.getByRole("button", { name: "Kirim pesanan" }).click();
  await expect(guest).toHaveURL(new RegExp(`/order/${MERCHANT_SLUG}/status/[0-9a-f-]{36}$`));

  // Counter polls every 30 seconds without the socket.
  const row = counter.getByRole("button", { name: /^Bawa pulang, .*Buka detail$/ });
  await expect(row).toBeVisible({ timeout: 40_000 });
  await row.click();
  await counter.getByRole("button", { name: "Batalkan pesanan", exact: true }).click();
  await counter.getByRole("radio", { name: "Tamu tidak jadi" }).click();
  await counter.getByRole("button", { name: "Batalkan pesanan" }).click();
  await expect(guest.getByRole("heading", { name: "Pesanan dibatalkan" })).toBeVisible({ timeout: 20_000 });
  await closeCounterSheets();

  const report = await crmTick(request);
  expect(report.errors).toEqual([]);
  const again = await crmTick(request);
  expect(again.relay.applied).toBe(0);

  await owner.reload();
  await expect(owner.getByRole("heading", { level: 1, name: "Sari" })).toBeVisible();
  // Still the points of the first order only.
  await expect(memberPoints()).toHaveText(String(POINTS));
  await expect(memberOrders()).toHaveCount(1);
});

test("Counter: a walk-in pays at the till with a phone number, and the points join the same member", async ({ request }) => {
  // Black Tea 15.000 takeaway + PB1 1.500.
  const total = 16_500;
  await counter.getByRole("navigation", { name: "Menu utama" }).getByRole("button", { name: "Jual" }).click();
  const cart = counter.getByRole("region", { name: "Keranjang" });
  await cart.getByRole("button", { name: "Bawa pulang" }).click();
  await counter.getByRole("button", { name: /^Black Tea, Rp/ }).click();

  // A typo blocks payment instead of losing the points.
  const phone = cart.getByLabel("No. HP pelanggan (poin atau stempel)");
  await phone.fill("12345");
  await expect(cart.getByText("Nomor HP belum benar")).toBeVisible();
  const pay = cart.getByRole("button", { name: new RegExp(`^Bayar ${counterRp(total).source}`) });
  await expect(pay).toBeDisabled();
  await phone.fill("62 812 3456 7890");
  await cart.getByLabel("Nama pelanggan").fill("Sari");
  await pay.click();

  await counter.getByRole("radiogroup", { name: "Metode bayar" }).getByRole("radio", { name: "Tunai", exact: true }).click();
  await counter.getByRole("group", { name: "Uang pas dan pecahan" }).getByRole("button", { name: "Uang pas" }).click();
  await counter.getByRole("button", { name: new RegExp(`^Terima ${counterRp(total).source}`) }).click();
  await expect(counter.getByRole("heading", { name: "Lunas" })).toBeVisible();
  await counter.getByRole("button", { name: "Pesanan baru" }).click();

  // Served by the kitchen, so it is complete and earns points.
  const tokens = await kitchenTokens(request);
  const today = (await counterApi(request, tokens, "GET", "orders?scope=today")) as { id: string; source: string; grandTotal: number }[];
  const sale = today.find((o) => o.source === "console" && o.grandTotal === total)!;
  expect(sale, "the till sale is on Counter").toBeTruthy();
  const detail = await counterApi(request, tokens, "GET", `orders/${sale.id}`);
  await counterApi(request, tokens, "POST", "kitchen/items/status", { itemIds: (detail.items as { id: string }[]).map((i) => i.id), status: "served" });

  expect((await crmTick(request)).errors).toEqual([]);
  await owner.reload();
  // 6 points from the table order plus 1 from Rp16.500, on the member found by the same number.
  await expect(memberPoints()).toHaveText(String(POINTS + 1));
  await expect(memberOrders()).toHaveCount(2);
  await expect(memberSpend()).toContainText(`Total belanja ${rp(TOTAL + total)}`);
});

test("Order: a sold-out dish cannot be added, and a price changed during checkout is shown before sending", async () => {
  // The Owner marks Ice Americano sold out at Tebet, on both channels at once.
  await owner.goto(studio("/menu"));
  await owner.getByRole("link", { name: /^Ice Americano Rp/ }).first().click();
  const tebet = owner.locator("fieldset", { has: owner.locator("legend", { hasText: "Nostro Cafe Tebet" }) });
  // One "Tersedia" covers every channel of the store (#188).
  // Retried: a tap that lands before React hydrates is dropped by the re-render.
  await expect(async () => {
    await tebet.getByRole("checkbox", { name: "Tersedia di Nostro Cafe Tebet" }).setChecked(false, { force: true, timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await save(owner.locator("form", { has: tebet }), "Simpan harga per cabang");

  const { page: guest } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await guest.goto(`/order/${MERCHANT_SLUG}?store=TBT&channel=takeaway`);
  await expect(guest.getByRole("button", { name: "Lihat Ice Americano" }).first()).toBeVisible();
  await expect(guest.getByRole("button", { name: "Tambah Ice Americano" })).toHaveCount(0);

  // Hot Americano 25.000 + PB1 2.500 when the guest reaches checkout.
  await guest.getByRole("button", { name: "Tambah Hot Americano" }).first().click();
  await guest.getByRole("button", { name: /Lihat keranjang/ }).click();
  await guest.getByRole("button", { name: "Lanjut", exact: true }).click();
  await expect(guest.locator(".checkout-bill__total")).toContainText(rp(27_500));

  // Meanwhile the Owner raises it to 27.000.
  await owner.goto(studio("/menu"));
  await owner.getByRole("link", { name: /^Hot Americano\b/ }).first().click();
  const detail = owner.getByRole("region", { name: "Info & harga" });
  await detail.getByLabel("Harga jual (Rp)").fill("27000");
  await autoSave(detail.getByLabel("Harga jual (Rp)"));

  // The guest is told before anything is sent, and sends with the new total: 27.000 + 2.700.
  // The store asks for a name and phone number (the default, #164).
  await guest.getByLabel("Nama untuk dipanggil").fill("Bayu");
  await guest.getByLabel(/^Nomor HP/).fill("0812 3456 7891");
  await guest.getByRole("button", { name: "Kirim pesanan" }).click();
  await expect(guest.getByText("Harga atau biaya berubah")).toBeVisible();
  // The new total is on the page beside the button, which still says what it does (#367).
  await expect(guest.locator(".payment-dock strong")).toHaveText(rp(29_700));
  await guest.getByRole("button", { name: "Kirim pesanan" }).click();
  await expect(guest).toHaveURL(new RegExp(`/order/${MERCHANT_SLUG}/status/[0-9a-f-]{36}$`));
});

test("Order: while the Owner pauses the store, the menu says so and orders are refused, and they come back after", async () => {
  // A guest already has a cart open when the Owner pauses.
  const { page: guest } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await guest.goto(`/order/${MERCHANT_SLUG}?store=TBT&channel=takeaway`);
  await expect(guest.locator(".store-notice")).toHaveCount(0);
  await guest.getByRole("button", { name: "Tambah Black Tea" }).first().click();
  await guest.getByRole("button", { name: /Lihat keranjang/ }).click();

  await owner.goto(studio(`/stores/${STORE_ID}`));
  const pause = owner.getByRole("form", { name: "Jeda pesanan" });
  await pause.getByText("Sampai dibuka").click();
  await save(pause, "Jeda sekarang");

  // The server refuses the cart that was already open.
  await guest.getByRole("button", { name: "Lanjut", exact: true }).click();
  await expect(guest.locator(".checkout-alert[role=alert]")).toContainText("Cabang sedang tidak menerima pesanan online");

  // A guest who opens the menu now is told first, and has nothing to add.
  const { page: late } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await late.goto(`/order/${MERCHANT_SLUG}?store=TBT&channel=takeaway`);
  await expect(late.getByRole("status").filter({ hasText: "Pesanan online sedang dijeda" })).toBeVisible();
  await expect(late.getByRole("button", { name: "Lihat Black Tea" }).first()).toBeVisible();
  await expect(late.getByRole("button", { name: /^Tambah / })).toHaveCount(0);
  await late.getByRole("button", { name: "Lihat Black Tea" }).first().click();
  await expect(late.getByRole("button", { name: "Belum bisa dipesan" })).toBeDisabled();

  await owner.reload();
  await save(owner.getByRole("form", { name: "Jeda pesanan" }), "Buka pesanan lagi");
  // The cart is kept in the browser (#164), so after a reload the guest goes on with it.
  await guest.goto(`/order/${MERCHANT_SLUG}?store=TBT&channel=takeaway`);
  await expect(guest.locator(".store-notice")).toHaveCount(0);
  await guest.getByRole("button", { name: /Lihat keranjang/ }).click();
  await guest.getByRole("button", { name: "Lanjut", exact: true }).click();
  await guest.getByLabel("Nama untuk dipanggil").fill("Bayu");
  await guest.getByLabel(/^Nomor HP/).fill("0812 3456 7891");
  await guest.getByRole("button", { name: "Kirim pesanan" }).click();
  await expect(guest).toHaveURL(new RegExp(`/order/${MERCHANT_SLUG}/status/[0-9a-f-]{36}$`));
});

test("Order: a store switched to e-menu shows the menu without ordering, in both languages", async () => {
  await owner.goto(studio(`/stores/${STORE_ID}?tab=cara-pesan`));
  const settings = owner.getByRole("form", { name: "Pengaturan toko" });
  const row = settings.locator(".studio-setting", { has: owner.locator("label", { hasText: "Mode Servana Order" }) });
  await row.getByRole("button", { name: /ubah untuk toko ini/ }).click();
  await row.locator("#setting-web_ordering_mode").selectOption("view_only");
  await save(settings, "Simpan pengaturan");

  const { page: guest } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await guest.goto(`/order/${MERCHANT_SLUG}?store=TBT&channel=takeaway`);
  await expect(guest.getByRole("status").filter({ hasText: "Menu untuk dilihat" })).toContainText("Pesan langsung ke kasir");
  await expect(guest.getByRole("button", { name: "Lihat Black Tea" }).first()).toBeVisible();
  await expect(guest.getByRole("button", { name: /^Tambah / })).toHaveCount(0);
  await guest.getByRole("button", { name: "Ganti bahasa: ID EN" }).click();
  await expect(guest.getByRole("status").filter({ hasText: "View-only menu" })).toBeVisible();

  // Back to taking orders, for anyone running more steps after this one.
  await owner.reload();
  await row.getByRole("button", { name: /kembalikan ke default/ }).click();
  await save(settings, "Simpan pengaturan");
  await guest.reload();
  await expect(guest.locator(".store-notice")).toHaveCount(0);
});
