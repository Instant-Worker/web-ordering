import { unformatNumber } from "@/lib/number-input";
import { orderingBlock, type OrderingBlock } from "@/lib/ordering/availability";
import { channelComboProblem, dineInModeOf, guestTiming, isPaymentTiming, type DineInMode, type PaymentTiming } from "@/lib/stores/channel-rules";
import type { GuestPayment, OrderingAvailability, ServiceMode } from "@/types/ordering";

/**
 * What a guest would see in Servana Order for a store, worked out from the Studio store page's forms
 * before they are saved. Pure, so each rule is tested without a browser. The rules follow the server:
 * `resolveEntry` and `loadOrderPage` in `src/server/order/menu.ts` (which channels a link offers and
 * how each is paid) and `orderingBlock` (the e-menu wins over a pause or closing time). Which pay mode
 * and dine-in mode go together comes from `channel-rules`, the module the save path uses.
 */

export type PreviewChannel = "dine_in" | "takeaway";
;

interface ChannelDraft {
  isEnabled: boolean;
  /** False for "Hanya di kasir" (`guest_ordering`): on for Counter, on no guest link. Absent means guests order. */
  guestOrdering?: boolean;
  paymentTiming: PaymentTiming;
  dineInMode: DineInMode | null;
  /** Integer rupiah, 0 for no minimum; null while the field holds something the server would refuse. */
  minOrderAmount: number | null;
}

export interface StoreDraft {
  storeName: string;
  /** An inactive store is not offered to guests at all. */
  storeActive: boolean;
  webOrderingMode: "order" | "view_only";
  channels: Record<PreviewChannel, ChannelDraft>;
}

/** The link a guest came in through: the store's own link, a table QR, or the takeaway link. */
export type PreviewEntry = "link" | "table" | "takeaway";
export type PreviewStatus = "open" | "paused" | "closed_day" | "outside_hours";

export interface PreviewView {
  entry: PreviewEntry;
  status: PreviewStatus;
  /** The service mode picked on the guest's chip; ignored when the link does not offer it. */
  serviceMode?: ServiceMode | null;
  /**
   * Whether the merchant's gateway can take payments, and whether this store's till can take money
   * (Tunai or an EDC card), as the guest page reads them (`loadOrderPage`, `guestTiming`). Both default
   * to true, which draws the channel as stored (review 5566073407 of #201).
   */
  gatewayOn?: boolean;
  tillOn?: boolean;
}

export interface GuestPreviewModel {
  storeName: string;
  storeActive: boolean;
  entry: PreviewEntry;
  /** Where the guest lands: a table QR or takeaway link the store does not offer opens the store link. */
  resolvedEntry: PreviewEntry;
  /** Why the link fell back to the store link, or null when it did not. */
  fallback: "channel_off" | "no_table_qr" | null;
  /** Whether the store takes dine in from table QRs, so a table-QR entry can be previewed at all. */
  tableQrOffered: boolean;
  serviceModes: ServiceMode[];
  serviceMode: ServiceMode | null;
  ordering: OrderingAvailability;
  block: OrderingBlock | null;
  /**
   * Whether connecting the gateway would open a link that has no way to pay (`block` "no_payment"): only
   * when one of its channels is set to "bayar tiap pesan", as `onlinePaymentFallback` decides for the banner.
   */
  gatewayHelps: boolean;
  /**
   * How the shown service mode is paid, as the guest page carries it whether or not ordering is open
   * (`block` says that). Null when the link has no channel, or the channel's settings would be refused.
   */
  payment: GuestPayment | null;
  minOrderAmount: number | null;
  /** Enabled channels whose pay mode and dine-in mode the save path refuses, with its message. */
  problems: { channel: PreviewChannel; message: string }[];
}

/** A form's submitted values by field name; a checkbox appears only when checked. */
export type FormValues = ReadonlyMap<string, string>;

const SERVICE_MODE: Record<PreviewChannel, ServiceMode> = { dine_in: "DINE_IN", takeaway: "TAKEAWAY" };
const CHANNEL_OF: Record<ServiceMode, PreviewChannel> = { DINE_IN: "dine_in", TAKEAWAY: "takeaway" };

const isChannel = (value: string | undefined): value is PreviewChannel => value === "dine_in" || value === "takeaway";

