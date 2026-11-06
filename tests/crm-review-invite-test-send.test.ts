import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { REVIEW_INVITE_BODY, REVIEW_FORBIDDEN_WORDS } from "@/server/crm/review-invite";
import { reviewInviteTestBody, sendReviewInviteTest } from "@/server/crm/review-invite-test";
import { FakeMessageSender, ProviderError } from "@/server/crm/sender";
import { styleTestId } from "@/server/crm/style-test";
import { PROMO_STOP_LINE } from "@/server/crm/wa-guard";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/* "Kirim tes ke nomor uji" on the Ulasan Google card (#878): the invite as a guest gets it, to the Owner's own number. */

const T0 = new Date("2026-11-10T03:00:00Z");
const NONCE = "n0nce-abcdefghijklmnop";
const LINK = "https://g.page/r/CQx7abc/review";

describe("the test invite's text", () => {
  it("is the invite itself with the branch, its link and the stop line the pipeline adds", () => {
    const body = reviewInviteTestBody({ firstName: "Rani Putri", storeName: "Tebet", link: LINK });
    expect(body).toBe(`Halo Kak Rani, terima kasih sudah mampir ke Tebet. Kalau berkenan, boleh bantu ulas kami di Google? ${LINK}\n\n${PROMO_STOP_LINE}`);
    expect(body.split("\n\n").at(-1)).toBe(PROMO_STOP_LINE);
  });

  it("falls back to Kak when the person has no name, and offers nothing in return for a review", () => {
    expect(reviewInviteTestBody({ firstName: "", storeName: "Tebet", link: LINK })).toMatch(/^Halo Kak, /);
    for (const word of REVIEW_FORBIDDEN_WORDS) expect(REVIEW_INVITE_BODY.toLowerCase()).not.toContain(word);
  });
});

describe.skipIf(!testDatabaseUrl)("Kirim tes ke nomor uji against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  const input = (over: Partial<Parameters<typeof sendReviewInviteTest>[2]> = {}) => ({
    merchantId: menu.merchantId,
    storeName: "Tebet",
    link: LINK,
    to: "+6281234567890",
    firstName: "Rani Putri",
    nonce: NONCE,
    now: T0,
    ...over,
  });

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "tes-ulasan");
  });
  afterAll(async () => db?.destroy());

  it("sends the invite to the given number, once per click, as a transactional message", async () => {
    const sender = new FakeMessageSender({ channels: ["whatsapp"] });
    await sendReviewInviteTest(crm, sender, input());
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({ channel: "whatsapp", to: "+6281234567890", subject: null, purpose: "transactional", id: styleTestId(menu.merchantId, `review-invite:${NONCE}`) });
    expect(sender.sent[0].body).toContain(LINK);
    expect(sender.sent[0].body.endsWith(PROMO_STOP_LINE)).toBe(true);
    // Another click is another id, so the provider does not treat it as a repeat.
    expect(styleTestId(menu.merchantId, `review-invite:${NONCE}x`)).not.toBe(sender.sent[0].id);
  });

  it("refuses without a saved link or a connected WhatsApp, and spends nothing then", async () => {
    const spend = vi.fn(async () => ({ allowed: true }));
    await expect(sendReviewInviteTest(crm, new FakeMessageSender({ channels: ["whatsapp"] }), { ...input({ link: null }), spend })).rejects.toThrow("Isi dan simpan link ulasan");
    await expect(sendReviewInviteTest(crm, new FakeMessageSender({ channels: ["email"] }), { ...input(), spend })).rejects.toThrow("WhatsApp belum tersambung");
    await expect(sendReviewInviteTest(crm, null, { ...input(), spend })).rejects.toThrow("WhatsApp belum tersambung");
    await expect(sendReviewInviteTest(crm, new FakeMessageSender({ channels: ["whatsapp"] }), { ...input({ nonce: "x" }), spend })).rejects.toThrow("Muat ulang");
    expect(spend).not.toHaveBeenCalled();
  });

  it("stops at the hourly limit, and gives the test back when the provider refuses it", async () => {
    const sender = new FakeMessageSender({ channels: ["whatsapp"] });
    await expect(sendReviewInviteTest(crm, sender, { ...input(), spend: async () => ({ allowed: false }) })).rejects.toThrow("Sudah 10 tes dalam satu jam");
    expect(sender.sent).toEqual([]);
    const release = vi.fn(async () => {});
    const refusing: FakeMessageSender = new FakeMessageSender({ channels: ["whatsapp"] });
    refusing.send = async () => {
      throw new ProviderError("ditolak", false);
    };
    await expect(sendReviewInviteTest(crm, refusing, { ...input(), spend: async () => ({ allowed: true, release }) })).rejects.toThrow("WhatsApp menolak pesannya");
    expect(release).toHaveBeenCalledTimes(1);
  });
});
