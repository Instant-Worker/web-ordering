import { describe, expect, it } from "vitest";
import { routePersona } from "@/server/agent/router";

const all = () => true;

/* The router (ADR-120): words of the question to a persona, no model call, never to a persona the member may not ask. */
describe("routePersona", () => {
  it.each([
    ["Rekap PB1 bulan ini", "pajak"],
    ["Berapa anggota baru bulan ini?", "crm"],
    ["Seberapa siap menu saya?", "onboarding"],
    ["Berapa pesanan dibatalkan minggu ini?", "operasional"],
    ["Berapa pesanan siap saji sekarang?", "operasional"],
    ["Pesanan 90 hari terakhir menurut status", "operasional"],
    ["Pembayaran QRIS hari ini", "kasir"],
    ["Penjualan 7 hari terakhir", "keuangan"],
    ["Bagaimana usaha saya hari ini?", "owner"],
  ])("sends %j to %s", (question, persona) => {
    expect(routePersona(question, all)).toBe(persona);
  });

  it("sends a question that names two subjects to the more specific persona first (tax before sales)", () => {
    expect(routePersona("Penjualan dan pajak bulan ini", all)).toBe("pajak");
  });

  it("skips a persona the member may not ask, and falls back to Owner, then Keuangan", () => {
    expect(routePersona("Berapa anggota baru?", (id) => id !== "crm")).toBe("owner");
    expect(routePersona("Berapa anggota baru?", (id) => id === "keuangan")).toBe("keuangan");
  });
});
