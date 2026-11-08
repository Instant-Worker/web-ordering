import { describe, expect, it } from "vitest";
import { lateSummary, minutesSince, NO_LATE, printerReport, readHeartbeat } from "@/lib/counter/late";

describe("Late kitchen tickets on Servana Kasir (KSR-04)", () => {
  it("reads the heartbeat answer and never raises the alarm on a bad one", () => {
    const answer = readHeartbeat({ serverTime: "2026-11-08T10:00:00.000Z", intervalSeconds: 30, aliveSeconds: 90, lateTickets: { count: 3, jobIds: ["a", "b", 7, "c"], oldestCreatedAt: "2026-11-08T09:40:00.000Z" } });
    expect(answer?.lateTickets).toEqual({ count: 3, jobIds: ["a", "b", "c"], oldestCreatedAt: "2026-11-08T09:40:00.000Z" });
    expect(readHeartbeat({ lateTickets: { count: -2 } })?.lateTickets).toEqual(NO_LATE);
    expect(readHeartbeat({ lateTickets: "banyak" })?.lateTickets).toEqual(NO_LATE);
    expect(readHeartbeat({ intervalSeconds: 1 })?.intervalSeconds).toBe(30);
    expect(readHeartbeat(null)).toBeNull();
    expect(readHeartbeat("x")).toBeNull();
  });

  it("says how many are late and for how long the oldest has waited", () => {
    const now = Date.parse("2026-11-08T10:00:00.000Z");
    expect(minutesSince("2026-11-08T09:46:30.000Z", now)).toBe(13);
    expect(minutesSince(null, now)).toBe(0);
    expect(minutesSince("2026-11-08T10:05:00.000Z", now)).toBe(0);
    expect(lateSummary({ count: 1, jobIds: ["a"], oldestCreatedAt: "2026-11-08T09:50:00.000Z" }, now)).toEqual({ title: "1 tiket dapur terlambat", detail: "Belum tercetak, tertua 10 menit." });
    expect(lateSummary({ count: 4, jobIds: [], oldestCreatedAt: null }, now).title).toBe("4 tiket dapur terlambat");
  });

  it("turns the shell's printer status into the states the server stores", () => {
    expect(printerReport("Printer", null)).toBeNull();
    expect(printerReport("Printer", { ready: true, problems: [] })?.state).toBe("ok");
    expect(printerReport("Printer", { ready: true, problems: ["paper_near_end"] })?.state).toBe("ok");
    expect(printerReport("Printer", { ready: false, problems: ["paper_out"] })?.state).toBe("paper_out");
    expect(printerReport("Printer", { ready: false, problems: ["printer_offline"] })?.state).toBe("offline");
    expect(printerReport("Printer", { ready: false, problems: ["cover_open"] })?.state).toBe("error");
    expect(printerReport("Printer", { ready: false, problems: ["unknown"], detail: "x".repeat(500) })).toMatchObject({ state: "unknown" });
    expect(printerReport("Printer", { ready: false, problems: ["unknown"], detail: "x".repeat(500) })?.detail).toHaveLength(200);
  });
});
