import { describe, expect, it } from "vitest";
import { FIELD_BY_KEY, crossCheck, parseSetting, SETTING_KEYS, type SettingValues } from "@/server/settings/fields";

const base = (over: Partial<SettingValues>) => ({ allow_guest: true, require_otp: false, require_email: false, require_name: false, require_phone: false, show_name: true, show_phone: true, ...over }) as SettingValues;

describe("name and phone shown at checkout (ORD2-20)", () => {
  it("has a switch for each field, next to its 'Wajib isi'", () => {
    for (const key of ["show_name", "show_phone"] as const) {
      expect(SETTING_KEYS).toContain(key);
      expect(parseSetting(FIELD_BY_KEY.get(key)!, "false")).toEqual({ ok: true, value: false });
    }
  });

  it("refuses a hidden field that is also required", () => {
    expect(crossCheck(base({ show_name: false, require_name: true }))).toMatch(/Nama disembunyikan/);
    expect(crossCheck(base({ show_phone: false, require_phone: true }))).toMatch(/Nomor HP disembunyikan/);
  });

  it("accepts the three states of each field", () => {
    expect(crossCheck(base({ show_name: false }))).toBeNull();
    expect(crossCheck(base({}))).toBeNull();
    expect(crossCheck(base({ show_name: true, require_name: true }))).toBeNull();
  });
});

describe("OTP message", () => {
  it("names the switch that shows the phone field first", () => {
    expect(crossCheck(base({ require_otp: true, require_phone: false }))).toMatch(/Tanyakan nomor HP di checkout/);
  });
});
