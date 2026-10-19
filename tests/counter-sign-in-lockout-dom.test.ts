// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CounterApiError } from "@/lib/counter/api";

/*
 * Counter sign-in after too many failed tries (#381). The server answers 401 with
 * `details.reason: "locked"` and says how long to wait (`src/server/counter/auth.ts`); the screen must
 * show that, not "Email atau kata sandi salah.", or a locked cashier keeps retrying the right password.
 */

const signIn = vi.fn();
vi.mock("@/components/counter/CounterProvider", () => ({ useCounter: () => ({ signIn }) }));
const { SignInScreen } = await import("@/components/counter/Gates");
const { LOCKOUT_MESSAGE } = await import("@/server/auth/policy");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the Counter sign-in error", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    signIn.mockReset();
  });

  async function failWith(error: Error) {
    signIn.mockRejectedValueOnce(error);
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(SignInScreen)));
    const type = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const [email, password] = [...host.querySelectorAll("input")];
    act(() => {
      type(email, "rina@nostro.test");
      type(password, "kata-sandi");
    });
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    return host.querySelector('[role="alert"]')?.textContent;
  }

  it("shows the server's lockout message as sent", async () => {
    const locked = new CounterApiError("unauthorized", LOCKOUT_MESSAGE, 401, { reason: "locked" });
    expect(await failWith(locked)).toBe(LOCKOUT_MESSAGE);
    expect(signIn).toHaveBeenCalledWith("rina@nostro.test", "kata-sandi");
  });

  it("keeps one answer for a wrong email or password", async () => {
    const wrong = new CounterApiError("unauthorized", "Email atau password salah.", 401, { reason: "invalid" });
    expect(await failWith(wrong)).toBe("Email atau kata sandi salah.");
  });

  // Only an answer the server marks as wrong credentials becomes "Email atau kata sandi salah." (review 5568918238 of #384).
  it("shows any other refusal as the server words it, never as a wrong password", async () => {
    const other = new CounterApiError("unauthorized", "Sesi perangkat berakhir. Pasangkan lagi.", 401, undefined);
    expect(await failWith(other)).toBe("Sesi perangkat berakhir. Pasangkan lagi.");
  });

  // The window rolls (auth/policy.ts), so no fixed wait is promised; Studio and Counter say the same.
  it("promises no fixed wait in the lockout sentence", () => {
    expect(LOCKOUT_MESSAGE).toBe("Terlalu banyak percobaan gagal. Tunggu beberapa menit, lalu coba lagi.");
    expect(LOCKOUT_MESSAGE).not.toMatch(/\d/);
  });

  it("shows a rate limit from this network as the server words it", async () => {
    const limited = new CounterApiError("rate_limited", "Terlalu banyak percobaan masuk dari jaringan ini. Coba lagi dalam 15 menit.", 429, undefined);
    expect(await failWith(limited)).toBe("Terlalu banyak percobaan masuk dari jaringan ini. Coba lagi dalam 15 menit.");
  });
});
