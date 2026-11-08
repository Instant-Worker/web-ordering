import { buildBlocksRequest, printThroughShell, type NativePrintOutcome, type ServanaCounterNative } from "./bridge";
import { conformanceBlocks } from "./conformance";
import type { LocalPrinterConfig } from "./local-setup";

/**
 * "Cetak uji": the conformance sheet on one printer, through the same path a ticket takes (status first,
 * then one job). It claims nothing on the server, so it never takes a ticket's place or leaves a job behind.
 */
export async function testPrint(
  bridge: ServanaCounterNative | null,
  printer: LocalPrinterConfig,
  context: { deviceCode: string; stations: string[]; printedAt: string },
): Promise<NativePrintOutcome> {
  if (!bridge) return { outcome: "failed", code: "unsupported", detail: "Tidak berjalan di aplikasi Servana Counter." };
  const target = { driver: printer.driver, connection: printer.connection, address: printer.address, paperWidthMm: printer.paperWidthMm };
  try {
    const status = await bridge.status(target);
    if (!status.ready) {
      return { outcome: "failed", code: status.problems[0] ?? "unknown", detail: typeof status.detail === "string" ? status.detail.slice(0, 300) : "" };
    }
  } catch (error) {
    return { outcome: "failed", code: "unknown", detail: error instanceof Error ? error.message : String(error) };
  }
  const blocks = conformanceBlocks({
    paperWidthMm: printer.paperWidthMm,
    deviceCode: context.deviceCode,
    printerName: printer.name,
    driver: printer.driver,
    connection: printer.connection,
    stations: context.stations,
    printedAt: context.printedAt,
  });
  return printThroughShell(bridge, buildBlocksRequest(blocks, target, { copies: 1, acceptUnconfirmed: printer.acceptUnconfirmed }));
}
