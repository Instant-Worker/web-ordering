/** #630 bagian c: kalimat di panel link undangan jujur soal email (tidak menjanjikan email yang tidak keluar). */
import { describe, expect, it, vi } from "vitest";
import { emailedWords } from "@/components/admin/InviteLink";

vi.mock("@/components/motion/ServingLoader", () => ({ ServingSpinner: () => null }));

describe("emailedWords", () => {
  it("terkirim: menyebut alamat, tetap menawarkan jalur WhatsApp", () => {
    const words = emailedWords("sent", "rina@nostro.test");
    expect(words).toContain("sudah dikirim ke rina@nostro.test");
    expect(words).toContain("WhatsApp");
  });
  it("gagal: bilang gagal dan minta kirim sendiri", () => {
    expect(emailedWords("failed", "rina@nostro.test")).toBe("Email undangan gagal terkirim. Kirim link ini sendiri lewat WhatsApp atau chat.");
  });
  it("off atau tanpa status (owner, admin platform, reset password): tidak menyebut email terkirim", () => {
    for (const status of ["off", undefined] as const) expect(emailedWords(status, "x@y.test")).toBe("Kirim sendiri lewat WhatsApp atau chat.");
  });
});
