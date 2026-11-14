import { describe, expect, it } from "vitest";
import { channelComboProblem, dineInModeOf } from "@/lib/stores/channel-rules";
import {
  applyFormToDraft,
  guestPreview,
  initialStatus,
  sameDraft,
  savedDraft,
  type PreviewView,
  type StoreDraft,
} from "@/lib/stores/guest-preview";

/** Nostro Kemang as seeded: both channels on, dine in from table QR, pay first online. */
function nostroKemang(): StoreDraft {
  return {
    storeName: "Nostro Kemang",
    storeActive: true,
    webOrderingMode: "order",
    channels: {
      dine_in: { isEnabled: true, paymentTiming: "pay_per_order", dineInMode: "table_qr", minOrderAmount: 0 },
      takeaway: { isEnabled: true, paymentTiming: "pay_per_order", dineInMode: null, minOrderAmount: 0 },
    },
  };
}

const MERCHANT = { web_ordering_mode: "order" as const };
const atTable: PreviewView = { entry: "table", status: "open" };
const onLink: PreviewView = { entry: "link", status: "open" };

const form = (entries: Record<string, string>) => new Map(Object.entries(entries));
const channelForm = (channel: string, fields: Record<string, string>) =>
  form({ storeId: "s1", channel, paymentTiming: "pay_per_order", minOrderAmount: "", ...fields });

describe("applyFormToDraft", () => {
  it("reads the store name and the active switch from the details form", () => {
    const draft = applyFormToDraft(nostroKemang(), form({ storeId: "s1", name: "  Nostro Senopati ", code: "SNP" }), MERCHANT);
    expect(draft.storeName).toBe("Nostro Senopati");
    expect(draft.storeActive).toBe(false);
    expect(applyFormToDraft(draft, form({ storeId: "s1", name: "Nostro Senopati", code: "SNP", isActive: "on" }), MERCHANT).storeActive).toBe(true);
  });

  it("keeps the saved name while the name field is empty", () => {
    expect(applyFormToDraft(nostroKemang(), form({ storeId: "s1", name: " ", code: "KMG" }), MERCHANT).storeName).toBe("Nostro Kemang");
  });

  it("reads a channel's switch, dine-in mode, pay mode and minimum order", () => {
    const draft = applyFormToDraft(
      nostroKemang(),
      channelForm("dine_in", { isEnabled: "on", dineInMode: "counter", paymentTiming: "pay_at_counter", minOrderAmount: "50.000" }),
      MERCHANT,
    );
    expect(draft.channels.dine_in).toEqual({ isEnabled: true, guestOrdering: true, paymentTiming: "pay_at_counter", dineInMode: "counter", minOrderAmount: 50_000 });
    expect(draft.channels.takeaway).toEqual(nostroKemang().channels.takeaway);
  });

  it("turns a channel off when its switch is unchecked", () => {
    const draft = applyFormToDraft(nostroKemang(), channelForm("takeaway", {}), MERCHANT);
    expect(draft.channels.takeaway.isEnabled).toBe(false);
  });

  it("marks a minimum order the server would refuse as unreadable", () => {
    const draft = applyFormToDraft(nostroKemang(), channelForm("takeaway", { isEnabled: "on", minOrderAmount: "50,5" }), MERCHANT);
    expect(draft.channels.takeaway.minOrderAmount).toBeNull();
  });

  it("refuses a decimal minimum order like the save path, and reads Rp and thousands dots", () => {
    const read = (value: string) =>
      applyFormToDraft(nostroKemang(), channelForm("takeaway", { isEnabled: "on", minOrderAmount: value }), MERCHANT).channels.takeaway.minOrderAmount;
    expect(read("2.5")).toBeNull();
    expect(read("Rp 50.000")).toBe(50_000);
  });

  it("ignores a channel or pay mode it does not know", () => {
    const before = nostroKemang();
    expect(applyFormToDraft(before, channelForm("delivery", { isEnabled: "on" }), MERCHANT)).toEqual(before);
    const odd = applyFormToDraft(before, channelForm("takeaway", { isEnabled: "on", paymentTiming: "later" }), MERCHANT);
    expect(odd.channels.takeaway.paymentTiming).toBe("pay_per_order");
  });

  it("reads the e-menu setting the store sets for itself", () => {
    const draft = applyFormToDraft(
      nostroKemang(),
      form({ storeId: "s1", version: "3", "mode:web_ordering_mode": "own", web_ordering_mode: "view_only" }),
      MERCHANT,
    );
    expect(draft.webOrderingMode).toBe("view_only");
  });

  it("follows the merchant's e-menu setting when the store inherits it", () => {
    const viewOnly = { ...nostroKemang(), webOrderingMode: "view_only" as const };
    const draft = applyFormToDraft(viewOnly, form({ storeId: "s1", version: "3", "mode:web_ordering_mode": "inherit" }), MERCHANT);
    expect(draft.webOrderingMode).toBe("order");
  });

  it("leaves the draft alone for forms that do not change what guests see", () => {
    const before = nostroKemang();
    expect(applyFormToDraft(before, form({ storeId: "s1", date: "2026-12-25", reason: "Natal" }), MERCHANT)).toBe(before);
  });
});

