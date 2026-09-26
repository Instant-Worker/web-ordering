import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "@/server/auth/password";
import { LOCKOUT_MAX_FAILURES, hasPermission, isLockedOut, normalizeEmail } from "@/server/auth/policy";
import { hashSessionToken, newSessionToken } from "@/server/auth/tokens";

describe("password hashing", () => {
  it("verifies the right password and rejects a wrong one", async () => {
    const stored = await hashPassword("kopi-susu-aren-1");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("kopi-susu-aren-1", stored)).toBe(true);
    expect(await verifyPassword("kopi-susu-aren-2", stored)).toBe(false);
  });

  it("salts every hash", async () => {
    expect(await hashPassword("same-password-1")).not.toBe(await hashPassword("same-password-1"));
  });

  it("rejects malformed stored values instead of throwing", async () => {
    expect(await verifyPassword("anything", "")).toBe(false);
    expect(await verifyPassword("anything", "bcrypt$x")).toBe(false);
  });

  it("enforces a minimum length", () => {
    expect(passwordProblem("short")).not.toBeNull();
    expect(passwordProblem("long-enough-pw")).toBeNull();
  });
});

describe("session tokens", () => {
  it("are random and stored only as a hash", () => {
    const token = newSessionToken();
    expect(token).not.toBe(newSessionToken());
    expect(hashSessionToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSessionToken(token)).not.toContain(token);
  });
});

describe("lockout", () => {
  const now = new Date("2026-09-26T10:00:00Z");
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
  const failures = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ succeeded: false, attemptedAt: minutesAgo(i + 1) }));

  it("locks after the maximum failures inside the window", () => {
    expect(isLockedOut(failures(LOCKOUT_MAX_FAILURES - 1), now)).toBe(false);
    expect(isLockedOut(failures(LOCKOUT_MAX_FAILURES), now)).toBe(true);
  });

  it("ignores failures older than the window", () => {
    const old = Array.from({ length: LOCKOUT_MAX_FAILURES }, () => ({ succeeded: false, attemptedAt: minutesAgo(30) }));
    expect(isLockedOut(old, now)).toBe(false);
  });

  it("resets the count after a successful login", () => {
    const attempts = [...failures(2), { succeeded: true, attemptedAt: minutesAgo(3) }, ...failures(5).map((a) => ({ ...a, attemptedAt: minutesAgo(10) }))];
    expect(isLockedOut(attempts, now)).toBe(false);
  });
});

describe("helpers", () => {
  it("normalizes emails", () => {
    expect(normalizeEmail("  Owner@Nostro.TEST ")).toBe("owner@nostro.test");
  });

  it("grants every permission to a platform admin", () => {
    expect(hasPermission({ isPlatformAdmin: true, permissions: new Set() }, "menu.write")).toBe(true);
    expect(hasPermission({ isPlatformAdmin: false, permissions: new Set(["menu.read"]) }, "menu.write")).toBe(false);
  });
});
