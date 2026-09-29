import { describe, expect, it } from "vitest";
import { PRINTER_ROLES, canPrintJob, isPrinterRole, printsKitchen, printsReceipts } from "@/lib/printing/roles";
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
    expect(field({ role: "receipt_kitchen", opensDrawer: true })).toBeNull();
    expect(field({ onDevice: false })).toBe("deviceId");
    expect(field({ connection: "lan", address: "10.0.0.2", onDevice: false })).toBeNull();
  });

  it("accepts a LAN printer only at a real IPv4 address or host name", () => {
    const lan = (address: string) => field({ connection: "lan", address, onDevice: false });
    for (const ok of ["192.168.1.50:9100", "10.0.0.2", "printer-dapur.local:9100", "EPSON1234"]) expect(lan(ok)).toBeNull();
    for (const bad of ["...", "192.168.1.300", "10.0.0", "-dapur.local", "dapur..local", "10.0.0.2:99999", "10.0.0.2:"]) expect(lan(bad)).toBe("address");
  });

  // LAN addresses the shell accepts: the same lists as `lan addresses follow the rules Studio saves them by`
  // in android/.../escpos/EscPosProtocolTest.kt, so TcpTransport.parse and checkPrinter stay in step.
  it("accepts exactly the LAN addresses the Android shell can parse", () => {
    const lan = (address: string) => field({ connection: "lan", address, onDevice: false });
    const good = ["192.168.1.50:9100", "10.0.0.2", "printer-dapur.local:9100", "EPSON1234", " 192.168.1.50:9101 ", "0.0.0.0", "10.0.0.2:00080", "10.0.0.2:65535"];
    const bad = [
      "", "...", "1234", "192.168.1.300", "256.1.1.1", "1.2.3.4.5", "10.0.0", "-dapur.local", "-bad.local",
      "dapur-.local", "dapur..local", "printer.local.", "printer_local", "10.0.0.2:99999", "10.0.0.2:0",
      "10.0.0.2:", "10.0.0.2:123456", ":9100", "10.0.0.2:abc", "192.168.1.50 :9100", "192.168.1.50:9100/x",
      "fe80::1", "[fe80::1]:9100",
    ];
    for (const address of good) expect(lan(address), address).toBeNull();
    for (const address of bad) expect(lan(address), address).toBe("address");
  });

  it("keeps routes on kitchen printers only and removes duplicates", () => {
    expect(keepsRoutes("kitchen")).toBe(true);
    expect(keepsRoutes("receipt_kitchen")).toBe(true);
    expect(keepsRoutes("label")).toBe(false);
    expect(keepsRoutes("receipt")).toBe(false);
    expect(() => requireRoutable("receipt")).toThrow(/printer dapur/);
    expect(checkRoutes(["a", "a", "b"], ["c", "c"])).toEqual({ categoryIds: ["a", "b"], dishIds: ["c"] });
    expect(() => checkRoutes(Array.from({ length: 201 }, (_, i) => String(i)), [])).toThrow(/Terlalu banyak/);
  });
});

describe("printer roles", () => {
  it("lets a receipt + kitchen printer take both kinds of job", () => {
    expect(PRINTER_ROLES).toContain("receipt_kitchen");
    expect(isPrinterRole("receipt_kitchen")).toBe(true);
    expect(isPrinterRole("bar")).toBe(false);
    expect([printsReceipts("receipt_kitchen"), printsKitchen("receipt_kitchen")]).toEqual([true, true]);
    expect([printsReceipts("kitchen"), printsKitchen("receipt")]).toEqual([false, false]);
    expect(canPrintJob("receipt_kitchen", "kitchen_ticket")).toBe(true);
    expect(canPrintJob("receipt_kitchen", "bill")).toBe(true);
    expect(canPrintJob("kitchen", "receipt")).toBe(false);
    expect(canPrintJob("receipt", "void_ticket")).toBe(false);
    expect(canPrintJob("label", "receipt")).toBe(false);
  });
});
