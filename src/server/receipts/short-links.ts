import { randomInt } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { counterReceiptLink, statusPageLink } from "./links";

/*
 * Short links for WhatsApp receipts (#690, ADR-085): /order/<slug>/s/<code> redirects to the page the
 * struk opened before, the order's status page or a receipt's token page. That page's address is the
 * secret, so the code is as hard to reach: 12 base62 characters from the CSPRNG (about 71 bits), and
 * guesses are limited per address on the route (`short_link_miss_ip`).
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const SHORT_CODE_LENGTH = 12;
export const SHORT_CODE = /^[A-Za-z0-9]{12}$/;

/** `randomInt` draws without modulo bias. */
export function newShortCode(): string {
  let code = "";
  for (let i = 0; i < SHORT_CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

export interface ShortLinkTarget {
  merchantId: string;
  storeId: string;
  orderId: string;
  /** The receipt row whose token page it opens; none for the order's status page. */
  receiptId?: string | null;
}

/**
 * The code for one target, made once: the same order (or receipt row) always gets the same code, so a
 * message built again carries the same link. Two callers racing insert once; the loser reads the row.
 */
export async function shortCodeFor(db: Kysely<DB>, target: ShortLinkTarget): Promise<string> {
  const receiptId = target.receiptId ?? null;
  const existing = () =>
    db
      .selectFrom("short_links")
      .select("code")
      .where("merchant_id", "=", target.merchantId)
      .where("store_id", "=", target.storeId)
      .where("order_id", "=", target.orderId)
      .where("receipt_id", receiptId === null ? "is" : "=", receiptId)
      .executeTakeFirst();
  // A second try only matters if a fresh code met an existing one (1 in 2^71).
  for (let attempt = 0; attempt < 3; attempt++) {
    const found = await existing();
    if (found) return found.code;
    await db
      .insertInto("short_links")
      .values({ code: newShortCode(), merchant_id: target.merchantId, store_id: target.storeId, order_id: target.orderId, receipt_id: receiptId })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
  const found = await existing();
  if (!found) throw new Error("short link could not be made");
  return found.code;
}

/**
 * Where a code of this merchant leads, as a path on this host, or null for a code that is malformed,
 * unknown, another merchant's, or whose order is gone. The caller answers every null the same way.
 */
export async function resolveShortLink(db: Kysely<DB>, merchantSlug: string, code: string): Promise<string | null> {
  if (!SHORT_CODE.test(code)) return null;
  const row = await db
    .selectFrom("short_links as l")
    .innerJoin("merchants as m", "m.id", "l.merchant_id")
    .innerJoin("orders as o", (join) => join.onRef("o.id", "=", "l.order_id").onRef("o.merchant_id", "=", "l.merchant_id").onRef("o.store_id", "=", "l.store_id"))
    .leftJoin("order_receipts as r", (join) => join.onRef("r.id", "=", "l.receipt_id").onRef("r.merchant_id", "=", "l.merchant_id").onRef("r.order_id", "=", "l.order_id"))
    .select(["l.order_id", "l.receipt_id", "r.token"])
    .where("l.code", "=", code)
    .where("m.slug", "=", merchantSlug)
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  if (!row) return null;
  // A path, not an address: the redirect keeps the guest on the host they opened.
  if (row.receipt_id === null) return statusPageLink("", merchantSlug, row.order_id);
  return row.token ? counterReceiptLink("", merchantSlug, row.token) : null;
}
