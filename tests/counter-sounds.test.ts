import { describe, expect, it } from "vitest";
import { DEFAULT_SOUND_SETTINGS, holdsIncoming, newIncomingOrders, readSoundSettings, writeSoundSettings } from "@/lib/counter/sounds";

function memory() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

describe("Counter sounds", () => {
  it("keeps the device's choice and falls back to the default for anything unreadable", () => {
    const storage = memory();
    expect(readSoundSettings(storage)).toEqual(DEFAULT_SOUND_SETTINGS);
    const mine = { orderEnabled: false, orderSound: "bebek" as const, offlineAlarm: true, volume: 0.3, autoPrintIncoming: false, autoPrintSince: 0 };
    writeSoundSettings(storage, mine);
    expect(readSoundSettings(storage)).toEqual(mine);
    storage.setItem("servana.counter.sounds", JSON.stringify({ orderSound: "terompet", volume: 7 }));
    expect(readSoundSettings(storage)).toEqual(DEFAULT_SOUND_SETTINGS);
    storage.setItem("servana.counter.sounds", "{not json");
    expect(readSoundSettings(storage)).toEqual(DEFAULT_SOUND_SETTINGS);
  });

  it("chimes for new guest orders only, and not for what was open when the app started", () => {
    const first = newIncomingOrders(null, [{ id: "a", source: "qr_table" }]);
    expect(first.incoming).toBe(0);
    const next = newIncomingOrders(first.known, [
      { id: "a", source: "qr_table" },
      { id: "b", source: "web" },
      { id: "c", source: "console" },
    ]);
    expect(next.incoming).toBe(1);
    expect(newIncomingOrders(next.known, [{ id: "b", source: "web" }]).incoming).toBe(0);
  });

  it("holds a guest's ticket while auto print is off, and does not flood the printer when it comes back on", () => {
    expect(holdsIncoming({ autoPrintIncoming: true, autoPrintSince: 0 }, "2026-09-27T10:00:00Z")).toBe(false);
    expect(holdsIncoming({ autoPrintIncoming: false, autoPrintSince: 0 }, "2026-09-27T10:00:00Z")).toBe(true);
    const since = Date.parse("2026-09-27T10:00:00Z");
    expect(holdsIncoming({ autoPrintIncoming: true, autoPrintSince: since }, "2026-09-27T09:59:00Z")).toBe(true);
    expect(holdsIncoming({ autoPrintIncoming: true, autoPrintSince: since }, "2026-09-27T10:01:00Z")).toBe(false);
  });
});
