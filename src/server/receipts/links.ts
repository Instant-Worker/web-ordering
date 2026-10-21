import { randomBytes } from "node:crypto";
import { senderModes } from "@/server/crm/providers";

/*
 * Where a WhatsApp receipt (#402) points. A web or QR order's link is its status page, which opens on
 * any device with the order id as the key. A Counter order has no such page (R-ORD-7-02), so it gets
 * a page of its own behind a long random token, never the order number.
 */

/** 24 random bytes as base64url: 32 characters. */
export const RECEIPT_TOKEN_LENGTH = 32;

export function newReceiptToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * The public address of Servana Order for links in a message. ORDER_BASE_URL only: the CRM tick has no
 * request to take an origin from, and a link to an internal address would stop working for the guest.
 */
export function receiptBaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  const configured = env.ORDER_BASE_URL?.trim();
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  } catch {
    return null;
  }
  return configured.replace(/\/+$/, "");
}

export const statusPageLink = (base: string, merchantSlug: string, orderId: string) =>
  `${base}/order/${encodeURIComponent(merchantSlug)}/status/${encodeURIComponent(orderId)}`;

export const counterReceiptLink = (base: string, merchantSlug: string, token: string) =>
  `${base}/order/${encodeURIComponent(merchantSlug)}/struk/${encodeURIComponent(token)}`;

/** Whether a receipt can go out now: WhatsApp can send (live, or development's fake) and links can be made. */
export function whatsAppReceiptsAvailable(env: Record<string, string | undefined> = process.env): boolean {
  return senderModes(env).whatsapp !== "off" && receiptBaseUrl(env) !== null;
}
