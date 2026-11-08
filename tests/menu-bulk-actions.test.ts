import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));

let permissions = new Set(["menu.write", "menu.price", "menu.availability"]);
vi.mock("@/server/auth/session", () => ({
  requireMerchant: vi.fn(async () => ({ user: { userId: "u1" }, access: { merchantId: "6f1c2b0e-8a43-4c55-9d7e-2b6f0f7a9d10", membershipId: "m1", roleName: "Owner", permissions } })),
}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));

const track = { action: vi.fn(), denied: vi.fn(), rejected: vi.fn(), server: vi.fn() };
vi.mock("@/server/telemetry/staff", () => ({
  staffActor: () => ({ distinctId: "u1", merchantId: "x" }),
  trackStaffAction: (...args: unknown[]) => track.action(...args),
  trackStaffActionDenied: (...args: unknown[]) => track.denied(...args),
  trackStaffActionRejected: (...args: unknown[]) => track.rejected(...args),
}));
vi.mock("@/server/telemetry/posthog", () => ({ trackServer: (...args: unknown[]) => track.server(...args) }));

const service = { previewBulk: vi.fn(), applyBulk: vi.fn(), undoBulkBatch: vi.fn(), discardAiSuggestion: vi.fn(), parsePaste: vi.fn() };
vi.mock("@/server/menu/bulk/service", () => ({ previewBulk: (...a: unknown[]) => service.previewBulk(...a), applyBulk: (...a: unknown[]) => service.applyBulk(...a) }));
vi.mock("@/server/menu/bulk/undo", () => ({ undoBulkBatch: (...a: unknown[]) => service.undoBulkBatch(...a) }));
vi.mock("@/server/menu/bulk/suggestions", () => ({ discardAiSuggestion: (...a: unknown[]) => service.discardAiSuggestion(...a) }));
vi.mock("@/server/menu/bulk/suggestion-review", () => ({ openAiSuggestion: vi.fn() }));
vi.mock("@/server/menu/bulk/paste", () => ({ parsePaste: (...a: unknown[]) => service.parsePaste(...a) }));
vi.mock("@/server/menu/bulk/price-rule", () => ({ buildPriceRuleOps: vi.fn(), buildSoldOutOps: vi.fn(), buildMoveCategoryOps: vi.fn(), buildCopyToStoreOps: vi.fn() }));

const { MenuError } = await import("@/server/menu/service");
const actions = await import("@/app/admin/(app)/m/[merchant]/menu/bulk/actions");

const DISH = "0b7f5f43-6f2a-4a8e-9d1e-3c2b1a0f9e88";
const ops = [{ rowRef: "1", dishId: DISH, dish: { basePrice: 9000 } }];

