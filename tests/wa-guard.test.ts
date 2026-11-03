import { describe, expect, it } from "vitest";
import {
  PROMO_STOP_LINE,
  inSendHours,
  isStopKeyword,
  isStopAllKeyword,
  localDay,
  nextSendStart,
  promoDailyLimit,
  promoGapMs,
  shouldPausePromos,
  stopPromoReply,
  stopAllReply,
  waGuardConfig,
  withStopLine,
} from "@/server/crm/wa-guard";
import { validateTemplate } from "@/server/crm/messaging";
import { PROMO_PAUSED, PROMO_STOPPED_TODAY, campaignStatus, type PromoGate } from "@/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status";

/** The owner's numbers (04-openwa-saja.md): 30–90 s, 200 a day, 30 then 100 then 200, 09.00–20.00, 5%. */
const cfg = waGuardConfig({});

describe("OpenWA guard config", () => {
  it("defaults to the owner's numbers", () => {
    expect(cfg).toEqual({ gapSeconds: [30, 90], dailyLimit: 200, warmup: [30, 100], hours: [9, 20], failRate: 0.05, failMinSample: 20, pauseMinutes: 60 });
  });

  it("reads the server's overrides, and ignores ones that make no sense", () => {
    expect(waGuardConfig({ WA_PROMO_DAILY_LIMIT: "150", WA_PROMO_WARMUP: "20, 80", WA_PROMO_GAP_SECONDS: "45-120", WA_PROMO_HOURS: "10-19" })).toMatchObject({
      dailyLimit: 150,
      warmup: [20, 80],
      gapSeconds: [45, 120],
      hours: [10, 19],
    });
    // A gap under 30 s, an inverted range, hours past midnight or a zero limit fall back to the default.
    expect(waGuardConfig({ WA_PROMO_DAILY_LIMIT: "0", WA_PROMO_GAP_SECONDS: "5-10", WA_PROMO_HOURS: "20-9", WA_PROMO_WARMUP: "x" })).toEqual(cfg);
    expect(waGuardConfig({ WA_PROMO_GAP_SECONDS: "90-30", WA_PROMO_HOURS: "9-25", WA_PROMO_DAILY_LIMIT: "2.5" })).toEqual(cfg);
  });
});

describe("the random gap between promos", () => {
  it("is 30 to 90 seconds, never outside", () => {
    expect(promoGapMs(cfg, () => 0)).toBe(30_000);
    expect(promoGapMs(cfg, () => 0.999999)).toBe(90_000);
    expect(promoGapMs(cfg, () => 0.5)).toBe(60_000);
    for (let i = 0; i < 200; i++) {
      const gap = promoGapMs(cfg);
      expect(gap).toBeGreaterThanOrEqual(30_000);
      expect(gap).toBeLessThanOrEqual(90_000);
    }
  });
});

describe("the daily promo limit and warm-up", () => {
  it("is 30 a day in the number's first week, 100 in the second, then 200", () => {
    expect(promoDailyLimit(cfg, null, "2026-10-21")).toBe(30);
    expect(promoDailyLimit(cfg, "2026-10-21", "2026-10-21")).toBe(30);
    expect(promoDailyLimit(cfg, "2026-10-21", "2026-10-27")).toBe(30);
    expect(promoDailyLimit(cfg, "2026-10-21", "2026-10-28")).toBe(100);
    expect(promoDailyLimit(cfg, "2026-10-21", "2026-11-03")).toBe(100);
    expect(promoDailyLimit(cfg, "2026-10-21", "2026-11-04")).toBe(200);
    expect(promoDailyLimit(cfg, "2026-01-01", "2026-10-21")).toBe(200);
  });

  it("never lets a warm-up step go above the daily limit", () => {
    const low = waGuardConfig({ WA_PROMO_DAILY_LIMIT: "50" });
    expect(promoDailyLimit(low, "2026-10-21", "2026-10-28")).toBe(50);
  });
});

