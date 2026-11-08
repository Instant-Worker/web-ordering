import { describe, expect, it } from "vitest";
import { DEFAULT_SOUND_SETTINGS, ORDER_SOUNDS, holdsIncoming, newIncomingOrders, newServiceRequests, readSoundSettings, writeSoundSettings } from "@/lib/counter/sounds";

function memory() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

describe("Counter sounds", () => {
  it("keeps the device's choice and falls back to the default for anything unreadable", () => {
    const storage = memory();
    expect(readSoundSettings(storage)).toEqual(DEFAULT_SOUND_SETTINGS);
    const mine = { orderEnabled: false, orderSound: "bebek" as const, serviceEnabled: false, lateEnabled: false, offlineAlarm: true, volume: 0.3, autoPrintIncoming: false, autoPrintSince: 0, boardCooking: false };
    writeSoundSettings(storage, mine);
    expect(readSoundSettings(storage)).toEqual(mine);
    storage.setItem("servana.counter.sounds", JSON.stringify({ orderSound: "terompet", volume: 7 }));
    expect(readSoundSettings(storage)).toEqual(DEFAULT_SOUND_SETTINGS);
    // Settings saved before table calls existed ring for them by default.
    storage.setItem("servana.counter.sounds", JSON.stringify({ orderEnabled: false }));
    expect(readSoundSettings(storage)).toMatchObject({ orderEnabled: false, serviceEnabled: true });
    storage.setItem("servana.counter.sounds", JSON.stringify({ serviceEnabled: "ya" }));
    expect(readSoundSettings(storage).serviceEnabled).toBe(true);
    storage.setItem("servana.counter.sounds", JSON.stringify({ boardCooking: false }));
    expect(readSoundSettings(storage).boardCooking).toBe(false);
    storage.setItem("servana.counter.sounds", "{not json");
    expect(readSoundSettings(storage)).toEqual(DEFAULT_SOUND_SETTINGS);
  });

  it("opens with Servana's own chime, keeps a device's older choice, and rings for late tickets unless turned off (KSR-05)", () => {
    expect(DEFAULT_SOUND_SETTINGS.orderSound).toBe("servana");
    expect(ORDER_SOUNDS.servana).toBe("Servana");
    const storage = memory();
    // A device that already chose a chime keeps it; one saved before the late sound existed rings for late tickets.
    storage.setItem("servana.counter.sounds", JSON.stringify({ orderSound: "marimba" }));
    expect(readSoundSettings(storage)).toMatchObject({ orderSound: "marimba", lateEnabled: true });
    storage.setItem("servana.counter.sounds", JSON.stringify({ lateEnabled: false }));
    expect(readSoundSettings(storage)).toMatchObject({ orderSound: "servana", lateEnabled: false });
    storage.setItem("servana.counter.sounds", JSON.stringify({ lateEnabled: "tidak" }));
    expect(readSoundSettings(storage).lateEnabled).toBe(true);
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
    // The ids feed the badge on Pesanan and the banner on Jual until the cashier opens the orders (#157).
    expect(next.incomingIds).toEqual(["b"]);
    expect(newIncomingOrders(next.known, [{ id: "b", source: "web" }]).incoming).toBe(0);
  });

  it("rings for a new table request and for a guest asking again, not for what was open at start or for one marked done", () => {
    const first = newServiceRequests(null, [{ id: "a", requestCount: 1 }]);
    expect(first.fresh).toEqual([]);
    const next = newServiceRequests(first.known, [
      { id: "a", requestCount: 1 },
      { id: "b", requestCount: 1 },
    ]);
    expect(next.fresh).toEqual(["b"]);
    // Table A asked again while its request was still open.
    const again = newServiceRequests(next.known, [
      { id: "a", requestCount: 2 },
      { id: "b", requestCount: 1 },
    ]);
    expect(again.fresh).toEqual(["a"]);
    // B was marked done: nothing rings.
    expect(newServiceRequests(again.known, [{ id: "a", requestCount: 2 }]).fresh).toEqual([]);
  });

  it("holds a guest's ticket while auto print is off, and does not flood the printer when it comes back on", () => {
    expect(holdsIncoming({ autoPrintIncoming: true, autoPrintSince: 0 }, "2026-09-27T10:00:00Z")).toBe(false);
    expect(holdsIncoming({ autoPrintIncoming: false, autoPrintSince: 0 }, "2026-09-27T10:00:00Z")).toBe(true);
    const since = Date.parse("2026-09-27T10:00:00Z");
    expect(holdsIncoming({ autoPrintIncoming: true, autoPrintSince: since }, "2026-09-27T09:59:00Z")).toBe(true);
    expect(holdsIncoming({ autoPrintIncoming: true, autoPrintSince: since }, "2026-09-27T10:01:00Z")).toBe(false);
  });
});
