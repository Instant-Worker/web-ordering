import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

// The picker only needs the guest's copy and language from the order context.
vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => ({ copy: getOrderingCopy("id"), locale: "id" }) }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => {} }));

const { PickupPicker } = await import("@/components/ordering/CheckoutExperience");
const copy = getOrderingCopy("id");

// Scheduled takeaway (ADR-043): after the server refuses a slot, the picker says why the send button waits.
const preorder = {
  timeZone: "Asia/Jakarta",
  slots: [
    { at: "2099-10-07T02:00:00.000Z", date: "2099-10-07", time: "09:00" },
    { at: "2099-10-07T02:30:00.000Z", date: "2099-10-07", time: "09:30" },
  ],
};
const render = (props: { slotAt: string | null; refused: boolean }) =>
  renderToStaticMarkup(
    createElement(PickupPicker, { preorder, mode: "later", onMode: () => {}, day: null, onDay: () => {}, onSlot: () => {}, ...props }),
  );
const caption = (html: string) => html.match(/<p id="pickup-caption"[^>]*>(.*?)<\/p>/)![0];

describe("PickupPicker", () => {
  it("asks for a pickup time in a live line while none is picked", () => {
    const line = caption(render({ slotAt: null, refused: false }));
    expect(line).toContain('role="status"');
    expect(line).toContain('aria-live="polite"');
    expect(line).toContain(copy.pickup.choose);
  });

  it("says the slot was refused, in the picker, until the guest picks again", () => {
    const line = caption(render({ slotAt: null, refused: true }));
    expect(line).toContain('class="checkout-alert"');
    expect(line).toContain(copy.orderError.slot_unavailable);
    expect(line).toContain('aria-live="polite"');
  });

  it("explains the kitchen timing once a slot is picked", () => {
    expect(caption(render({ slotAt: preorder.slots[0].at, refused: false }))).toContain(copy.pickup.kitchenNote);
  });
});
