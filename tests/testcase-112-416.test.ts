// @vitest-environment happy-dom
/**
 * Kasus uji untuk #416 (QA putaran 2 Studio, STU-3) — ditulis sebelum perbaikannya.
 *
 * Butir 1, 4 dan 5 sudah masuk main lewat #726 (fdfd06cb). Yang dikunci di sini adalah sisa yang masih
 * gagal di origin/main 3f37a534:
 *
 *   3. Daftar cabang menulis "Scan QR meja" untuk cabang yang makan di tempatnya hanya bisa dipesan di
 *      kasir (`store_channels.guest_ordering = false`). `dine_in_mode` di baris itu tetap `table_qr`
 *      karena cabang salinan mewarisinya (`channel-answer.ts`), jadi kolom mode saja tidak cukup:
 *      ringkasan harus mengikuti apa yang benar-benar bisa dipesan tamu.
 *   2. Riwayat penyalinan menulis jam yang berbeda untuk entri yang sama, tergantung cabang "Dari"
 *      yang sedang dipilih: 19 Okt 07.26 UTC tertulis "14.26" saat sumbernya cabang WITA dan "15.26"
 *      saat sumbernya cabang WIB.
 *   7. Layar pasang Counter menunjuk "Cabang › (nama cabang) › Perangkat & printer", padahal halaman
 *      itu dibuka dari tab "Kasir" (`StoreTabs`), dan tidak ada menu bernama "Perangkat & printer".
 *
 * Butir 6, 8 dan 9 tidak dikunci di sini; alasannya di laporan tugas 112.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { freshDatabase, seedMerchant, testDatabaseUrl } from "./crm-fixtures";

const state = vi.hoisted(() => ({ db: null as unknown, merchantId: "", permissions: ["store.read", "store.write"], allowed: null as Set<string> | null }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (url: string) => {
    throw new Error(`redirect: ${url}`);
  },
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/server/db/client", () => ({ getDb: () => state.db }));
vi.mock("@/server/auth/session", () => ({
  requireMerchant: async () => ({
    access: { merchantId: state.merchantId, membershipId: null, merchantName: "Grup QA Dua", permissions: new Set(state.permissions) },
  }),
}));
vi.mock("@/server/stores/access", () => ({ accessibleStoreIds: async () => state.allowed }));
vi.mock("@/server/auth/policy", () => ({ hasPermission: (_access: unknown, code: string) => state.permissions.includes(code) }));

const { default: StoresPage } = await import("@/app/admin/(app)/m/[merchant]/stores/page");
const { default: CopyPage } = await import("@/app/admin/(app)/m/[merchant]/stores/salin/page");

const SLUG = "grup-qa-dua";

/** The page's text with runs of whitespace collapsed, so an element split does not read as a missing space. */
const textOf = (html: string) => (new DOMParser().parseFromString(html, "text/html").body.textContent ?? "").replace(/\s+/g, " ");

/** The whole card or table row of one branch, so a claim is read where staff read it. */
const branchLine = (html: string, storeName: string) => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const row = [...doc.querySelectorAll("li,tr")].find((el) => (el.textContent ?? "").includes(storeName));
  return (row?.textContent ?? "").replace(/\s+/g, " ");
};

