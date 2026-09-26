import type { NativePrintOutcome, NativePrintRequest, ServanaCounterNative } from "./bridge";
import { renderText } from "./layout";

/*
 * A stand-in for the Android shell in a plain browser, for development, demos and training: tickets
 * appear on screen instead of on paper. It is never used on its own; the cashier turns it on in the
 * printer screen, and only when the app is not running inside the shell.
 */

export interface PreviewTicket {
  id: string;
  printerName: string;
  text: string;
  copies: number;
  openedDrawer: boolean;
  at: number;
}

export function createPreviewBridge(onTicket: (ticket: PreviewTicket) => void, printerName: (request: NativePrintRequest) => string): ServanaCounterNative {
  let n = 0;
  const ok = async (): Promise<NativePrintOutcome> => ({ outcome: "printed", warnings: [] });
  return {
    async capabilities() {
      return { shellVersion: "preview", drivers: ["escpos", "sunmi", "epson", "star", "imin"], connections: ["bluetooth", "lan", "usb", "sunmi_builtin", "imin_builtin"], builtin: null };
    },
    async discoverPrinters() {
      return [];
    },
    async print(request) {
      onTicket({
        id: `preview-${++n}`,
        printerName: printerName(request),
        text: renderText(request.blocks, request.paperWidthMm),
        copies: request.copies,
        openedDrawer: request.openDrawer,
        at: Date.now(),
      });
      return ok();
    },
    async status() {
      return { ready: true, problems: [] };
    },
    openDrawer: ok,
    async secureGet(key) {
      return window.localStorage.getItem(key);
    },
    async secureSet(key, value) {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    },
  };
}
