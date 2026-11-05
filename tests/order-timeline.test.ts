import { describe, expect, it } from "vitest";
import { orderTimeline } from "@/lib/reports/order-timeline";

const statusLabel = (status: string) => ({ placed: "Dipesan", completed: "Selesai" })[status] ?? status;
const actorLabel = (type: string) => ({ system: "Sistem" })[type];
const at = (iso: string) => new Date(iso);

const status = (id: string, toStatus: string, when: string) => ({ id, at: at(when), toStatus, actorName: null, actorType: "system", note: null });
const number = (seq: string, when: string, extra: Partial<Parameters<typeof orderTimeline>[0]["numberEvents"][number]> = {}) => ({
  seq,
  source: "lookup",
  phoneMasked: "+628****7890",
  previousPhoneMasked: null,
  actorName: "Sari",
  deviceCode: "KSR-1",
  at: at(when),
  ...extra,
});

describe("orderTimeline (#623)", () => {
  it("puts status changes and number events in one list, oldest first", () => {
    const list = orderTimeline({
      history: [status("1", "placed", "2026-11-03T05:00:00Z"), status("2", "completed", "2026-11-03T05:30:00Z")],
      numberEvents: [number("7", "2026-11-03T05:10:00Z", { previousPhoneMasked: "+628****1111", source: "proof" })],
      statusLabel,
      actorLabel,
    });
    expect(list.map((i) => i.label)).toEqual(["Dipesan", "Nomor +628****7890 diganti lewat verifikasi", "Selesai"]);
    expect(list[1]).toMatchObject({ actor: "Sari", previousPhone: "+628****1111", note: null });
    expect(list[0]).toMatchObject({ actor: "Sistem", previousPhone: null });
  });

  it("gives every item the same fields, so the page reads previousPhone and note without narrowing", () => {
    const [a, b] = orderTimeline({ history: [status("1", "placed", "2026-11-03T05:00:00Z")], numberEvents: [number("1", "2026-11-03T05:01:00Z")], statusLabel, actorLabel });
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
  });

  it("does not print the word null for an event written before migration 0099", () => {
    const [item] = orderTimeline({ history: [], numberEvents: [number("1", "2026-11-03T05:00:00Z", { phoneMasked: null })], statusLabel, actorLabel });
    expect(item.label).toBe("Nomor tidak tercatat ditempelkan lewat pencarian");
  });

  it("keys two events of the same source in the same millisecond apart", () => {
    const list = orderTimeline({
      history: [],
      numberEvents: [number("1", "2026-11-03T05:00:00.000Z"), number("2", "2026-11-03T05:00:00.000Z")],
      statusLabel,
      actorLabel,
    });
    expect(new Set(list.map((i) => i.id)).size).toBe(2);
  });

  it("names the device when the staff member is unknown", () => {
    const [item] = orderTimeline({ history: [], numberEvents: [number("1", "2026-11-03T05:00:00Z", { actorName: null, deviceCode: null })], statusLabel, actorLabel });
    expect(item.actor).toBe("Perangkat ?");
  });
});
