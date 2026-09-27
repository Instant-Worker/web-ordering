import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const devices = await import("@/server/stores/devices");
const config = await import("@/server/stores/config");
const service = await import("@/server/menu/service");
const counterAuth = await import("@/server/counter/auth");

const { DeviceConfigError, parseNewDevice, parsePrinterInput } = devices;

const printer = (over: Record<string, string | undefined> = {}) => ({
  storeId: "00000000-0000-4000-8000-000000000000",
  name: "Printer kasir",
  role: "receipt",
  driver: "escpos",
  connection: "bluetooth",
  address: "00-11-22-aa-bb-cc",
  paperWidthMm: "58",
  copies: "1",
  deviceId: "11111111-1111-4111-8111-111111111111",
  ...over,
});

describe("device and printer input", () => {
  it("cleans a new device's name and code", () => {
    expect(parseNewDevice({ storeId: "s", name: "  Kasir   depan ", code: " kasir 1 " })).toEqual({ storeId: "s", name: "Kasir depan", code: "KASIR-1" });
    expect(() => parseNewDevice({ name: "", code: "K1" })).toThrow(DeviceConfigError);
    expect(() => parseNewDevice({ name: "Kasir", code: "K" })).toThrow(/2–20/);
    expect(() => parseNewDevice({ name: "Kasir", code: "KASIR_1" })).toThrow(DeviceConfigError);
  });

  it("normalises a Bluetooth address and refuses a malformed one", () => {
    expect(parsePrinterInput(printer()).address).toBe("00:11:22:AA:BB:CC");
    expect(() => parsePrinterInput(printer({ address: "00:11:22" }))).toThrow(/Bluetooth/);
    expect(() => parsePrinterInput(printer({ address: "" }))).toThrow(/Bluetooth/);
  });

  it("checks LAN host and port, and lets a LAN printer work without a device", () => {
    const lan = parsePrinterInput(printer({ connection: "lan", address: "192.168.1.50:9100", deviceId: "" }));
    expect(lan).toMatchObject({ connection: "lan", address: "192.168.1.50:9100", deviceId: null });
    expect(parsePrinterInput(printer({ connection: "lan", address: "printer-dapur.local", deviceId: "" })).address).toBe("printer-dapur.local");
    expect(() => parsePrinterInput(printer({ connection: "lan", address: "192.168.1.50:70000" }))).toThrow(/Port/);
    expect(() => parsePrinterInput(printer({ connection: "lan", address: "http://192.168.1.50" }))).toThrow(/LAN/);
  });

  it("follows Counter's driver to connection table", () => {
    expect(parsePrinterInput(printer({ driver: "sunmi", connection: "sunmi_builtin", address: "x" }))).toMatchObject({ address: null });
    expect(parsePrinterInput(printer({ driver: "imin", connection: "imin_builtin" })).connection).toBe("imin_builtin");
    expect(() => parsePrinterInput(printer({ driver: "sunmi", connection: "bluetooth" }))).toThrow(/printer bawaan Sunmi/);
    expect(() => parsePrinterInput(printer({ driver: "escpos", connection: "imin_builtin" }))).toThrow(/Bluetooth atau LAN\/Wi-Fi atau USB/);
    expect(() => parsePrinterInput(printer({ driver: "brother" }))).toThrow(/merek/);
  });

  it("needs a device for a printer attached to one, and keeps the drawer on receipt printers", () => {
    expect(() => parsePrinterInput(printer({ deviceId: "" }))).toThrow(/perangkat kasir/);
    expect(() => parsePrinterInput(printer({ driver: "sunmi", connection: "sunmi_builtin", deviceId: "" }))).toThrow(/perangkat kasir/);
    expect(parsePrinterInput(printer({ opensDrawer: "true" })).opensDrawer).toBe(true);
    expect(() => parsePrinterInput(printer({ role: "kitchen", opensDrawer: "true" }))).toThrow(/Laci kas/);
    expect(parsePrinterInput(printer({ role: "receipt_kitchen", opensDrawer: "true" })).opensDrawer).toBe(true);
  });

  it("limits paper, copies and names", () => {
    expect(() => parsePrinterInput(printer({ paperWidthMm: "76" }))).toThrow(/58 atau 80/);
    expect(() => parsePrinterInput(printer({ copies: "0" }))).toThrow(/salinan/);
    expect(() => parsePrinterInput(printer({ copies: "6" }))).toThrow(/salinan/);
    expect(() => parsePrinterInput(printer({ copies: "1.5" }))).toThrow(/salinan/);
    expect(() => parsePrinterInput(printer({ name: "x".repeat(61) }))).toThrow(/nama printer/);
    expect(() => parsePrinterInput(printer({ role: "bar" }))).toThrow(/fungsi/);
    expect(parsePrinterInput(printer({ isActive: "false" })).isActive).toBe(false);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("Counter devices and printers from Studio against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let limited: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let tebet: string;
  let kemang: string;
  let otherStore: string;
  const cat: Record<string, string> = {};
  const dish: Record<string, string> = {};

  const version = async (storeId: string) =>
    (await db.selectFrom("store_settings").select("version").where("store_id", "=", storeId).executeTakeFirst())?.version ?? 0;
  const auditCount = async (table: string) =>
    Number((await db.selectFrom("settings_audit_log").select((eb) => eb.fn.countAll<string>().as("n")).where("table_name", "=", table).executeTakeFirstOrThrow()).n);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro Cafe", slug: "nostro-cafe", status: "active" },
        { name: "Kopi Lain", slug: "kopi-lain", status: "active" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const store = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
    tebet = await config.createStore(db, owner, store("TBT", "Nostro Cafe Tebet"));
    kemang = await config.createStore(db, owner, store("KMG", "Nostro Cafe Kemang"));
    otherStore = await config.createStore(db, other, store("LN1", "Kopi Lain Senopati"));

    for (const name of ["Pasta", "Rice", "Cold · Coffee"]) cat[name] = await service.createCategory(db, owner, name);
    const add = async (name: string, price: number, category: string) =>
      (dish[name] = await service.createDish(
        db,
        owner,
        { name, description: null, kind: "item", basePrice: price, sku: null, plu: null, isActive: true },
        [cat[category]],
      ));
    await add("Spaghetti Aglio Olio", 68000, "Pasta");
    await add("Chicken with Balckpaper Sauce", 72000, "Rice");
    await add("Iced Caffe Latte", 38000, "Cold · Coffee");
    cat.Lain = await service.createCategory(db, other, "Lain");

    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer Kemang" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer toko" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: kemang }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  let kasir: string;
  let kasirToken: string;

  it("adds a device with a one-time pairing code shown in Studio until it is used", async () => {
    const before = await auditCount("ordering_devices");
    const result = await devices.addDevice(db, owner, parseNewDevice({ storeId: tebet, name: "Kasir depan", code: "kasir 1" }));
    kasir = result.deviceId;
    expect(result.pairingCode).toMatch(/^[A-Z0-9]{8}$/);
    expect(await auditCount("ordering_devices")).toBe(before + 1);

    const manage = { withPairingCodes: true };
    const [listed] = await devices.listStoreDevices(db, owner.merchantId, null, tebet, new Date(), manage);
    expect(listed).toMatchObject({ id: kasir, code: "KASIR-1", name: "Kasir depan", status: "pending", pairingCode: result.pairingCode, allowedChannels: null });
    // Staff who may only read the store see the device but not its code.
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet))[0]).toMatchObject({ status: "pending", pairingCode: null });

    // An expired code is not shown any more.
    const later = new Date(Date.now() + counterAuth.PAIRING_TTL_MS + 60_000);
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet, later, manage))[0].pairingCode).toBeNull();

    const paired = await counterAuth.pairDevice(db, { pairingCode: result.pairingCode, appVersion: "1.4.0" });
    kasirToken = paired.deviceToken;
    const [active] = await devices.listStoreDevices(db, owner.merchantId, null, tebet);
    expect(active).toMatchObject({ status: "active", pairingCode: null, appVersion: "1.4.0" });
  });

  it("refuses a duplicate code in the same store but allows it in another", async () => {
    await expect(devices.addDevice(db, owner, parseNewDevice({ storeId: tebet, name: "Kasir dua", code: "KASIR-1" }))).rejects.toThrow(/sudah dipakai/);
    const kemangKasir = await devices.addDevice(db, owner, parseNewDevice({ storeId: kemang, name: "Kasir Kemang", code: "KASIR-1" }));
    expect(kemangKasir.deviceId).toBeTruthy();
  });

  it("keeps staff of one store and other merchants out", async () => {
    await expect(devices.addDevice(db, limited, parseNewDevice({ storeId: tebet, name: "Kasir", code: "K2" }))).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(devices.setDeviceEnabled(db, limited, kasir, false)).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(devices.setDeviceEnabled(db, other, kasir, false)).rejects.toThrow(/Perangkat tidak ditemukan/);
    await expect(devices.addDevice(db, other, parseNewDevice({ storeId: tebet, name: "Kasir", code: "K2" }))).rejects.toThrow(/Toko tidak ditemukan/);
    expect(await devices.listStoreDevices(db, limited.merchantId, limited.membershipId, tebet)).toEqual([]);
    expect(await devices.listStoreDevices(db, other.merchantId, null, tebet)).toEqual([]);
    expect(await devices.listStorePrinters(db, other.merchantId, null, tebet)).toEqual([]);
    expect(await devices.listOpenPrintJobs(db, limited.merchantId, limited.membershipId, tebet)).toEqual([]);
    expect(await devices.listStoreDevices(db, limited.merchantId, limited.membershipId, kemang)).toHaveLength(1);
  });

  it("limits a device's channels and stores 'every channel' as null so new channels follow the store", async () => {
    const v = await version(tebet);
    await devices.setDeviceChannels(db, owner, kasir, ["takeaway", "takeaway"]);
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet))[0].allowedChannels).toEqual(["takeaway"]);
    expect(await version(tebet)).toBe(v + 1);
    await devices.setDeviceChannels(db, owner, kasir, ["takeaway", "dine_in"]);
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet))[0].allowedChannels).toBeNull();
    await expect(devices.setDeviceChannels(db, owner, kasir, [])).rejects.toThrow(/minimal satu/);
    await expect(devices.setDeviceChannels(db, owner, kasir, ["delivery"])).rejects.toThrow(/tidak dikenal/);
  });

  it("disabling signs the device out and refuses its token; enabling lets it back in", async () => {
    const device = await counterAuth.authenticateDevice(db, kasirToken);
    expect(device.id).toBe(kasir);
    const session = await db
      .insertInto("counter_sessions")
      .values({ device_id: kasir, membership_id: limited.membershipId!, token_hash: "hash-kasir", expires_at: new Date(Date.now() + 3_600_000) })
      .returning("id")
      .executeTakeFirstOrThrow();

    await devices.setDeviceEnabled(db, owner, kasir, false);
    await expect(counterAuth.authenticateDevice(db, kasirToken)).rejects.toThrow();
    const row = await db.selectFrom("counter_sessions").select("revoked_at").where("id", "=", session.id).executeTakeFirstOrThrow();
    expect(row.revoked_at).not.toBeNull();
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet)).find((d) => d.id === kasir)?.status).toBe("disabled");

    await devices.setDeviceEnabled(db, owner, kasir, true);
    expect((await counterAuth.authenticateDevice(db, kasirToken)).id).toBe(kasir);
  });

  it("re-pairing a replaced tablet signs out the old one and shows a new code", async () => {
    const { pairingCode } = await devices.repairDevice(db, owner, kasir);
    await expect(counterAuth.authenticateDevice(db, kasirToken)).rejects.toThrow();
    const listed = (await devices.listStoreDevices(db, owner.merchantId, null, tebet, new Date(), { withPairingCodes: true })).find((d) => d.id === kasir)!;
    expect(listed).toMatchObject({ status: "pending", pairingCode });
    // A device that never paired comes back as pending, not active.
    await devices.setDeviceEnabled(db, owner, kasir, false);
    await devices.setDeviceEnabled(db, owner, kasir, true);
    expect((await devices.listStoreDevices(db, owner.merchantId, null, tebet)).find((d) => d.id === kasir)?.status).toBe("pending");
    kasirToken = (await counterAuth.pairDevice(db, { pairingCode, appVersion: "1.4.1" })).deviceToken;
  });

  let receipt: string;
  let kitchen: string;

  it("adds a Bluetooth receipt printer on the cashier tablet and bumps the store version", async () => {
    const v = await version(tebet);
    receipt = await devices.savePrinter(
      db,
      owner,
      parsePrinterInput(printer({ storeId: tebet, deviceId: kasir, opensDrawer: "true", paperWidthMm: "80", copies: "2" })),
    );
    expect(await version(tebet)).toBe(v + 1);
    const [p] = await devices.listStorePrinters(db, owner.merchantId, null, tebet);
    expect(p).toMatchObject({
      id: receipt,
      role: "receipt",
      driver: "escpos",
      connection: "bluetooth",
      address: "00:11:22:AA:BB:CC",
      paperWidthMm: 80,
      copies: 2,
      opensDrawer: true,
      deviceId: kasir,
      isActive: true,
      routes: { categoryIds: [], dishIds: [] },
    });
  });

  it("refuses a device from another store or one that is switched off", async () => {
    const kemangDevice = (await devices.listStoreDevices(db, owner.merchantId, null, kemang))[0];
    await expect(devices.savePrinter(db, owner, parsePrinterInput(printer({ storeId: tebet, deviceId: kemangDevice.id })))).rejects.toThrow(
      /tidak ditemukan di toko ini/,
    );
    const spare = await devices.addDevice(db, owner, parseNewDevice({ storeId: tebet, name: "Tablet cadangan", code: "CADANGAN" }));
    await devices.setDeviceEnabled(db, owner, spare.deviceId, false);
    await expect(devices.savePrinter(db, owner, parsePrinterInput(printer({ storeId: tebet, deviceId: spare.deviceId })))).rejects.toThrow(
      /dinonaktifkan/,
    );
    await expect(devices.savePrinter(db, limited, parsePrinterInput(printer({ storeId: tebet, deviceId: kasir })))).rejects.toThrow(
      /Toko tidak ditemukan/,
    );
  });

  it("routes a LAN kitchen printer by category and dish, only within the merchant", async () => {
    kitchen = await devices.savePrinter(
      db,
      owner,
      parsePrinterInput(printer({ storeId: tebet, name: "Dapur panas", role: "kitchen", driver: "epson", connection: "lan", address: "192.168.1.60", deviceId: "" })),
    );
    const v = await version(tebet);
    await devices.setPrinterRoutes(db, owner, tebet, kitchen, [cat.Pasta, cat.Pasta], [dish["Chicken with Balckpaper Sauce"]]);
    expect(await version(tebet)).toBe(v + 1);
    const routed = (await devices.listStorePrinters(db, owner.merchantId, null, tebet)).find((p) => p.id === kitchen)!;
    expect(routed.routes).toEqual({ categoryIds: [cat.Pasta], dishIds: [dish["Chicken with Balckpaper Sauce"]] });
    expect(routed.deviceId).toBeNull();

    await expect(devices.setPrinterRoutes(db, owner, tebet, kitchen, [cat.Lain], [])).rejects.toThrow(/Kategori tidak ditemukan/);
    await expect(devices.setPrinterRoutes(db, owner, tebet, receipt, [cat.Pasta], [])).rejects.toThrow(/printer dapur/);
    await expect(devices.setPrinterRoutes(db, owner, tebet, kitchen, ["bukan-uuid"], [])).rejects.toThrow(DeviceConfigError);
    // The refusals left the routes as they were.
    expect((await devices.listStorePrinters(db, owner.merchantId, null, tebet)).find((p) => p.id === kitchen)!.routes.categoryIds).toEqual([cat.Pasta]);

    // Clearing the routes makes it the default kitchen printer.
    await devices.setPrinterRoutes(db, owner, tebet, kitchen, [], []);
    expect((await devices.listStorePrinters(db, owner.merchantId, null, tebet)).find((p) => p.id === kitchen)!.routes).toEqual({ categoryIds: [], dishIds: [] });
  });

  it("refuses a second active printer with the same name in a store, since tickets name their station by it", async () => {
    const lan = { role: "kitchen", driver: "epson", connection: "lan", address: "192.168.1.61", deviceId: "" };
    await expect(devices.savePrinter(db, owner, parsePrinterInput(printer({ storeId: tebet, name: " dapur PANAS ", ...lan })))).rejects.toThrow(
      /sudah dipakai di toko ini/,
    );
    // Saving the printer itself again under its own name is fine.
    await devices.savePrinter(db, owner, parsePrinterInput(printer({ storeId: tebet, id: kitchen, name: "Dapur panas", ...lan, address: "192.168.1.60" })));
    await expect(
      db.insertInto("printers").values({ store_id: tebet, name: "DAPUR PANAS", role: "kitchen", connection: "lan", address: "192.168.1.62" }).execute(),
    ).rejects.toThrow(/printers_active_name_uq/);
  });

  it("drops a printer's routes when it stops being a kitchen printer", async () => {
    await devices.setPrinterRoutes(db, owner, tebet, kitchen, [cat.Rice], []);
    // Printing the receipt as well keeps its kitchen routes.
    await devices.savePrinter(
      db,
      owner,
      parsePrinterInput(
        printer({ id: kitchen, storeId: tebet, name: "Kasir + dapur", role: "receipt_kitchen", driver: "epson", connection: "lan", address: "192.168.1.60", deviceId: "" }),
      ),
    );
    expect(await db.selectFrom("print_routes").select("printer_id").where("printer_id", "=", kitchen).execute()).toHaveLength(1);
    await devices.savePrinter(
      db,
      owner,
      parsePrinterInput(
        printer({ id: kitchen, storeId: tebet, name: "Label minuman", role: "label", driver: "epson", connection: "lan", address: "192.168.1.60", deviceId: "" }),
      ),
    );
    const routes = await db.selectFrom("print_routes").select("printer_id").where("printer_id", "=", kitchen).execute();
    expect(routes).toEqual([]);
    await expect(
      devices.savePrinter(db, other, parsePrinterInput(printer({ id: kitchen, storeId: tebet, connection: "lan", address: "10.0.0.2", deviceId: "" }))),
    ).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(
      devices.savePrinter(db, owner, parsePrinterInput(printer({ id: kitchen, storeId: kemang, connection: "lan", address: "10.0.0.2", deviceId: "" }))),
    ).rejects.toThrow(/Printer tidak ditemukan/);
  });

  it("lists failed and uncertain print jobs with the Indonesian explanation", async () => {
    await db
      .insertInto("print_jobs")
      .values([
        { store_id: tebet, printer_id: receipt, type: "receipt", status: "failed", error_code: "printer_offline", attempts: 3 },
        { store_id: tebet, printer_id: receipt, type: "kitchen_ticket", status: "uncertain", attempts: 1 },
        { store_id: tebet, printer_id: receipt, type: "bill", status: "printed", attempts: 1 },
      ])
      .execute();
    const jobs = await devices.listOpenPrintJobs(db, owner.merchantId, null, tebet);
    expect(jobs.map((j) => j.status).sort()).toEqual(["failed", "uncertain"]);
    const failed = jobs.find((j) => j.status === "failed")!;
    expect(failed).toMatchObject({ printerName: "Printer kasir", kind: "receipt", attempts: 3 });
    expect(failed.error?.code).toBe("printer_offline");
    expect(failed.error?.title).toBeTruthy();
    expect(jobs.find((j) => j.status === "uncertain")!.error).toBeNull();
  });

  it("deletes a printer that never printed and only switches off one with history", async () => {
    expect(await devices.removePrinter(db, owner, tebet, kitchen)).toBe("deleted");
    expect(await devices.removePrinter(db, owner, tebet, receipt)).toBe("deactivated");
    const left = await devices.listStorePrinters(db, owner.merchantId, null, tebet);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ id: receipt, isActive: false });
    await expect(devices.removePrinter(db, owner, tebet, kitchen)).rejects.toThrow(/Printer tidak ditemukan/);
    await expect(devices.removePrinter(db, other, tebet, receipt)).rejects.toThrow(/Toko tidak ditemukan/);
  });

  it("counts hardware for the store page and offers the merchant's menu for routes", async () => {
    expect(await devices.countStoreHardware(db, tebet)).toEqual({ total: 2, active: 1, printers: 0 });
    expect(await devices.countStoreHardware(db, otherStore)).toEqual({ total: 0, active: 0, printers: 0 });
    const choices = await devices.listRouteChoices(db, owner.merchantId);
    expect(choices.map((c) => c.name)).toEqual(["Pasta", "Rice", "Cold · Coffee"]);
    expect(choices.find((c) => c.name === "Rice")!.dishes.map((d) => d.name)).toEqual(["Chicken with Balckpaper Sauce"]);
    expect((await devices.listRouteChoices(db, other.merchantId)).map((c) => c.name)).toEqual(["Lain"]);
  });
});
