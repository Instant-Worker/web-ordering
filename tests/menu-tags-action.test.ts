import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The three-labels-per-dish cap lives in setDishTags only; the database has no guard for it (adding
 * one needs a migration). These tests keep it that way: the Studio action reaches the cap check, and
 * no other code writes dish_tags.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/auth/session", () => ({
  requireMerchant: vi.fn(async () => ({
    access: { merchantId: "6f1c2b0e-8a43-4c55-9d7e-2b6f0f7a9d10", membershipId: null, permissions: new Set(["menu.write"]) },
  })),
}));
// The cap is checked before any query: a database that throws on first use proves nothing was written,
// because that error is not a TagError and the action would rethrow it.
const touched = vi.fn();
const refusingDb = new Proxy(
  {},
  {
    get(_target, property) {
      touched(property);
      throw new Error("the label cap must be checked before the database is touched");
    },
  },
);
vi.mock("@/server/db/client", () => ({ getDb: () => refusingDb }));
vi.mock("@/server/telemetry/staff", () => ({ trackStaffAction: vi.fn(), trackStaffActionDenied: vi.fn(), trackStaffActionRejected: vi.fn() }));

const { saveDishTagsAction } = await import("@/app/admin/(app)/m/[merchant]/menu/tags/actions");
const { TAGS_PER_DISH_MAX } = await import("@/server/menu/tags");

const DISH = "0b7f5f43-6f2a-4a8e-9d1e-3c2b1a0f9e88";
const LABELS = [
  "1a2b3c4d-0000-4000-8000-000000000001",
  "1a2b3c4d-0000-4000-8000-000000000002",
  "1a2b3c4d-0000-4000-8000-000000000003",
  "1a2b3c4d-0000-4000-8000-000000000004",
];

describe("dish label cap in the Studio action", () => {
  beforeEach(() => touched.mockClear());

  it("refuses a fourth label on a dish before writing anything", async () => {
    expect(TAGS_PER_DISH_MAX).toBe(3);
    const form = new FormData();
    for (const id of LABELS) form.append("tagIds", id);
    const result = await saveDishTagsAction("nostro", DISH, {}, form);
    expect(result).toEqual({ error: "Paling banyak 3 label per item, supaya semuanya tampil di kartu menu." });
    expect(touched).not.toHaveBeenCalled();
  });
});

describe("dish_tags writers", () => {
  it("are only setDishTags, so the cap there covers every write", async () => {
    const root = path.join(process.cwd(), "src");
    const writers: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name) && !full.endsWith(path.join("server", "db", "types.ts"))) {
          const text = await readFile(full, "utf8");
          if (/insertInto\(\s*["']dish_tags["']|INSERT\s+INTO\s+dish_tags|updateTable\(\s*["']dish_tags["']|UPDATE\s+dish_tags/i.test(text)) {
            writers.push(path.relative(root, full));
          }
        }
      }
    };
    await walk(root);
    expect(writers).toEqual([path.join("server", "menu", "tags.ts")]);
  });
});
