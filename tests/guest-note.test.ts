import { describe, expect, it } from "vitest";
import { GUEST_NOTE_MAX, cleanGuestNote } from "@/lib/ordering/guest-note";

describe("cleanGuestNote", () => {
  it("keeps a plain reason", () => expect(cleanGuestNote("  Minta  sendok ya\n")).toBe("Minta sendok ya"));
  it("ignores non-text", () => {
    expect(cleanGuestNote(undefined)).toBeNull();
    expect(cleanGuestNote(42)).toBeNull();
    expect(cleanGuestNote("   ")).toBeNull();
  });
  it("masks card, phone and NIK numbers", () => {
    expect(cleanGuestNote("kartu 4111 1111 1111 1111 ya")).toBe("kartu ••• ya");
    expect(cleanGuestNote("hubungi 0878-3213-2821")).toBe("hubungi •••");
    expect(cleanGuestNote("+62 878 3213 2821")).toBeNull();
    expect(cleanGuestNote("nik 3174012345678901")).toBe("nik •••");
  });
  it("keeps short numbers such as a table or quantity", () => expect(cleanGuestNote("meja 12, 3 porsi")).toBe("meja 12, 3 porsi"));
  it("drops a message that introduces a secret", () => {
    expect(cleanGuestNote("kode OTP saya 1234")).toBeNull();
    expect(cleanGuestNote("password: abc")).toBeNull();
  });
  it("cuts to the limit by characters, not bytes", () => {
    const out = cleanGuestNote("é".repeat(200)) ?? "";
    expect(Array.from(out)).toHaveLength(GUEST_NOTE_MAX);
    expect(out.endsWith("…")).toBe(true);
  });
  it("removes control characters", () => expect(cleanGuestNote("halo\u0000‮ dunia")).toBe("halo dunia"));
});