describe.skipIf(!testDatabaseUrl)("#416 sisa QA putaran 2 Studio", () => {
  let tebet = "";
  let kemang = "";

  beforeAll(async () => {
    const db = await freshDatabase();
    state.db = db;
    const menu = await seedMerchant(db, SLUG);
    state.merchantId = menu.merchantId;
    [tebet, kemang] = menu.storeIds;
    await db.updateTable("stores").set({ name: "Grup QA Dua Tebet" }).where("id", "=", tebet).execute();
    await db.updateTable("stores").set({ name: "Grup QA Dua Kemang", timezone: "Asia/Makassar" }).where("id", "=", kemang).execute();
    await db
      .insertInto("store_channels")
      .values([
        // Tebet: dine in from table QRs, and guests order it themselves.
        { store_id: tebet, channel: "dine_in", is_enabled: true, guest_ordering: true, dine_in_mode: "table_qr" },
        { store_id: tebet, channel: "takeaway", is_enabled: true, guest_ordering: true },
        // Kemang: dine in only at the till ("Hanya di kasir"), the mode column left at table_qr by the copy.
        { store_id: kemang, channel: "dine_in", is_enabled: true, guest_ordering: false, dine_in_mode: "table_qr" },
        { store_id: kemang, channel: "takeaway", is_enabled: true, guest_ordering: true },
      ])
      .execute();
    await db
      .insertInto("store_copies")
      .values({
        merchant_id: menu.merchantId,
        batch_id: "11111111-1111-4111-8111-111111111111",
        source_store_id: tebet,
        target_store_id: kemang,
        groups: ["hours"],
        keep_target_prices: false,
        snapshot: "{}",
        after_hash: "hash",
        changes: "[]",
        created_at: new Date("2026-10-19T07:26:00Z"),
      })
      .execute();
  });

  afterAll(async () => {
    await (state.db as { destroy: () => Promise<void> }).destroy();
  });

  const storeList = async () =>
    renderToStaticMarkup(await StoresPage({ params: Promise.resolve({ merchant: SLUG }), searchParams: Promise.resolve({}) }));

  describe("butir 3: daftar cabang berkata apa yang tamu bisa pesan", () => {
    it("writes the till QR, not a table QR, for the branch whose dine in is ordered at the till only", async () => {
      const line = branchLine(await storeList(), "Grup QA Dua Kemang");
      expect(line, line).toContain("QR di kasir");
      expect(line, line).not.toContain("Scan QR meja");
    });

    it("keeps the table QR for the branch that hands one out, so nothing else changed", async () => {
      const line = branchLine(await storeList(), "Grup QA Dua Tebet");
      expect(line, line).toContain("Scan QR meja");
    });
  });

  describe("butir 6: halaman cabang yang bukan milik akun", () => {
    /*
     * A branch manager who opens another branch gets `notFound()`, and with it the app-wide page written
     * for a guest holding an old QR code ("minta QR terbaru ke staf"). Staff read that as a QR problem.
     * Next resolves the nearest `not-found` boundary, so the fix is one beside this route.
     */
    const boundary = "src/app/admin/(app)/m/[merchant]/stores/[storeId]/not-found.tsx";

    it("answers staff with a sentence about the branches their account manages", () => {
      expect(existsSync(path.join(process.cwd(), boundary)), boundary).toBe(true);
      const source = readFileSync(path.join(process.cwd(), boundary), "utf8");
      expect(source).toContain("hanya mengelola cabang tertentu");
      expect(source).not.toContain("minta QR terbaru ke staf");
    });
  });

  describe("butir 2: satu jam untuk satu entri riwayat", () => {
    /** The clock the history prints for the single copy above, with this store as the "Dari". */
    const historyClock = async (sourceStoreId: string) => {
      const html = renderToStaticMarkup(
        await CopyPage({ params: Promise.resolve({ merchant: SLUG }), searchParams: Promise.resolve({ dari: sourceStoreId }) }),
      );
      const text = textOf(html);
      const start = text.indexOf("Riwayat penyalinan");
      expect(start, text).toBeGreaterThan(-1);
      const clock = /\d{1,2}\.\d{2}/.exec(text.slice(start));
      expect(clock, text.slice(start, start + 200)).not.toBeNull();
      return clock![0];
    };

    it("prints the same clock whichever branch the page is opened from", async () => {
      expect(await historyClock(tebet)).toBe(await historyClock(kemang));
    });

    it("keeps the entry and its undo, so the fix only changed the clock", async () => {
      const html = renderToStaticMarkup(await CopyPage({ params: Promise.resolve({ merchant: SLUG }), searchParams: Promise.resolve({ dari: tebet }) }));
      expect(textOf(html)).toContain("Riwayat penyalinan");
      expect(html).toContain("Batalkan penyalinan");
    });
  });
});
