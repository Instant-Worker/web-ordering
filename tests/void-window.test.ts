import { describe, expect, it } from "vitest";
import { kitchenHasItem, pinFreeVoid, VOID_CORRECTION_WINDOW_MS, type WindowOrder } from "@/server/counter/voids";

/*
 * The countdown Counter shows (`pinFreeVoid`, #363) is the PIN rule the void and the cancel apply
 * (`kitchenHasItem`), read for a change that arrives online: one rule, two readers. This walks the
 * cases of ADR-057 and checks both say the same at every second around the end of the window.
 */

const NOON = new Date("2026-10-19T12:00:00+07:00");
const at = (seconds: number) => new Date(NOON.getTime() + seconds * 1000);
const online = (now: Date) => ({ now, at: now, offline: false, device: { id: "dev-1" } });
const order = (over: Partial<WindowOrder> = {}): WindowOrder => ({
  status: "placed",
  placed_at: NOON,
  synced_at: null,
  device_id: "dev-1",
  kitchen_release_at: null,
  kitchen_released_at: null,
  kitchen_awaits_payment: false,
  ...over,
});
const item = (over: Partial<{ kitchen_printed_at: Date | null; kitchen_sent_at: Date | null; kitchen_status: string | null; voided_at: Date | null }> = {}) => ({
  kitchen_printed_at: null as Date | null,
  kitchen_sent_at: null as Date | null,
  kitchen_status: "queued",
  voided_at: null,
  ...over,
});

const cases: [string, WindowOrder, ReturnType<typeof item>][] = [
  ["placed online", order(), item()],
  ["a ticket only queued", order(), item({ kitchen_printed_at: at(5) })],
  ["a ticket sent or printed", order(), item({ kitchen_printed_at: at(5), kitchen_sent_at: at(8) })],
  ["the item moved on", order(), item({ kitchen_status: "preparing" })],
  ["the order moved on", order({ status: "ready" }), item()],
  ["placed offline and synced", order({ synced_at: at(10) }), item()],
  ["a scheduled order still held", order({ kitchen_release_at: at(3600) }), item()],
  ["a scheduled order released", order({ kitchen_release_at: at(3600), kitchen_released_at: at(3700) }), item()],
  ["a guest order waiting for its payment at the counter", order({ kitchen_awaits_payment: true }), item()],
  ["a guest order paid at the counter", order({ kitchen_released_at: at(3700) }), item()],
  ["a scheduled order paid, not yet released", order({ kitchen_release_at: at(3600) }), item()],
];

describe("the PIN-free countdown and the PIN rule agree (#363)", () => {
  for (const [name, o, i] of cases) {
    it(`agrees for ${name}`, () => {
      for (const seconds of [0, 30, 119, 120, 121, 3700, 3819, 3820, 3821, 7200]) {
        const now = at(seconds);
        const free = pinFreeVoid(i, o, now);
        const needsPin = kitchenHasItem(i, o, online(now));
        expect(free === null, `${name} at ${seconds}s`).toBe(needsPin);
        if (free?.until) expect(free.until.getTime()).toBeGreaterThanOrEqual(now.getTime());
      }
    });
  }

  it("ends two minutes after the order, or after the release of a scheduled one", () => {
    expect(pinFreeVoid(item(), order(), at(40))).toEqual({ until: at(VOID_CORRECTION_WINDOW_MS / 1000) });
    expect(pinFreeVoid(item(), order({ kitchen_release_at: at(3600), kitchen_released_at: at(3700) }), at(3710))).toEqual({ until: at(3820) });
    expect(pinFreeVoid(item(), order({ kitchen_release_at: at(3600) }), at(9000))).toEqual({ until: null });
  });

  it("counts the window of a guest order paid at the counter from its payment, not from when it was sent (#442)", () => {
    // Waiting for its payment: open however long, as for a scheduled order still held.
    expect(pinFreeVoid(item(), order({ kitchen_awaits_payment: true }), at(9000))).toEqual({ until: null });
    expect(kitchenHasItem(item(), order({ kitchen_awaits_payment: true }), online(at(9000)))).toBe(false);
    // Even with a release time already past: the payment comes first.
    expect(pinFreeVoid(item(), order({ kitchen_awaits_payment: true, kitchen_release_at: at(60) }), at(9000))).toEqual({ until: null });
    // Paid an hour after it was sent: two minutes from the payment.
    const paid = order({ kitchen_released_at: at(3600) });
    expect(pinFreeVoid(item(), paid, at(3610))).toEqual({ until: at(3720) });
    expect(kitchenHasItem(item(), paid, online(at(3720)))).toBe(false);
    expect(kitchenHasItem(item(), paid, online(at(3721)))).toBe(true);
  });

  it("keeps the window open while the ticket is only queued, and ends it once the ticket goes out (#363)", () => {
    expect(pinFreeVoid(item({ kitchen_printed_at: at(5) }), order(), at(40))).toEqual({ until: at(120) });
    expect(kitchenHasItem(item({ kitchen_printed_at: at(5) }), order(), online(at(40)))).toBe(false);
    expect(pinFreeVoid(item({ kitchen_printed_at: at(5), kitchen_sent_at: at(8) }), order(), at(40))).toBeNull();
    expect(kitchenHasItem(item({ kitchen_printed_at: at(5), kitchen_sent_at: at(8) }), order(), online(at(40)))).toBe(true);
  });

  it("promises nothing while the payments keep money, since a refund always needs a PIN (review 5569195150)", () => {
    expect(pinFreeVoid(item(), order(), at(40), { moneyKept: true })).toBeNull();
    expect(pinFreeVoid(item(), order({ kitchen_release_at: at(3600) }), at(40), { moneyKept: true })).toBeNull();
    expect(pinFreeVoid(item(), order(), at(40), { moneyKept: false })).toEqual({ until: at(120) });
  });

  it("shows nothing for a voided line", () => {
    expect(pinFreeVoid(item({ voided_at: at(10) }), order(), at(20))).toBeNull();
  });
});