describe("guestPreview", () => {
  it("shows dine in at a table QR, paid online first", () => {
    const model = guestPreview(nostroKemang(), atTable);
    expect(model.resolvedEntry).toBe("table");
    expect(model.serviceModes).toEqual(["DINE_IN"]);
    expect(model.block).toBeNull();
    expect(model.payment).toBe("online");
  });

  it("offers only takeaway on the store link while dine in needs a table QR", () => {
    const model = guestPreview(nostroKemang(), onLink);
    expect(model.serviceModes).toEqual(["TAKEAWAY"]);
    expect(model.serviceMode).toBe("TAKEAWAY");
  });

  it("adds dine in to the store link once guests order dine in at the counter, dine in first", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.dineInMode = "counter";
    expect(guestPreview(draft, onLink).serviceModes).toEqual(["DINE_IN", "TAKEAWAY"]);
  });

  it("follows the chosen service mode, and falls back to the first one the link offers", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.dineInMode = "counter";
    draft.channels.takeaway.paymentTiming = "pay_at_counter";
    expect(guestPreview(draft, { ...onLink, serviceMode: "TAKEAWAY" })).toMatchObject({ serviceMode: "TAKEAWAY", payment: "counter" });
    expect(guestPreview(nostroKemang(), { ...atTable, serviceMode: "TAKEAWAY" })).toMatchObject({ serviceMode: "DINE_IN", payment: "online" });
  });

  it("offers no table QR when dine in runs on the counter QR", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.dineInMode = "counter";
    const model = guestPreview(draft, atTable);
    expect(model.tableQrOffered).toBe(false);
    expect(model.resolvedEntry).toBe("link");
    expect(model.fallback).toBe("no_table_qr");
    // The store link's own offer, never a table's bill.
    expect(model.serviceModes).toEqual(["DINE_IN", "TAKEAWAY"]);
    expect(model.payment).toBe("online");
    expect(guestPreview(nostroKemang(), atTable)).toMatchObject({ tableQrOffered: true, fallback: null });
  });

  it("names a channel that is off as the reason a link falls back", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.isEnabled = false;
    expect(guestPreview(draft, atTable).fallback).toBe("channel_off");
  });

  it("sends a table QR to the store link when dine in is off", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.isEnabled = false;
    const model = guestPreview(draft, atTable);
    expect(model.resolvedEntry).toBe("link");
    expect(model.serviceModes).toEqual(["TAKEAWAY"]);
  });

  it("sends the takeaway link to the store link when takeaway is off", () => {
    const draft = nostroKemang();
    draft.channels.takeaway.isEnabled = false;
    expect(guestPreview(draft, { entry: "takeaway", status: "open" }).resolvedEntry).toBe("link");
  });

  // "Hanya di kasir" (store_channels.guest_ordering, PM decision on #355): on for Counter, not for guests.
  it("reads 'Hanya di kasir' from a channel card; without it guests may order", () => {
    const off = applyFormToDraft(nostroKemang(), channelForm("takeaway", { isEnabled: "on", guestOff: "on" }), MERCHANT);
    expect(off.channels.takeaway).toMatchObject({ isEnabled: true, guestOrdering: false });
    const back = applyFormToDraft(off, channelForm("takeaway", { isEnabled: "on" }), MERCHANT);
    expect(back.channels.takeaway.guestOrdering).toBe(true);
    expect(sameDraft(off, back)).toBe(false);
  });

  it("keeps a counter-only channel off every guest link", () => {
    const draft = nostroKemang();
    draft.channels.takeaway.guestOrdering = false;
    expect(guestPreview(draft, onLink).serviceModes).toEqual([]);
    expect(guestPreview(draft, { entry: "takeaway", status: "open" })).toMatchObject({ resolvedEntry: "link", fallback: "channel_off" });
    draft.channels.dine_in.guestOrdering = false;
    expect(guestPreview(draft, atTable)).toMatchObject({ tableQrOffered: false, resolvedEntry: "link", fallback: "channel_off" });
  });

  it("reads 'Hanya di kasir' from the saved rows, guests ordering when the row does not say", () => {
    const rows = [
      { channel: "dine_in", isEnabled: true, guestOrdering: false, paymentTiming: "pay_at_counter", dineInMode: "counter", minOrderAmount: 0 },
      { channel: "takeaway", isEnabled: true, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 0 },
    ];
    const draft = savedDraft({ name: "Kemang", is_active: true }, rows, "order");
    expect(draft.channels.dine_in.guestOrdering).toBe(false);
    expect(draft.channels.takeaway.guestOrdering).toBe(true);
    expect(guestPreview(draft, onLink).serviceModes).toEqual(["TAKEAWAY"]);
  });

  it("shows the e-menu when no channel is open on the link", () => {
    const draft = nostroKemang();
    draft.channels.takeaway.isEnabled = false;
    const model = guestPreview(draft, onLink);
    expect(model.serviceModes).toEqual([]);
    expect(model.serviceMode).toBeNull();
    expect(model.block).toBe("view_only");
    expect(model.payment).toBeNull();
  });

  it("shows the e-menu when the store is set to view only, over a pause", () => {
    const draft = { ...nostroKemang(), webOrderingMode: "view_only" as const };
    expect(guestPreview(draft, atTable).block).toBe("view_only");
    expect(guestPreview(draft, { ...atTable, status: "paused" }).block).toBe("view_only");
  });

  it("shows the paused and closed notices", () => {
    expect(guestPreview(nostroKemang(), { ...atTable, status: "paused" }).block).toBe("paused");
    expect(guestPreview(nostroKemang(), { ...atTable, status: "closed_day" }).block).toBe("closed_day");
    expect(guestPreview(nostroKemang(), { ...atTable, status: "outside_hours" }).block).toBe("outside_hours");
  });

  it("draws 'bayar tiap pesan' as paid at the counter while no gateway is on, as the guest page does (review 5566073407 of #201)", () => {
    expect(guestPreview(nostroKemang(), { ...atTable, gatewayOn: false, tillOn: true })).toMatchObject({ payment: "counter", block: null });
    expect(guestPreview(nostroKemang(), { ...atTable, gatewayOn: true, tillOn: false })).toMatchObject({ payment: "online", block: null });
  });

  it("shows no way to order while neither the gateway nor the till can take money (#201)", () => {
    const model = guestPreview(nostroKemang(), { ...onLink, gatewayOn: false, tillOn: false });
    expect(model).toMatchObject({ block: "no_payment", payment: null, serviceModes: ["TAKEAWAY"] });
    // A channel set to "bayar di kasir" needs the till too (review 5566249844 of #201); a gateway does not open it.
    const draft = nostroKemang();
    draft.channels.dine_in.dineInMode = "counter";
    draft.channels.dine_in.paymentTiming = "pay_at_counter";
    expect(guestPreview(draft, { ...onLink, gatewayOn: true, tillOn: false })).toMatchObject({ block: null, serviceModes: ["TAKEAWAY"], payment: "online" });
    expect(guestPreview(draft, { ...onLink, gatewayOn: false, tillOn: false })).toMatchObject({ block: "no_payment", payment: null });
    expect(guestPreview(draft, { ...onLink, gatewayOn: false, tillOn: true })).toMatchObject({ block: null, serviceModes: ["DINE_IN", "TAKEAWAY"], payment: "counter" });
  });

  it("puts open bill orders on the table's bill at a table QR only", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.paymentTiming = "open_bill";
    expect(guestPreview(draft, atTable)).toMatchObject({ payment: "bill", problems: [] });
  });

  it("does not draw open bill with counter dine in, which the save path refuses, and says why", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.paymentTiming = "open_bill";
    draft.channels.dine_in.dineInMode = "counter";
    const model = guestPreview(draft, onLink);
    expect(model.serviceMode).toBe("DINE_IN");
    expect(model.payment).toBeNull();
    expect(model.problems).toEqual([{ channel: "dine_in", message: "Open bill butuh QR meja, supaya pesanan tercatat per meja." }]);
    // The other channel still previews.
    expect(guestPreview(draft, { ...onLink, serviceMode: "TAKEAWAY" }).payment).toBe("online");
  });

  it("does not draw open bill on takeaway", () => {
    const draft = nostroKemang();
    draft.channels.takeaway.paymentTiming = "open_bill";
    const model = guestPreview(draft, onLink);
    expect(model.payment).toBeNull();
    expect(model.problems).toEqual([{ channel: "takeaway", message: "Open bill hanya untuk makan di tempat." }]);
  });

  it("ignores the settings of a channel that is off", () => {
    const draft = nostroKemang();
    draft.channels.takeaway = { ...draft.channels.takeaway, isEnabled: false, paymentTiming: "open_bill" };
    expect(guestPreview(draft, atTable).problems).toEqual([]);
  });

  it("keeps the pay mode while ordering is paused or the menu is view only, as the guest page does", () => {
    expect(guestPreview(nostroKemang(), { ...atTable, status: "paused" })).toMatchObject({ block: "paused", payment: "online" });
    const viewOnly = { ...nostroKemang(), webOrderingMode: "view_only" as const };
    expect(guestPreview(viewOnly, atTable)).toMatchObject({ block: "view_only", payment: "online" });
  });

  it("carries the chosen channel's minimum order", () => {
    const draft = nostroKemang();
    draft.channels.dine_in.minOrderAmount = 75_000;
    draft.channels.takeaway.minOrderAmount = 30_000;
    expect(guestPreview(draft, atTable).minOrderAmount).toBe(75_000);
    expect(guestPreview(draft, onLink).minOrderAmount).toBe(30_000);
  });

  it("carries the store name and whether guests can open the store at all", () => {
    const draft = { ...nostroKemang(), storeName: "Nostro Senopati", storeActive: false };
    expect(guestPreview(draft, atTable)).toMatchObject({ storeName: "Nostro Senopati", storeActive: false });
  });
});