/** The same reading as `saveChannelAction`: `unformatNumber`, then whole rupiah ("2.5" is refused, not read as 25). */
function readMinOrder(raw: string | undefined): number | null {
  const text = unformatNumber(raw ?? "") || "0";
  return /^\d{1,12}$/.test(text) ? Number(text) : null;
}

/**
 * Folds one form of the store page into the draft. Which form it is follows from its fields: a
 * channel card has `channel`, the settings form has `mode:<setting>`, the details form has `name`
 * and `code`. Any other form returns the draft unchanged.
 */
export function applyFormToDraft(draft: StoreDraft, values: FormValues, merchant: { web_ordering_mode: unknown }): StoreDraft {
  const channel = values.get("channel");
  if (channel !== undefined) {
    if (!isChannel(channel)) return draft;
    const before = draft.channels[channel];
    const timing: string | undefined = values.get("paymentTiming");
    const mode = values.get("dineInMode");
    const next: ChannelDraft = {
      isEnabled: values.get("isEnabled") === "on",
      guestOrdering: values.get("guestOff") !== "on",
      paymentTiming: isPaymentTiming(timing) ? timing : before.paymentTiming,
      dineInMode: channel === "dine_in" ? (mode === "table_qr" || mode === "counter" ? mode : before.dineInMode) : null,
      minOrderAmount: readMinOrder(values.get("minOrderAmount")),
    };
    return { ...draft, channels: { ...draft.channels, [channel]: next } };
  }

  if (values.has("mode:web_ordering_mode")) {
    const own = values.get("mode:web_ordering_mode") === "own";
    const value = own ? values.get("web_ordering_mode") : merchant.web_ordering_mode;
    return { ...draft, webOrderingMode: value === "view_only" ? "view_only" : value === "order" ? "order" : draft.webOrderingMode };
  }

  if (values.has("name") && values.has("code")) {
    const name = (values.get("name") ?? "").trim();
    return { ...draft, storeName: name || draft.storeName, storeActive: values.get("isActive") === "on" };
  }
  return draft;
}

/** Whether guests can order the channel at all, as `resolveEntry` reads `is_enabled` and `guest_ordering`. */
const forGuests = (channel: ChannelDraft) => channel.isEnabled && channel.guestOrdering !== false;

/** The channels a link offers, dine in first, as `resolveEntry` does. */
function linkChannels(draft: StoreDraft, entry: PreviewEntry): PreviewChannel[] {
  const { dine_in: dineIn, takeaway } = draft.channels;
  // Only a store that takes dine in from table QRs hands them out; in counter mode Studio offers none.
  if (entry === "table") return forGuests(dineIn) && dineIn.dineInMode === "table_qr" ? ["dine_in"] : [];
  if (entry === "takeaway") return forGuests(takeaway) ? ["takeaway"] : [];
  const channels: PreviewChannel[] = [];
  // Dine in at a table-QR store needs the table's QR, so the store link offers it only for counter dine in.
  if (forGuests(dineIn) && dineIn.dineInMode === "counter") channels.push("dine_in");
  if (forGuests(takeaway)) channels.push("takeaway");
  return channels;
}

