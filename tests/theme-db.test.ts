import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { THEME_TEMPLATES } from "@/lib/brand/themes";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const brandModule = await import("@/server/brand/brand");
const theme = await import("@/server/brand/theme");
const { loadOrderPage } = await import("@/server/order/menu");

/**
 * Theme draft, publish and revert (U14, ORD2-10) against PostgreSQL. Nostro comes from the dev seed with no
 * brand row, the oldest shape a merchant can have: the theme code must not touch what its guests see.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const NOSTRO = "4e0d0000-0000-4000-8000-000000000001";
const owner = { merchantId: NOSTRO, membershipId: null };
const DAY = 86_400_000;

describe.skipIf(!testDatabaseUrl)("brand theme against PostgreSQL", () => {
  let db: Kysely<DB>;
  let extra = "";
  const input = (overrides: Record<string, string> = {}) =>
    brandModule.parseBrandInput({ primaryColor: "#1f5c4b", secondaryColor: "#211c18", accentColor: "#d89245", displayFont: "classic", ...overrides });
  const guestLook = async () => {
    const page = await loadOrderPage(db, "nostro-cafe", { kind: "chosen", storeCode: "TBT" });
    return JSON.stringify({ theme: page!.tenant.theme, brand: page!.tenant.brand });
  };
  const row = () => db.selectFrom("merchant_brand").selectAll().where("merchant_id", "=", NOSTRO).executeTakeFirstOrThrow();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    extra = await brandModule.createBrand(db, owner, "Nostro Bakery");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("refuses a brand never saved, so its older colours are not replaced by defaults", async () => {
    expect(await theme.getThemeEditor(db, owner, null)).toBeNull();
    await expect(theme.applyTemplate(db, owner, null, "kafe", "struktur-font", 0)).rejects.toThrow(/Simpan brand dulu/);
    await expect(theme.saveThemeDraft(db, owner, null, { templateKey: "kafe", colors: { primary: "#1f5c4b", secondary: "#211c18", accent: "#d89245" }, displayFont: "warm" }, 0)).rejects.toThrow(/Simpan brand dulu/);
  });

  it("reads every existing brand as kustom, and an unknown key as kustom", async () => {
    const version = await brandModule.saveBrand(db, owner, input(), 0);
    const state = await theme.getThemeEditor(db, owner, null);
    expect(state).toMatchObject({ version, draft: null, updateAvailable: false, canRevertUntil: null });
    expect(state?.live.templateKey).toBe("kustom");
    await db.updateTable("merchant_brand").set({ theme_key: "tidak_ada" }).where("merchant_id", "=", NOSTRO).execute();
    expect((await theme.getThemeEditor(db, owner, null))?.live.templateKey).toBe("kustom");
    await db.updateTable("merchant_brand").set({ theme_key: "kustom" }).where("merchant_id", "=", NOSTRO).execute();
  });

  it("applies into a draft only: guests see the same page and the colours are untouched", async () => {
    const before = await guestLook();
    const { version } = await row();
    const result = await theme.applyTemplate(db, owner, null, "restoran", "struktur-font", version);
    expect(result.issues).toEqual(expect.any(Array));
    const stored = await row();
    expect(stored.theme_key).toBe("kustom");
    expect(stored.primary_color).toBe("#1f5c4b");
    expect(stored.theme_draft).toMatchObject({ templateKey: "restoran", displayFont: "classic" });
    expect(await guestLook()).toBe(before);
  });

  it("publishes in one step: live columns change, the version rises, the draft is gone, the change is audited", async () => {
    const { version } = await row();
    await expect(theme.publishTheme(db, owner, null, version + 5)).rejects.toThrow(/diubah orang lain/);
    const next = await theme.publishTheme(db, owner, null, version);
    expect(next).toBe(version + 1);
    const stored = await row();
    expect(stored).toMatchObject({ theme_key: "restoran", theme_draft: null, version: next, primary_color: "#1f5c4b", display_font: "classic" });
    const audits = await db.selectFrom("settings_audit_log").select("new_value").where("table_name", "=", "merchant_brand").where("record_id", "=", NOSTRO).execute();
    expect(audits.some((a) => JSON.stringify(a.new_value).includes("restoran"))).toBe(true);
    await expect(theme.publishTheme(db, owner, null, next)).rejects.toThrow(/Tidak ada draf/);
  });

  it("applying with colours takes the template's suggestion into the draft only", async () => {
    const { version } = await row();
    await theme.applyTemplate(db, owner, null, "warung", "struktur-font-warna", version);
    expect((await row()).primary_color).toBe("#1f5c4b");
    expect((await row()).theme_draft).toMatchObject({ colors: { primary: "#b3361c" } });
    await theme.discardThemeDraft(db, owner, null);
    expect((await row()).theme_draft).toBeNull();
  });

  it("moves to kustom when a structure token changes after choosing a template", async () => {
    const { version } = await row();
    const result = await theme.saveThemeDraft(db, owner, null, { templateKey: "kafe", colors: { primary: "#1f5c4b", secondary: "#211c18", accent: "#d89245" }, displayFont: "warm", overrides: { radius: 10 } }, version);
    expect(result.issues).toEqual(expect.any(Array));
    expect((await row()).theme_draft).toMatchObject({ templateKey: "kustom", overrides: { radius: 10, cardLayout: "daftar" } });
  });

  it("saves a draft whose colour no text reads on exactly as chosen, with a warning and a suggestion", async () => {
    const { version } = await row();
    const result = await theme.saveThemeDraft(db, owner, null, { templateKey: "kafe", colors: { primary: "#777777", secondary: "#211c18", accent: "#d89245" }, displayFont: "warm" }, version);
    expect(result.issues.find((i) => i.severity === "warning")?.suggestion).toMatch(/^#/);
    expect((await row()).theme_draft).toMatchObject({ colors: { primary: "#777777" } });
    await theme.discardThemeDraft(db, owner, null);
  });

  it("refuses to publish a draft made before the brand changed", async () => {
    const { version } = await row();
    await theme.applyTemplate(db, owner, null, "kafe", "struktur-font", version);
    const moved = await brandModule.saveBrand(db, owner, input({ primaryColor: "#2a6a55" }), version);
    await expect(theme.publishTheme(db, owner, null, moved)).rejects.toThrow(/berubah sejak draf/);
  });

  it("reverts to the state before the template within 30 days, and not after", async () => {
    const { version } = await row();
    const now = new Date();
    await theme.applyTemplate(db, owner, null, "warung", "struktur-font", version, now);
    const editor = await theme.getThemeEditor(db, owner, null, now);
    expect(editor?.canRevertUntil).not.toBeNull();
    await theme.revertTheme(db, owner, null, version, now);
    expect((await row()).theme_draft).toMatchObject({ templateKey: "restoran" });
    expect((await row()).theme_key).toBe("restoran");
    await expect(theme.revertTheme(db, owner, null, version, new Date(now.getTime() + 31 * DAY))).rejects.toThrow(/Tidak ada tampilan sebelumnya/);
    expect((await theme.getThemeEditor(db, owner, null, new Date(now.getTime() + 31 * DAY)))?.canRevertUntil).toBeNull();
    // The expired copy is dropped by the next save.
    await theme.saveThemeDraft(db, owner, null, editor!.live, version, new Date(now.getTime() + 31 * DAY));
    expect((await row()).theme_previous).toBeNull();
  });

  it("offers an update when the template has a newer version, and changes nothing by itself", async () => {
    // The column must stay >= 1, so the newer version is simulated in code: the template is bumped to 2.
    const restoran = THEME_TEMPLATES.find((t) => t.key === "restoran")!;
    expect((await theme.getThemeEditor(db, owner, null))?.updateAvailable).toBe(false);
    restoran.version = 2;
    try {
      const state = await theme.getThemeEditor(db, owner, null);
      expect(state?.updateAvailable).toBe(true);
      expect(state?.live.templateKey).toBe("restoran");
      expect((await row()).theme_template_version).toBe(1);
    } finally {
      restoran.version = 1;
    }
  });

  it("does not let another merchant read or write a brand's theme", async () => {
    const stranger = { merchantId: "4e0d0000-0000-4000-8000-0000000000ff", membershipId: null };
    expect(await theme.getThemeEditor(db, stranger, extra)).toBeNull();
    await expect(theme.applyTemplate(db, stranger, extra, "kafe", "struktur-font", 1)).rejects.toThrow(/tidak ditemukan/);
    await expect(theme.discardThemeDraft(db, stranger, extra)).rejects.toThrow(/tidak ditemukan/);
  });

  it("works on another brand of the same merchant", async () => {
    const state = await theme.getThemeEditor(db, owner, extra);
    expect(state?.live.templateKey).toBe("kustom");
    const result = await theme.applyTemplate(db, owner, extra, "kafe", "struktur-font", state?.version ?? 1);
    expect(result.issues).toEqual(expect.any(Array));
    expect(await theme.publishTheme(db, owner, extra, state?.version ?? 1)).toBe((state?.version ?? 1) + 1);
    expect((await row()).theme_key).toBe("restoran");
  });

  it("the database refuses a non-object theme and one that is too large", async () => {
    await expect(db.updateTable("merchant_brand").set({ theme_overrides: JSON.stringify([1]) }).where("merchant_id", "=", NOSTRO).execute()).rejects.toThrow();
    await expect(db.updateTable("merchant_brand").set({ theme_draft: JSON.stringify(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`kunci${i}`, i]))) }).where("merchant_id", "=", NOSTRO).execute()).rejects.toThrow();
    await expect(db.updateTable("merchant_brand").set({ theme_key: "Bad Key" }).where("merchant_id", "=", NOSTRO).execute()).rejects.toThrow();
  });
});
