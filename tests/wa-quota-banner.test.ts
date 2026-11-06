import { describe, expect, it } from "vitest";
import { quotaBanner } from "@/server/order/wa/quota-banner";

/*
 * Order by WhatsApp, part d2 (ADR-090, #764; PM ordering 5 Nov 2026): the quota banner on Ringkasan shows from 80
 * percent used, and only while order by WhatsApp and the automatic replies are both on.
 */
const on = { enabled: true, aiEnabled: true };
const status = (used: number, quota = 5000) => ({ used, quota, state: used >= quota ? ("out" as const) : used * 5 >= quota * 4 ? ("near" as const) : ("ok" as const) });

describe("quota banner", () => {
  it("is quiet below 80 percent", () => {
    expect(quotaBanner(on, status(0))).toBeNull();
    expect(quotaBanner(on, status(3999))).toBeNull();
  });
  it("warns from 80 percent, with the PM's words", () => {
    expect(quotaBanner(on, status(4000))).toEqual({ title: "Kuota balasan otomatis hampir habis", text: "Terpakai 4.000 dari 5.000 bulan ini. Kembali penuh tanggal 1." });
    expect(quotaBanner(on, status(4999))?.title).toBe("Kuota balasan otomatis hampir habis");
  });
  it("says it is used up when it is", () => {
    expect(quotaBanner(on, status(5000))).toEqual({ title: "Kuota balasan otomatis habis", text: "Tamu yang chat kini dikirimi tautan menu, dan staf diberi tahu. Kuota kembali penuh tanggal 1." });
  });
  it("shows nothing while order by WhatsApp or the automatic replies are off", () => {
    expect(quotaBanner({ enabled: false, aiEnabled: true }, status(5000))).toBeNull();
    expect(quotaBanner({ enabled: true, aiEnabled: false }, status(4500))).toBeNull();
  });
});