describe("bulk menu actions", () => {
  beforeEach(() => {
    permissions = new Set(["menu.write", "menu.price", "menu.availability"]);
    for (const fn of [...Object.values(track), ...Object.values(service), revalidatePath]) fn.mockReset();
  });

  it("refuses a role with none of the menu edit permissions, tracks the denial, and calls no service", async () => {
    permissions = new Set(["menu.read"]);
    expect(await actions.previewBulkAction("nostro", "table", ops)).toEqual({ ok: false, error: "Akun Anda tidak punya izin untuk perubahan ini." });
    expect(track.denied).toHaveBeenCalledWith("menu_bulk_previewed", expect.anything());
    expect(service.previewBulk).not.toHaveBeenCalled();
    expect((await actions.applyBulkAction("nostro", { source: "table", ops, expected: [], previewHash: "h", idempotencyKey: "k" })).ok).toBe(false);
    expect(service.applyBulk).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("hands the merchant of the session and the role's permissions to the service, never anything from the request", async () => {
    service.previewBulk.mockResolvedValue({ hash: "h", rows: [], summary: {} });
    const result = await actions.previewBulkAction("nostro", "table", [{ ...ops[0], merchantId: "someone-else" }]);
    expect(result.ok).toBe(true);
    const [, actor, context] = service.previewBulk.mock.calls[0];
    expect(actor).toEqual({ merchantId: "6f1c2b0e-8a43-4c55-9d7e-2b6f0f7a9d10", membershipId: "m1" });
    expect(context.permissions).toBe(permissions);
    expect(track.action).toHaveBeenCalledWith("studio", "menu_bulk_previewed", expect.anything());
  });

  it("answers a refusal of the service with its message and records why, without throwing", async () => {
    service.applyBulk.mockRejectedValue(new MenuError("Perubahan berbeda dari yang ditinjau. Tinjau perubahan lagi."));
    const result = await actions.applyBulkAction("nostro", { source: "table", ops, expected: [], previewHash: "h", idempotencyKey: "k" });
    expect(result).toEqual({ ok: false, error: "Perubahan berbeda dari yang ditinjau. Tinjau perubahan lagi." });
    expect(track.rejected).toHaveBeenCalledWith("menu_bulk_applied", expect.anything(), "rule");
    expect(track.action).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("tracks and refreshes the menu pages after a save, and sends counts only", async () => {
    service.applyBulk.mockResolvedValue({ batchId: "b", applied: 2, conflicts: [], skipped: 0, alreadyApplied: false });
    const expected = [{ rowRef: "1", changes: [{ field: "basePrice", before: 1 }, { field: "storePrice", storeId: "s1", channel: "dine_in", before: 2 }] }] as never;
    expect((await actions.applyBulkAction("nostro", { source: "paste", ops, expected, previewHash: "h", idempotencyKey: "k" })).ok).toBe(true);
    expect(track.action).toHaveBeenCalledWith("studio", "menu_bulk_applied", expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith("/admin/m/nostro/menu", "layout");
    expect(track.server).toHaveBeenCalledWith("studio.menu_bulk_summary", { merchant_id: "6f1c2b0e-8a43-4c55-9d7e-2b6f0f7a9d10", source: "paste", row_count: 2, change_count: 2, field_count: 2, store_count: 1 }, expect.anything());
    expect(JSON.stringify(track.server.mock.calls)).not.toContain("9000");
  });

  it("does not count a repeated apply twice", async () => {
    service.applyBulk.mockResolvedValue({ batchId: "b", applied: 2, conflicts: [], skipped: 0, alreadyApplied: true });
    await actions.applyBulkAction("nostro", { source: "table", ops, expected: [], previewHash: "h", idempotencyKey: "k" });
    expect(track.server).not.toHaveBeenCalled();
  });

  it("undoes and discards through their services with a tracked action each", async () => {
    service.undoBulkBatch.mockResolvedValue({ batchId: "u", undoneRows: 1, skippedRows: [], alreadyApplied: false });
    expect((await actions.undoBulkBatchAction("nostro", DISH, "key")).ok).toBe(true);
    expect(track.action).toHaveBeenCalledWith("studio", "menu_bulk_undone", expect.anything());
    service.discardAiSuggestion.mockResolvedValue(undefined);
    expect((await actions.discardAiSuggestionAction("nostro", DISH)).ok).toBe(true);
    expect(track.action).toHaveBeenCalledWith("studio", "menu_ai_suggestion_discarded", expect.anything());
    service.discardAiSuggestion.mockRejectedValue(new MenuError("Saran AI tidak ditemukan atau sudah diputuskan."));
    expect(await actions.discardAiSuggestionAction("nostro", DISH)).toEqual({ ok: false, error: "Saran AI tidak ditemukan atau sudah diputuskan." });
  });

  it("lets pasting and the bulk bar read without tracking a save", async () => {
    service.parsePaste.mockResolvedValue({ mapping: [], ops: [], rows: [], warnings: [] });
    expect((await actions.pasteBulkAction("nostro", "id\tHarga")).ok).toBe(true);
    expect(track.action).not.toHaveBeenCalled();
  });
});
