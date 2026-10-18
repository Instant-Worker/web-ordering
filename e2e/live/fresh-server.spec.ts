import { randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { counterApi, counterRp, counterTokens, openSheet, rp, save } from "../helpers";

/*
 * A smoke test for a deployed Servana, from an empty database to loyalty points, through the real
 * screens. It needs nothing seeded and never resets anything: each run signs up a new merchant
 * named "Servana Uji <run>" and leaves it there. See e2e/README.md.
 *
 *   Servana Studio  a new Owner signs up, adds a dish, takes orders at the counter with cash, adds a Counter device.
 *   Servana Counter the Owner pairs the tablet, signs in and opens a shift.
 *   Servana Order   a guest orders takeaway and leaves a phone number for points.
 *   Counter         the order shows up; the Owner takes cash and serves it.
 *   CRM             the scheduler relays the order; the guest is a member with the points.
 */

test.describe.configure({ mode: "serial" });

const RUN = `${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomBytes(3).toString("hex")}`;
const OWNER = { business: `Servana Uji ${RUN}`, name: "Pemilik Uji", email: `uji+${RUN}@servana.test`, password: randomBytes(12).toString("base64url") };
const DISH = { name: "Kopi Uji", price: 25_000 };
const GUEST = { name: "Tamu Uji", phone: "0812 0000 1111" };
// Two cups, no charges set up: 50.000, which is 5 points at 1 point per Rp10.000.
const TOTAL = 2 * DISH.price;
const POINTS = Math.floor(TOTAL / 10_000);

const cronSecret = process.env.E2E_CRON_SECRET;

let browser: Browser;
let owner: Page;
let counter: Page;
let slug = "";
let storeId = "";
let pairingCode = "";
let orderNo = "";

const studio = (path = "") => `/admin/m/${slug}${path}`;

async function newPage(options: Parameters<Browser["newContext"]>[0] = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  return { context, page: await context.newPage() };
}

async function crmTick(request: APIRequestContext) {
  const response = await request.post("/api/internal/crm/tick", { headers: { authorization: `Bearer ${cronSecret}` } });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as { relay: { applied: number; failed: number }; errors: unknown[] };
}

test.beforeAll(async ({ browser: b }) => {
  expect(cronSecret, "E2E_CRON_SECRET is the deployed CRM_CRON_SECRET").toBeTruthy();
  browser = b;
  owner = (await newPage()).page;
  counter = (await newPage({ viewport: { width: 1280, height: 800 } })).page;
});

test.afterAll(async () => {
  await browser.contexts().reduce((p, c) => p.then(() => c.close()), Promise.resolve());
});

test("Studio: a new Owner signs up and sets up a store for orders paid at the counter", async () => {
  await owner.goto("/admin/signup");
  await owner.getByLabel("Nama usaha").fill(OWNER.business);
  await owner.getByLabel("Nama Anda").fill(OWNER.name);
  await owner.getByLabel("Email").fill(OWNER.email);
  await owner.getByLabel("Password").fill(OWNER.password);
  await owner.getByRole("button", { name: "Daftar" }).click();
  await expect(owner).toHaveURL(/\/admin\/m\/[a-z0-9-]+\/setup$/);
  slug = new URL(owner.url()).pathname.split("/")[3];
  await expect(owner.getByRole("heading", { level: 1, name: `Siapkan ${OWNER.business}` })).toBeVisible();

  // One dish in one category.
  await owner.goto(studio("/menu"));
  const category = owner.locator("form", { has: owner.getByLabel("Kategori baru") });
  await category.getByLabel("Kategori baru").fill("Kopi");
  await save(category, "Tambah kategori");
  await owner.getByRole("link", { name: "Tambah menu", exact: true }).click();
  await owner.getByRole("textbox", { name: "Nama", exact: true }).fill(DISH.name);
  await owner.getByRole("textbox", { name: "Harga", exact: true }).fill(String(DISH.price));
  await owner.getByRole("group", { name: /Kategori/ }).getByRole("radio", { name: "Kopi" }).check({ force: true });
  await owner.getByRole("button", { name: "Simpan dan tampilkan" }).click();
  await owner.getByRole("link", { name: "Lengkapi di editor" }).click();
  await expect(owner).toHaveURL(/\/menu\/[0-9a-f-]{36}$/);

  // Both channels paid at the counter, with cash.
  await owner.goto(studio("/stores"));
  await owner.getByRole("link", { name: OWNER.business }).first().click();
  await expect(owner).toHaveURL(/\/stores\/[0-9a-f-]{36}$/);
  storeId = new URL(owner.url()).pathname.split("/").pop()!;
  for (const [name, button] of [
    ["Makan di tempat", "Simpan makan di tempat"],
    ["Bawa pulang", "Simpan bawa pulang"],
  ]) {
    const form = owner.getByRole("form", { name });
    await form.getByRole("radio", { name: /^Bayar di kasir/ }).check({ force: true });
    await save(form, button);
  }
  await owner.goto(studio("/payments"));
  const methods = owner.getByRole("form", { name: "Metode untuk semua toko" });
  await methods.getByLabel("Bayar di kasir").check({ force: true });
  await save(methods, "Simpan metode");

  // A Counter tablet.
  await owner.goto(studio(`/stores/${storeId}/devices`));
  await openSheet(owner, "Tambah perangkat");
  const device = owner.getByRole("form", { name: "Perangkat baru" });
  await device.getByLabel("Nama").fill("Kasir uji");
  await device.getByLabel("Kode").fill("UJI-01");
  await device.getByRole("button", { name: "Buat kode pemasangan" }).click();
  const code = owner.getByLabel("Kode pemasangan Kasir uji");
  await expect(code).toHaveText(/^[A-Z2-9]{8}$/);
  pairingCode = (await code.textContent())!.trim();
});

test("Counter: the Owner pairs the tablet, signs in and opens a shift", async () => {
  await counter.goto("/counter");
  await counter.getByLabel("Kode pairing").fill(pairingCode);
  await counter.getByRole("button", { name: "Hubungkan" }).click();
  await expect(counter.getByRole("heading", { name: "Masuk sebagai kasir" })).toBeVisible();
  await counter.getByLabel("Email").fill(OWNER.email);
  await counter.getByLabel("Kata sandi").fill(OWNER.password);
  await counter.getByRole("button", { name: "Masuk" }).click();
  await expect(counter.getByRole("heading", { name: "Buka shift" })).toBeVisible();
  await counter.getByLabel("Kas awal", { exact: true }).fill("100000");
  await counter.getByRole("button", { name: "Buka shift" }).click();
  await counter.getByRole("navigation", { name: "Menu utama" }).getByRole("button", { name: "Pesanan" }).click();
  await expect(counter.getByRole("group", { name: "Tampilkan" })).toBeVisible();
});

test("Order: a guest orders takeaway with a phone number, and Counter gets it", async () => {
  const { page: guest } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await guest.goto(`/order/${slug}?store=UTAMA&channel=takeaway`);
  await expect(guest).toHaveURL(new RegExp(`/order/${slug}/menu$`));
  await expect(guest.locator(".store-notice")).toHaveCount(0);
  const add = guest.getByRole("button", { name: `Tambah ${DISH.name}` }).first();
  await add.click();
  await guest.getByRole("button", { name: `Tambah jumlah: ${DISH.name}` }).click();
  await guest.getByRole("button", { name: /Lihat keranjang/ }).click();
  await guest.getByRole("button", { name: "Lanjut ke pembayaran" }).click();
  await expect(guest.locator(".checkout-bill__total")).toContainText(rp(TOTAL));
  await guest.getByLabel("Nama untuk dipanggil").fill(GUEST.name);
  await guest.getByLabel(/^Nomor HP/).fill(GUEST.phone);
  await guest.getByRole("button", { name: "Kirim pesanan" }).click();
  await expect(guest).toHaveURL(new RegExp(`/order/${slug}/status/[0-9a-f-]{36}$`));
  const number = guest.getByRole("heading", { name: /^Nomor pesanan / });
  orderNo = (await number.getAttribute("aria-label"))!.replace("Nomor pesanan ", "");

  // Live socket, or Counter's polling when a proxy drops it.
  const row = counter.getByRole("button", { name: new RegExp(GUEST.name) }).filter({ hasText: "Bawa pulang" });
  await expect(row).toBeVisible({ timeout: 40_000 });
  await expect(row).toContainText(counterRp(TOTAL));
});

test("Counter: the Owner takes cash and serves the order", async ({ request }) => {
  await counter.getByRole("button", { name: new RegExp(GUEST.name) }).filter({ hasText: "Bawa pulang" }).click();
  await counter.getByRole("button", { name: new RegExp(`^Bayar ${counterRp(TOTAL).source}`) }).click();
  await counter.getByRole("radiogroup", { name: "Metode bayar" }).getByRole("radio", { name: "Bayar di kasir" }).click();
  await counter.getByRole("group", { name: "Uang pas dan pecahan" }).getByRole("button", { name: "Uang pas" }).click();
  await counter.getByRole("button", { name: new RegExp(`^Terima ${counterRp(TOTAL).source}`) }).click();
  await expect(counter.getByRole("heading", { name: "Lunas" })).toBeVisible();

  const tokens = await counterTokens(counter);
  const today = (await counterApi(request, tokens, "GET", "orders?scope=today")) as { id: string; orderNo: string }[];
  const order = today.find((o) => o.orderNo === orderNo)!;
  expect(order, `order ${orderNo} is on Counter`).toBeTruthy();
  const detail = await counterApi(request, tokens, "GET", `orders/${order.id}`);
  await counterApi(request, tokens, "POST", "kitchen/items/status", { itemIds: (detail.items as { id: string }[]).map((i) => i.id), status: "served" });
  expect(await counterApi(request, tokens, "GET", `orders/${order.id}`)).toMatchObject({ status: "completed", paymentStatus: "paid" });
});

test("CRM: the scheduler relays the order, and the guest is a member with points", async ({ request }) => {
  // The deployed scheduler may have relayed it already; either way nothing fails.
  const report = await crmTick(request);
  expect(report.errors).toEqual([]);
  expect(report.relay.failed).toBe(0);

  await owner.goto(studio("/crm/customers"));
  await owner.getByLabel("Cari").fill(GUEST.phone);
  await owner.getByRole("button", { name: "Terapkan" }).click();
  const member = owner.getByRole("row", { name: new RegExp(GUEST.name) });
  await expect(member).toContainText(rp(TOTAL));
  await member.getByRole("link").first().click();
  const fact = (label: string) => owner.locator("dl div", { has: owner.locator(`dt:text-is("${label}")`) }).locator("dd .admin-visually-hidden");
  await expect(fact("Poin")).toHaveText(String(POINTS));
  await expect(fact("Order selesai")).toHaveText("1");
});
