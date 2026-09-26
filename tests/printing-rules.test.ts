import { describe, expect, it } from "vitest";
import { PrinterRuleError, checkPrinter, checkRoutes, keepsRoutes, requireRoutable, type PrinterRuleInput } from "@/server/printing/rules";

const base: PrinterRuleInput = {
  role: "receipt",
  driver: "escpos",
  connection: "bluetooth",
  address: "00-11-22-aa-bb-cc",
  paperWidthMm: 58,
  copies: 1,
  opensDrawer: false,
  onDevice: true,
};

const field = (input: Partial<PrinterRuleInput>) => {
  try {
    checkPrinter({ ...base, ...input });
  } catch (error) {
    if (error instanceof PrinterRuleError) return error.field;
    throw error;
  }
  return null;
};

describe("shared printer rules", () => {
  it("stores one address shape for Bluetooth, LAN, USB and built-in printers", () => {
    expect(checkPrinter(base)).toEqual({ connection: "bluetooth", address: "00:11:22:AA:BB:CC" });
    expect(checkPrinter({ ...base, connection: "lan", address: " 192.168.1.50:9100 ", onDevice: false }).address).toBe("192.168.1.50:9100");
    expect(checkPrinter({ ...base, connection: "usb", address: "" }).address).toBeNull();
    expect(checkPrinter({ ...base, driver: "sunmi", connection: "sunmi_builtin", address: "ignored" }).address).toBeNull();
  });

  it("names the field it refuses", () => {
    expect(field({ driver: "sunmi", connection: "lan" })).toBe("connection");
    expect(field({ address: "00:11" })).toBe("address");
    expect(field({ connection: "lan", address: "10.0.0.2:0" })).toBe("address");
    expect(field({ paperWidthMm: 76 })).toBe("paperWidthMm");
    expect(field({ copies: 6 })).toBe("copies");
    expect(field({ role: "kitchen", opensDrawer: true })).toBe("opensDrawer");
    expect(field({ onDevice: false })).toBe("deviceId");
    expect(field({ connection: "lan", address: "10.0.0.2", onDevice: false })).toBeNull();
  });

  it("keeps routes on kitchen printers only and removes duplicates", () => {
    expect(keepsRoutes("kitchen")).toBe(true);
    expect(keepsRoutes("label")).toBe(false);
    expect(() => requireRoutable("receipt")).toThrow(/printer dapur/);
    expect(checkRoutes(["a", "a", "b"], ["c", "c"])).toEqual({ categoryIds: ["a", "b"], dishIds: ["c"] });
    expect(() => checkRoutes(Array.from({ length: 201 }, (_, i) => String(i)), [])).toThrow(/Terlalu banyak/);
  });
});
