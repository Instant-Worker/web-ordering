// @vitest-environment happy-dom
import { readFile } from "node:fs/promises";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { getOrderingCopy } from "@/lib/ordering/copy";

/*
 * Guard for QA's S3 on #592: the checkout line about the WhatsApp struk must survive the real wiring.
 * The page is loaded by `loadOrderPage`, as the layout does, and its `tenant` and `entry` go into
 * checkout as `OrderProvider` hands them on. The first version put the flag on `entry` and read it from
 * `tenant`, and a test that set the flag by hand stayed green.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const LINE = "Struk dikirim ke WhatsApp nomor ini setelah pesanan dibayar.";

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => "closed" }));

describe.skipIf(!testDatabaseUrl)("checkout's WhatsApp struk line, from the page the server builds (#592)", () => {
  let db: Kysely<DB>;
  let root: Root | null = null;
  let host: HTMLElement;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter", is_enabled: true }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
  });
  afterAll(async () => {
    await db?.destroy();
  });
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "x", message: "" } }), { status: 500 })));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host.remove();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function checkout() {
    const { loadOrderPage } = await import("@/server/order/menu");
    const { CheckoutExperience } = await import("@/components/ordering/CheckoutExperience");
    const page = (await loadOrderPage(db, "nostro-cafe", { kind: "store", storeCode: "TBT", channel: "takeaway" }))!;
    const mode = page.tenant.serviceModes[0];
    order.value = {
      // As OrderProvider passes them: the page's tenant and entry, untouched.
      tenant: page.tenant,
      entry: page.entry,
      cart: {
        tenantId: page.tenant.id,
        serviceMode: mode,
        lines: [{ id: "line-1", tenantId: page.tenant.id, menuSnapshotId: "menu", menuItemId: "dish", menuItemName: "Kopi", basePriceRupiah: 20_000, quantity: 1, selectedModifierOptions: [], note: "" }],
      },
      copy: getOrderingCopy("id"),
      menu: page.menu,
      locale: "id",
      orderingBlock: null,
      loyalty: null,
      voucherCode: null,
      setVoucherCode: () => undefined,
      setLoyaltyOpen: () => undefined,
      showToast: () => undefined,
      placeOrder: vi.fn(),
    };
    await act(async () => root!.render(createElement(CheckoutExperience)));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
    // Optional name and phone stay folded until asked for (ORD2-22): open them first.
    const fold = host.querySelector<HTMLButtonElement>(".checkout-data button[aria-expanded="false"]");
    if (fold) await act(async () => fold.click());
    return host;
  }

  it("shows the line when the store sends receipts by WhatsApp and WhatsApp can send", async () => {
    vi.stubEnv("ORDER_BASE_URL", "https://order.example.com");
    const page = await checkout();
    expect(page.querySelector("#customer-phone")).not.toBeNull();
    expect(page.querySelector("#customer-phone-receipt")?.textContent).toBe(LINE);
  });

  it("leaves it out when WhatsApp cannot send", async () => {
    vi.stubEnv("ORDER_BASE_URL", "https://order.example.com");
    vi.stubEnv("CRM_MESSAGE_SENDER", "off");
    const page = await checkout();
    expect(page.querySelector("#customer-phone")).not.toBeNull();
    expect(page.querySelector("#customer-phone-receipt")).toBeNull();
  });
});
