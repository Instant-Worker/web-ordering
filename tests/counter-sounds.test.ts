import { describe, expect, it } from "vitest";
import { DEFAULT_SOUND_SETTINGS, newIncomingOrders, readSoundSettings, writeSoundSettings } from "@/lib/counter/sounds";

function memory() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

describe("Counter sounds", () => {
  it("keeps the device's choice and falls back to the default for anything unreadable", () => {
    const storage = memory();
    expect(readSoundSettings(storage)).toEqual(DEFAULT_SOUND_SETTINGS);
    writeSoundSettings(storage, { orderEnabled: false, orderSound: "bebek", offlineAlarm: true, volume: 0.3 });
    expect(readSoundSettings(storage)).toEqual({ orderEnabled: false, orderSound: "bebek", offlineAlarm: true, volume: 0.3 });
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
});