describe("savedDraft", () => {
  it("starts from the saved store, its channel rows and its e-menu setting", () => {
    const draft = savedDraft(
      { name: "Nostro Kemang", is_active: true },
      [
        { channel: "dine_in", isEnabled: true, paymentTiming: "open_bill", dineInMode: "table_qr", minOrderAmount: 0 },
        { channel: "takeaway", isEnabled: false, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 25_000 },
      ],
      "view_only",
    );
    expect(draft).toEqual({
      storeName: "Nostro Kemang",
      storeActive: true,
      webOrderingMode: "view_only",
      channels: {
        dine_in: { isEnabled: true, guestOrdering: true, paymentTiming: "open_bill", dineInMode: "table_qr", minOrderAmount: 0 },
        takeaway: { isEnabled: false, guestOrdering: true, paymentTiming: "pay_at_counter", dineInMode: null, minOrderAmount: 25_000 },
      },
    });
  });

  it("treats a channel without a row as off", () => {
    const draft = savedDraft({ name: "Nostro Kemang", is_active: true }, [], "order");
    expect(draft.channels.takeaway).toEqual({ isEnabled: false, guestOrdering: true, paymentTiming: "pay_per_order", dineInMode: null, minOrderAmount: 0 });
    expect(draft.channels.dine_in.dineInMode).toBe("table_qr");
  });
});

