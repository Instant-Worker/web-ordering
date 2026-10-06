import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionField, ActionStateContext } from "@/components/admin/ActionForm";
import { PREORDER_KITCHEN_MAX, PREORDER_LEAD_MAX, PREORDER_MAX_DAYS, parsePreorderForm } from "@/server/order/preorder";

// Studio's pre-order form (ADR-043): every number has a range, and a refusal names its field.
const FORM = { preorderEnabled: "on", preorderMaxDays: "2", preorderSlot: "30", preorderLead: "45", preorderKitchen: "20" };
const parse = (overrides: Record<string, string | null> = {}) => {
  const values: Record<string, string | null> = { ...FORM, ...overrides };
  return parsePreorderForm((name) => values[name] ?? null);
};

describe("parsePreorderForm", () => {
  it("reads a valid form", () => {
    expect(parse()).toEqual({ ok: true, settings: { enabled: true, maxDaysAhead: 2, slotMinutes: 30, leadMinutes: 45, kitchenMinutes: 20 } });
    expect(parse({ preorderEnabled: null })).toMatchObject({ ok: true, settings: { enabled: false } });
    // The ends of every range are allowed.
    expect(parse({ preorderMaxDays: String(PREORDER_MAX_DAYS), preorderLead: String(PREORDER_LEAD_MAX), preorderKitchen: "0" })).toMatchObject({ ok: true });
  });

  it.each([
    ["preorderMaxDays", String(PREORDER_MAX_DAYS + 1), `Maksimal hari ke depan diisi angka bulat 0 sampai ${PREORDER_MAX_DAYS} hari.`],
    ["preorderLead", String(PREORDER_LEAD_MAX + 1), `Waktu siap minimal diisi angka bulat 0 sampai ${PREORDER_LEAD_MAX} menit.`],
    ["preorderKitchen", String(PREORDER_KITCHEN_MAX + 1), `Kirim ke dapur diisi angka bulat 0 sampai ${PREORDER_KITCHEN_MAX} menit.`],
    ["preorderKitchen", "-5", `Kirim ke dapur diisi angka bulat 0 sampai ${PREORDER_KITCHEN_MAX} menit.`],
    ["preorderLead", "1.5", `Waktu siap minimal diisi angka bulat 0 sampai ${PREORDER_LEAD_MAX} menit.`],
    ["preorderMaxDays", "", `Maksimal hari ke depan diisi angka bulat 0 sampai ${PREORDER_MAX_DAYS} hari.`],
  ])("refuses %s = %j with a message that names its range", (field, value, message) => {
    expect(parse({ [field]: value })).toEqual({ ok: false, field, message });
  });

  it("refuses a slot interval other than the three offered", () => {
    expect(parse({ preorderSlot: "20" })).toEqual({ ok: false, field: "preorderSlot", message: "Jarak slot pilih 15, 30 atau 60 menit." });
  });
});

describe("ActionField", () => {
  const field = (state: { error?: string; field?: string }) =>
    renderToStaticMarkup(
      createElement(
        ActionStateContext.Provider,
        { value: state },
        createElement(ActionField, { name: "preorderLead", label: "Waktu siap minimal (menit)", hint: "0 sampai 1440 menit", type: "number", min: 0, max: 1440 }),
      ),
    );

  it("always shows the range under the input", () => {
    const html = field({});
    expect(html).toContain("0 sampai 1440 menit");
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("admin-field-error");
  });

  it("shows the action's error on its own field and marks the input invalid", () => {
    const html = field({ error: "Waktu siap minimal diisi angka bulat 0 sampai 1440 menit.", field: "preorderLead" });
    expect(html).toContain('aria-invalid="true"');
    expect(html).toMatch(/<small id="([^"]+)" class="admin-field-error">Waktu siap minimal diisi/);
    const errorId = html.match(/<small id="([^"]+)" class="admin-field-error">/)![1];
    expect(html).toMatch(new RegExp(`aria-describedby="${errorId} `));
  });

  it("leaves another field's error alone", () => {
    const html = field({ error: "Kirim ke dapur diisi angka bulat 0 sampai 240 menit.", field: "preorderKitchen" });
    expect(html).not.toContain("aria-invalid");
    expect(html).not.toContain("Kirim ke dapur");
  });
});