describe("promo send hours in the branch's time", () => {
  const wib = "Asia/Jakarta";
  it("opens at 09.00 and closes at 20.00", () => {
    expect(inSendHours(cfg, new Date("2026-10-21T01:59:00Z"), wib)).toBe(false); // 08.59 WIB
    expect(inSendHours(cfg, new Date("2026-10-21T02:00:00Z"), wib)).toBe(true); // 09.00 WIB
    expect(inSendHours(cfg, new Date("2026-10-21T12:59:00Z"), wib)).toBe(true); // 19.59 WIB
    expect(inSendHours(cfg, new Date("2026-10-21T13:00:00Z"), wib)).toBe(false); // 20.00 WIB
  });

  it("follows the branch's own zone: 09.00 in Makassar is an hour before Jakarta's", () => {
    const at = new Date("2026-10-21T01:30:00Z"); // 08.30 WIB, 09.30 WITA
    expect(inSendHours(cfg, at, wib)).toBe(false);
    expect(inSendHours(cfg, at, "Asia/Makassar")).toBe(true);
  });

  it("an unknown zone reads as Jakarta", () => {
    expect(inSendHours(cfg, new Date("2026-10-21T02:00:00Z"), "Not/AZone")).toBe(true);
    expect(localDay(new Date("2026-10-20T17:30:00Z"), "Not/AZone")).toBe("2026-10-21");
  });

  it("says when sending starts again: today before 09.00, tomorrow after 20.00", () => {
    expect(nextSendStart(cfg, new Date("2026-10-21T00:00:00Z"), wib)).toEqual({ at: new Date("2026-10-21T02:00:00Z"), tomorrow: false });
    expect(nextSendStart(cfg, new Date("2026-10-21T14:00:00Z"), wib)).toEqual({ at: new Date("2026-10-22T02:00:00Z"), tomorrow: true });
    // Inside the hours, a capped day still starts again tomorrow at 09.00.
    expect(nextSendStart(cfg, new Date("2026-10-21T05:00:00Z"), wib, { capped: true })).toEqual({ at: new Date("2026-10-22T02:00:00Z"), tomorrow: true });
  });

  it("counts days in the given zone", () => {
    expect(localDay(new Date("2026-10-20T16:59:00Z"), wib)).toBe("2026-10-20");
    expect(localDay(new Date("2026-10-20T17:00:00Z"), wib)).toBe("2026-10-21");
  });
});

describe("pausing promos when WhatsApp has trouble", () => {
  it("pauses above 5% failures within the hour once there are enough sends to judge", () => {
    expect(shouldPausePromos(cfg, 20, 1)).toBe(false); // exactly 5%
    expect(shouldPausePromos(cfg, 20, 2)).toBe(true);
    expect(shouldPausePromos(cfg, 100, 6)).toBe(true);
    expect(shouldPausePromos(cfg, 100, 5)).toBe(false);
  });

  it("does not pause on the first stray failure of a quiet hour", () => {
    expect(shouldPausePromos(cfg, 3, 1)).toBe(false);
    expect(shouldPausePromos(cfg, 19, 1)).toBe(false);
  });

  it("does pause a quiet hour where most sends fail", () => {
    // Below the sample, a handful of failures out of a handful of sends is still a dead number.
    expect(shouldPausePromos(cfg, 5, 3)).toBe(true);
  });
});

describe("the BERHENTI line under every WhatsApp promo", () => {
  it("is the PM's system text", () => {
    expect(PROMO_STOP_LINE).toBe("Balas BERHENTI kalau tidak mau terima promo lagi.");
  });

  it("goes on its own paragraph after the owner's text", () => {
    expect(withStopLine("Halo Kak Rani, ada kabar baru dari Kopi Tiga nih.  \n")).toBe(
      "Halo Kak Rani, ada kabar baru dari Kopi Tiga nih.\n\nBalas BERHENTI kalau tidak mau terima promo lagi.",
    );
  });

  it("is never added twice, even when the owner typed it in", () => {
    const once = withStopLine("Halo Kak Rani.");
    expect(withStopLine(once)).toBe(once);
  });
});

describe("the BERHENTI/STOP SEMUA replies", () => {
  it("accepts BERHENTI, STOP and STOP PROMO however they are typed", () => {
    for (const text of ["BERHENTI", "berhenti", "  Berhenti. ", "STOP", "stop!", "Stop promo", "STOP  PROMO", "berhenti 🙏"]) {
      expect(isStopKeyword(text), text).toBe(true);
    }
  });

  it("accepts STOP SEMUA however it is typed", () => {
    for (const text of ["STOP SEMUA", "stop semua", "  Stop Semua. ", "stop semua 🙏"]) {
      expect(isStopAllKeyword(text), text).toBe(true);
    }
  });

  it("does not read a sentence that only contains the word", () => {
    for (const text of ["jangan berhenti kirim ya", "stop dulu besok lanjut", "AKTIFKAN RINGKASAN", "", "YA", "stop semuanya"]) {
      expect(isStopKeyword(text), text).toBe(false);
      expect(isStopAllKeyword(text), text).toBe(false);
    }
  });

  it("BERHENTI answers with the PM's text naming the merchant(s)", () => {
    expect(stopPromoReply("Kopi Tiga")).toBe("Baik, Anda tidak akan menerima promo lagi dari Kopi Tiga.");
    expect(stopPromoReply(["Kopi Tiga", "Teh Dua"])).toBe("Baik, Anda tidak akan menerima promo lagi dari Kopi Tiga dan Teh Dua.");
    expect(stopPromoReply(["A", "B", "C"])).toBe("Baik, Anda tidak akan menerima promo lagi dari A, B dan C.");
  });

  it("STOP SEMUA answers with the PM's text (no merchant names)", () => {
    expect(stopAllReply()).toBe("Baik, kami tidak akan mengirim pesan lagi ke nomor ini, kecuali kode verifikasi yang Anda minta.");
  });
});

