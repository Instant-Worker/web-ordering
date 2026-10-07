import { headers } from "next/headers";
import { resolveOrderBaseUrl } from "@/server/stores/qr";

/** Where guests open Servana Order; null in production until ORDER_BASE_URL is set. */
export async function orderBaseUrl(): Promise<string | null> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return resolveOrderBaseUrl(process.env, `${proto}://${host}`);
}
