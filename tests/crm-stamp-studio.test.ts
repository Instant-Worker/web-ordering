import { createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { PROGRAM_DEFAULTS, saveProgram } from "@/server/crm/program";
import { liveStampCounts } from "@/server/crm/stamps";
import { ListLoyaltyCells, ListLoyaltyHead, PanelLoyaltyFacts, StampProgress } from "@/app/admin/(app)/m/[merchant]/crm/_ui/LoyaltyFacts";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * The Studio customer list, its side panel and the customer page show a stamp programme's live stamps,
 * the number the guest card draws, and no levels (#574 review 5594790386, minors 3 and 4). Rendered from
 * what the database returns, not read from the page source.
 */

const day = 86_400_000;
const T0 = new Date("2026-10-05T04:00:00Z");
const at = (days: number) => new Date(T0.getTime() + days * day);
const html = (...nodes: Parameters<typeof h>[]) => renderToStaticMarkup(h(Fragment, null, ...nodes.map((n) => h(...n))));
const table = (head: string, row: string) => `<table><thead><tr>${head}</tr></thead><tbody><tr>${row}</tr></tbody></table>`;

describe("stamp counts and levels on Studio's customer screens, rendered", () => {
  it("shows the column header and the level column by mode", () => {
    expect(renderToStaticMarkup(h(ListLoyaltyHead, { stampMode: true }))).toBe('<th scope="col" class="crm-num">Stempel</th>');
    // Points mode keeps Level and Poin (reverse case).
    expect(renderToStaticMarkup(h(ListLoyaltyHead, { stampMode: false }))).toBe('<th scope="col">Level</th><th scope="col" class="crm-num">Poin</th>');
  });

  describe.skipIf(!testDatabaseUrl)("against PostgreSQL", () => {
    let db: Kysely<DB>;
    let crm: CrmDb;

    beforeAll(async () => {
      db = await freshDatabase();
      crm = crmDb(db);
    });

    afterAll(async () => {
      await db?.destroy();
    });

    it("draws the live stamps, not the cached balance, in the list, the panel and the customer page", async () => {
      const menu = await seedMerchant(db, "studio-stempel-hidup");
      await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, mode: "stamps", stampsPerCard: 3, stampRewardDishId: menu.dishes["Kopi Susu"].id }, {
        dishes: new Map(Object.entries(menu.dishes).map(([name, dish]) => [dish.id, name])),
      });
      const phone = "081299981234";
      // Two stamps that pass their date after 12 months, unswept, and one live stamp.
      let customerId = "";
      for (const when of [at(0), at(1), at(380)]) {
        customerId = (await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: when }), when, { rewardOnSale: ALWAYS_ON_SALE })).customerId!;
      }
      const cached = Number((await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", customerId).executeTakeFirstOrThrow()).points_balance);
      expect(cached).toBe(3);

      const counts = await liveStampCounts(crm, menu.merchantId, [customerId], at(381));
      const count = counts.get(customerId) ?? 0;
      expect(count).toBe(1);

      const row = renderToStaticMarkup(h(ListLoyaltyCells, { stampMode: true, tierName: "Silver", tierColor: "#999", count }));
      expect(row).toBe('<td class="crm-num">1</td>');
      expect(table(renderToStaticMarkup(h(ListLoyaltyHead, { stampMode: true })), row)).not.toContain("Level");

      const panel = renderToStaticMarkup(h(PanelLoyaltyFacts, { stampMode: true, tier: { name: "Silver", color: "#999" }, count }));
      expect(panel).toContain("<dt>Stempel</dt><dd>1</dd>");
      expect(panel).not.toContain("Silver");
      expect(panel).not.toContain("Level");

      expect(html([StampProgress, { live: count, perCard: 3 }])).toBe("<strong>Stempel 1 dari 3</strong>");
    });

    it("keeps the level and the points balance in points mode (reverse case)", () => {
      const row = renderToStaticMarkup(h(ListLoyaltyCells, { stampMode: false, tierName: "Silver", tierColor: "#999", count: 1_250 }));
      expect(row).toContain("Silver");
      expect(row).toContain('<td class="crm-num">1.250</td>');
      const panel = renderToStaticMarkup(h(PanelLoyaltyFacts, { stampMode: false, tier: null, count: 40 }));
      expect(panel).toContain("<dt>Level</dt><dd>Belum ada</dd>");
      expect(panel).toContain("<dt>Poin</dt><dd>40</dd>");
    });

    it("counts nobody's stamps but the merchant's own customers", async () => {
      const other = await seedMerchant(db, "studio-stempel-lain");
      const counts = await liveStampCounts(crm, other.merchantId, ["00000000-0000-4000-8000-000000000001"], at(381));
      expect(counts.size).toBe(0);
    });
  });
});