describe("content checks after OpenWA (owner, 21 Oct)", () => {
  const base = { name: "Struk", channel: "whatsapp" as const, purpose: "marketing" as const, subject: null };
  it("accepts a text that ends with a variable or a link, and a link in the body", () => {
    expect(() => validateTemplate({ ...base, body: "Halo {{nama}}, kabar baru dari {{cabang}}" })).not.toThrow();
    expect(() => validateTemplate({ ...base, body: "Lihat menu baru di https://servana.example/m/kopi" })).not.toThrow();
    expect(() => validateTemplate({ ...base, body: "{{nama}}, cek https://servana.example/m/kopi lalu mampir ya." })).not.toThrow();
  });
});

describe("honest promo status in Studio (guard 10)", () => {
  const counts = (c: Partial<{ queued: number; sent: number; delivered: number; read: number; failed: number }> = {}) => ({ queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, ...c });
  const gate = (g: Partial<PromoGate> = {}): PromoGate => ({ paused: false, stoppedForDay: false, capped: false, inHours: true, resumeTomorrow: false, resumeAt: "09.00", ...g });
  const wa = (c: Parameters<typeof counts>[0], g: PromoGate | null) => campaignStatus({ status: "sent", channel: "whatsapp", counts: counts(c) }, true, g);

  it("says how many went and when the rest go once the day's limit is used", () => {
    expect(wa({ sent: 150, delivered: 40, read: 10, queued: 340 }, gate({ capped: true, resumeTomorrow: true }))).toEqual({
      label: "Terkirim 200 dari 540",
      tone: "accent",
      detail: "Terkirim 200 dari 540. Sisanya dikirim besok mulai 09.00.",
    });
    expect(wa({ sent: 1000, queued: 200 }, gate({ capped: true, resumeTomorrow: true })).label).toBe("Terkirim 1.000 dari 1.200");
  });

  it("waits for send hours, today before 09.00 and tomorrow after 20.00", () => {
    expect(wa({ queued: 40 }, gate({ inHours: false, resumeTomorrow: true }))).toEqual({ label: "Menunggu jam kirim", tone: "warn", detail: "Menunggu jam kirim. Mulai besok 09.00." });
    expect(wa({ queued: 40 }, gate({ inHours: false, resumeTomorrow: false })).detail).toBe("Menunggu jam kirim. Mulai 09.00.");
    expect(wa({ sent: 10, queued: 30 }, gate({ inHours: false, resumeTomorrow: true })).detail).toBe("Terkirim 10 dari 40. Sisanya dikirim besok mulai 09.00.");
  });

  it("says a pause plainly and that nothing is lost", () => {
    expect(wa({ sent: 12, queued: 30 }, gate({ paused: true }))).toEqual({ label: "Dijeda", tone: "warn", detail: PROMO_PAUSED });
    expect(PROMO_PAUSED).toBe("Pengiriman promo dijeda karena WhatsApp bermasalah. Pesan yang belum terkirim tidak hilang.");
  });

  it("says promos stopped until tomorrow after the second trouble of the day (PM CRM)", () => {
    expect(wa({ sent: 12, queued: 30 }, gate({ paused: true, stoppedForDay: true }))).toEqual({ label: "Dihentikan sampai besok", tone: "warn", detail: PROMO_STOPPED_TODAY });
    expect(PROMO_STOPPED_TODAY).toBe(
      "Pengiriman promo dihentikan sampai besok karena WhatsApp bermasalah dua kali hari ini. Pesan yang belum terkirim tidak hilang.",
    );
  });

  it("never says a bare Terkirim while messages are queued, guarded or not", () => {
    expect(wa({ sent: 3, queued: 2 }, gate())).toEqual({ label: "Terkirim 3 dari 5", tone: "accent" });
    expect(wa({ sent: 3, queued: 2 }, null).label).toBe("Terkirim 3 dari 5");
    expect(wa({ sent: 5 }, gate()).label).toBe("Terkirim");
  });

  it("leaves email promos out of WhatsApp's guards", () => {
    const email = campaignStatus({ status: "sent", channel: "email", counts: counts({ queued: 4 }) }, true, gate({ paused: true, capped: true, inHours: false }));
    expect(email).toEqual({ label: "Menunggu dikirim", tone: "warn" });
  });
});