// One reading of a stored dine-in mode for every reader: NULL (and anything unknown) is table QR, only
// "counter" is the counter QR (review of #392).
describe("dineInModeOf", () => {
  it("reads NULL, a missing row's value and table_qr as table QR, and only counter as counter", () => {
    expect([null, undefined, "table_qr", "x"].map(dineInModeOf)).toEqual(["table_qr", "table_qr", "table_qr", "table_qr"]);
    expect(dineInModeOf("counter")).toBe("counter");
  });

  it("is what the preview reads from a saved row with no mode", () => {
    const draft = savedDraft({ name: "Kemang", is_active: true }, [{ channel: "dine_in", isEnabled: true, paymentTiming: "pay_per_order", dineInMode: null, minOrderAmount: 0 }], "order");
    expect(draft.channels.dine_in.dineInMode).toBe("table_qr");
  });
});

describe("channelComboProblem", () => {
  const ok = { channel: "dine_in", paymentTiming: "open_bill", dineInMode: "table_qr" };

  it("accepts the combinations the store page can save", () => {
    expect(channelComboProblem(ok)).toBeNull();
    expect(channelComboProblem({ ...ok, paymentTiming: "pay_at_counter", dineInMode: "counter" })).toBeNull();
    expect(channelComboProblem({ channel: "takeaway", paymentTiming: "pay_per_order", dineInMode: null })).toBeNull();
  });

  it("refuses open bill without table QRs or off dine in, and unknown values", () => {
    expect(channelComboProblem({ ...ok, dineInMode: "counter" })).toMatch(/QR meja/);
    expect(channelComboProblem({ channel: "takeaway", paymentTiming: "open_bill", dineInMode: null })).toMatch(/Open bill hanya/);
    expect(channelComboProblem({ ...ok, paymentTiming: "later" })).toMatch(/Cara bayar/);
    expect(channelComboProblem({ ...ok, dineInMode: null })).toMatch(/makan di tempat memesan/);
    expect(channelComboProblem({ channel: "takeaway", paymentTiming: "pay_per_order", dineInMode: "counter" })).toMatch(/Mode meja/);
  });
});

describe("sameDraft", () => {
  it("sees a change in any field the preview shows", () => {
    const base = nostroKemang();
    expect(sameDraft(base, nostroKemang())).toBe(true);
    expect(sameDraft(base, { ...base, storeName: "Nostro Senopati" })).toBe(false);
    expect(sameDraft(base, { ...base, webOrderingMode: "view_only" })).toBe(false);
    const changed = nostroKemang();
    changed.channels.takeaway.minOrderAmount = null;
    expect(sameDraft(base, changed)).toBe(false);
  });
});

describe("initialStatus", () => {
  it("starts from the store's state now", () => {
    expect(initialStatus({ open: true })).toBe("open");
    expect(initialStatus({ open: false, reason: "paused" })).toBe("paused");
    expect(initialStatus({ open: false, reason: "closed_day" })).toBe("closed_day");
    expect(initialStatus({ open: false })).toBe("outside_hours");
  });
});
