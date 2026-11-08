import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SETUP_KEY,
  builtinPrinter,
  checkPrinter,
  clearSetup,
  defaultSetup,
  normalizePrinter,
  parseLanAddress,
  printKindOf,
  readSetup,
  routePrinter,
  suggestPaperWidth,
  uncoveredStations,
  writeSetup,
  type LocalPrinterConfig,
  type LocalPrintSetup,
} from "@/lib/printing/local-setup";

const fixture = JSON.parse(readFileSync("tests/fixtures/lan-printer-addresses.json", "utf8")) as { good: string[]; bad: string[] };

const lan = (over: Partial<LocalPrinterConfig> = {}): LocalPrinterConfig => ({
  ...builtinPrinter(),
  id: "dapur",
  name: "Printer dapur",
  driver: "escpos",
  connection: "lan",
  address: "192.168.1.50:9100",
  acceptUnconfirmed: true,
  stationIds: ["kitchen"],
  kinds: ["kitchen"],
  ...over,
});

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

describe("LAN printer address", () => {
  it.each(fixture.good)("accepts %j", (address) => {
    expect(parseLanAddress(address)).not.toBeNull();
  });
  it.each(fixture.bad)("refuses %j", (address) => {
    expect(parseLanAddress(address)).toBeNull();
  });
  it("defaults the port to 9100", () => {
    expect(parseLanAddress("10.0.0.2")).toEqual({ host: "10.0.0.2", port: 9100 });
  });
});

describe("routing a job to a printer", () => {
  const setup: LocalPrintSetup = { version: 1, printers: [lan(), builtinPrinter(80)] };

  it("tells customer paper from kitchen paper", () => {
    expect(["receipt", "bill", "table_qr", "shift_report"].map(printKindOf)).toEqual(["customer", "customer", "customer", "customer"]);
    expect(["kitchen_ticket", "void_ticket", "checker"].map(printKindOf)).toEqual(["kitchen", "kitchen", "kitchen"]);
  });
  it("takes the first printer that serves the station and the kind", () => {
    expect(routePrinter(setup, { type: "kitchen_ticket", station: { id: "kitchen" } })?.id).toBe("dapur");
    expect(routePrinter(setup, { type: "kitchen_ticket", station: { id: "bar" } })?.id).toBe("bawaan");
    expect(routePrinter(setup, { type: "receipt", station: { id: "kitchen" } })?.id).toBe("bawaan");
  });
  it("sends a job without a station only to a printer that serves every station", () => {
    expect(routePrinter(setup, { type: "kitchen_ticket", station: null })?.id).toBe("bawaan");
    expect(routePrinter({ version: 1, printers: [lan()] }, { type: "kitchen_ticket", station: null })).toBeNull();
  });
  it("returns null instead of guessing when nothing serves the job", () => {
    expect(routePrinter({ version: 1, printers: [lan()] }, { type: "receipt", station: { id: "kitchen" } })).toBeNull();
    expect(routePrinter({ version: 1, printers: [] }, { type: "receipt", station: null })).toBeNull();
  });
  it("lists the station jobs left without a printer", () => {
    expect(uncoveredStations(defaultSetup(), ["kitchen", "bar"])).toEqual([]);
    expect(uncoveredStations({ version: 1, printers: [lan()] }, ["kitchen", "bar"])).toEqual([
      { stationId: "kitchen", kind: "customer" },
      { stationId: "bar", kind: "customer" },
      { stationId: "bar", kind: "kitchen" },
    ]);
    expect(uncoveredStations({ version: 1, printers: [] }, ["bar"], ["kitchen"])).toEqual([{ stationId: "bar", kind: "kitchen" }]);
  });
});

describe("checking a printer", () => {
  const fields = (printer: LocalPrinterConfig) => checkPrinter(printer).map((p) => p.field);

  it("accepts the built-in printer and a LAN printer", () => {
    expect(checkPrinter(builtinPrinter())).toEqual([]);
    expect(checkPrinter(lan())).toEqual([]);
  });
  it("needs a name of at most 40 letters", () => {
    expect(fields(lan({ name: "  " }))).toEqual(["name"]);
    expect(fields(lan({ name: "x".repeat(41) }))).toEqual(["name"]);
  });
  it("refuses a connection the driver does not have", () => {
    expect(fields(lan({ driver: "sunmi", connection: "lan" }))).toEqual(["connection"]);
  });
  it("needs an address that fits the connection", () => {
    expect(fields(lan({ address: "300.1.1.1" }))).toEqual(["address"]);
    expect(fields(lan({ connection: "bluetooth", address: "nope" }))).toEqual(["address"]);
    expect(checkPrinter(lan({ connection: "bluetooth", address: "00-11-22-aa-bb-cc" }))).toEqual([]);
    expect(fields(lan({ connection: "usb", address: " " }))).toEqual(["address"]);
  });
  it("keeps copies between 1 and 5 and needs a kind", () => {
    expect(fields(lan({ copies: 0 }))).toEqual(["copies"]);
    expect(fields(lan({ copies: 6 }))).toEqual(["copies"]);
    expect(fields(lan({ copies: 1.5 }))).toEqual(["copies"]);
    expect(fields(lan({ kinds: [] }))).toEqual(["kinds"]);
  });
  it("tidies a printer the way the shell reads it", () => {
    const tidy = normalizePrinter(lan({ connection: "bluetooth", address: " 00-11-22-aa-bb-cc ", name: " Bar ", kinds: ["kitchen", "customer", "kitchen"], stationIds: ["a", "a"] }));
    expect(tidy).toMatchObject({ address: "00:11:22:AA:BB:CC", name: "Bar", kinds: ["customer", "kitchen"], stationIds: ["a"] });
    expect(normalizePrinter(builtinPrinter()).address).toBeNull();
  });
});

describe("the saved setup", () => {
  it("round-trips", () => {
    const storage = new MemoryStorage();
    const setup: LocalPrintSetup = { version: 1, printers: [builtinPrinter(80), lan()] };
    expect(writeSetup(storage, setup)).toBe(true);
    expect(readSetup(storage)).toEqual(setup);
    clearSetup(storage);
    expect(readSetup(storage)).toBeNull();
  });
  it("reads nothing from rubbish, a wrong version or missing storage, and never throws", () => {
    const storage = new MemoryStorage();
    for (const raw of ["{", "null", '{"version":2,"printers":[]}', '{"version":1}']) {
      storage.setItem(SETUP_KEY, raw);
      expect(readSetup(storage)).toBeNull();
    }
    expect(readSetup(null)).toBeNull();
  });
  it("drops a printer that is malformed and keeps at most six", () => {
    const storage = new MemoryStorage();
    const many = Array.from({ length: 8 }, (_, i) => lan({ id: `p${i}` }));
    storage.setItem(SETUP_KEY, JSON.stringify({ version: 1, printers: [{ id: "x" }, ...many] }));
    expect(readSetup(storage)?.printers).toHaveLength(6);
  });
  it("says so when the device cannot keep the setup", () => {
    expect(writeSetup(null, defaultSetup())).toBe(false);
    const full = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(writeSetup(full, defaultSetup())).toBe(false);
  });
});

describe("paper width suggestion", () => {
  it("guesses 80 mm for a terminal-sized screen and 58 mm for a handheld", () => {
    expect(suggestPaperWidth({ width: 1280, height: 800 })).toBe(80);
    expect(suggestPaperWidth({ width: 360, height: 720 })).toBe(58);
  });
});
