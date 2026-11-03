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

describe("F1/F2 (QA smoke #765): 'off' tidak tampil sebagai kegagalan dan tidak menjanjikan email", () => {
  it("chip: sent hijau, failed merah, off netral dengan teks manual, tanpa status tanpa chip", async () => {
    vi.mock("server-only", () => ({}));
    const { inviteEmailChip } = await import("@/server/staff/invite-email");
    expect(inviteEmailChip("sent")).toEqual({ tone: "success", label: "Email terkirim" });
    expect(inviteEmailChip("failed")?.tone).toBe("danger");
    expect(inviteEmailChip("off")).toEqual({ tone: "neutral", label: "Email tidak aktif, bagikan link manual" });
    expect(inviteEmailChip(null)).toBeNull();
  });
  it("kalimat atas halaman: janji email hanya bila email bisa keluar", async () => {
    const { inviteIntro, inviteEmailAvailable } = await import("@/server/staff/invite-email");
    expect(inviteIntro(true)).toContain("Servana mengirim link");
    expect(inviteIntro(false)).not.toContain("Servana mengirim");
    const email = { channels: ["email"], send: async () => ({ providerMessageId: "x" }) } as never;
    expect(inviteEmailAvailable(email, "https://studio.test")).toBe(true);
    expect(inviteEmailAvailable(email, null)).toBe(false);
    expect(inviteEmailAvailable(null, "https://studio.test")).toBe(false);
  });
});