export function guestPreview(draft: StoreDraft, view: PreviewView): GuestPreviewModel {
  // A table QR or takeaway link whose channel is off opens the store link instead.
  const direct = linkChannels(draft, view.entry);
  const resolvedEntry: PreviewEntry = view.entry !== "link" && direct.length === 0 ? "link" : view.entry;
  const { dine_in: dineIn } = draft.channels;
  const tableQrOffered = forGuests(dineIn) && dineIn.dineInMode === "table_qr";
  const fallback =
    resolvedEntry === view.entry ? null : view.entry === "table" && forGuests(dineIn) && !tableQrOffered ? "no_table_qr" : "channel_off";
  // Only channels shown to guests (#355) are linked; of those, the pay mode guests really get: without the
  // gateway "bayar tiap pesan" is paid at the counter, and a channel paid at the till cannot be ordered on
  // at all without a till that takes money, as on the guest page (#201).
  const linked = resolvedEntry === view.entry ? direct : linkChannels(draft, "link");
  const timingOf = (channel: PreviewChannel) => guestTiming(draft.channels[channel].paymentTiming, view.gatewayOn ?? true, view.tillOn ?? true);
  const orderable = linked.filter((channel) => timingOf(channel) !== null);
  const channels = orderable.length ? orderable : linked;
  const serviceModes = channels.map((channel) => SERVICE_MODE[channel]);
  const serviceMode = view.serviceMode && serviceModes.includes(view.serviceMode) ? view.serviceMode : (serviceModes[0] ?? null);

  const ordering: OrderingAvailability =
    channels.length && !orderable.length
      ? { mode: draft.webOrderingMode, open: false, reason: "no_payment" }
      : {
          mode: channels.length ? draft.webOrderingMode : "view_only",
          open: view.status === "open",
          ...(view.status === "open" ? {} : { reason: view.status }),
        };
  const block = orderingBlock(ordering);
  const gatewayHelps = linked.some((channel) => draft.channels[channel].paymentTiming === "pay_per_order");

  const problems = (Object.keys(draft.channels) as PreviewChannel[]).flatMap((channel) => {
    const config = draft.channels[channel];
    const message = config.isEnabled ? channelComboProblem({ channel, ...config }) : null;
    return message ? [{ channel, message }] : [];
  });

  const shown = serviceMode ? CHANNEL_OF[serviceMode] : null;
  const config = shown ? draft.channels[shown] : null;
  let payment: GuestPayment | null = null;
  // A combination the save path refuses is not drawn; the problem is shown to staff instead.
  const timing = shown ? timingOf(shown) : null;
  if (config && timing && !problems.some((problem) => problem.channel === shown)) {
    payment =
      timing === "pay_at_counter"
        ? "counter"
        : timing === "open_bill"
          ? resolvedEntry === "table"
            ? "bill"
            : "counter"
          : "online";
  }

  return {
    storeName: draft.storeName,
    storeActive: draft.storeActive,
    entry: view.entry,
    resolvedEntry,
    fallback,
    tableQrOffered,
    serviceModes,
    serviceMode,
    ordering,
    block,
    gatewayHelps,
    payment,
    minOrderAmount: config ? config.minOrderAmount : null,
    problems,
  };
}

/** The draft as saved: the store row, its channel rows and its effective e-menu setting. */
export function savedDraft(
  store: { name: string; is_active: boolean },
  channels: readonly { channel: string; isEnabled: boolean; guestOrdering?: boolean; paymentTiming: string; dineInMode: string | null; minOrderAmount: number }[],
  webOrderingMode: unknown,
): StoreDraft {
  const channel = (name: PreviewChannel): ChannelDraft => {
    const row = channels.find((entry) => entry.channel === name);
    const timing = row?.paymentTiming;
    return {
      isEnabled: row?.isEnabled ?? false,
      guestOrdering: row?.guestOrdering !== false,
      paymentTiming: isPaymentTiming(timing) ? timing : "pay_per_order",
      dineInMode: name === "dine_in" ? dineInModeOf(row?.dineInMode) : null,
      minOrderAmount: row?.minOrderAmount ?? 0,
    };
  };
  return {
    storeName: store.name,
    storeActive: store.is_active,
    webOrderingMode: webOrderingMode === "view_only" ? "view_only" : "order",
    channels: { dine_in: channel("dine_in"), takeaway: channel("takeaway") },
  };
}

/** Field by field, so the preview re-renders only when a form changed something it shows. */
export function sameDraft(a: StoreDraft, b: StoreDraft): boolean {
  const sameChannel = (x: ChannelDraft, y: ChannelDraft) =>
    x.isEnabled === y.isEnabled &&
    (x.guestOrdering !== false) === (y.guestOrdering !== false) &&
    x.paymentTiming === y.paymentTiming && x.dineInMode === y.dineInMode && x.minOrderAmount === y.minOrderAmount;
  return (
    a.storeName === b.storeName &&
    a.storeActive === b.storeActive &&
    a.webOrderingMode === b.webOrderingMode &&
    sameChannel(a.channels.dine_in, b.channels.dine_in) &&
    sameChannel(a.channels.takeaway, b.channels.takeaway)
  );
}

/** The status the preview starts on: the store's state as the page computed it. */
export function initialStatus(state: { open: boolean; reason?: string | null }): PreviewStatus {
  if (state.open) return "open";
  return state.reason === "paused" || state.reason === "closed_day" ? state.reason : "outside_hours";
}
