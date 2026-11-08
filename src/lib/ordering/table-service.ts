import type { GuestTableService, TableServiceType } from "@/types/ordering";

/*
 * The guest page's side of calling a waiter and asking for the bill. The server reads the table from
 * the scanned QR (the entry cookie), so the request carries only what is asked for.
 */

export type TableServiceResult<T> = { ok: true; value: T } | { ok: false; code: string };

const tableUrl = (merchantSlug: string) => `/order/${encodeURIComponent(merchantSlug)}/table`;

async function errorCode(response: Response): Promise<string> {
  const json = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null;
  return typeof json?.error?.code === "string" ? json.error.code : "other";
}

export async function readTableService(merchantSlug: string): Promise<TableServiceResult<GuestTableService>> {
  try {
    const response = await fetch(tableUrl(merchantSlug), { cache: "no-store" });
    if (!response.ok) return { ok: false, code: await errorCode(response) };
    return { ok: true, value: ((await response.json()) as { service: GuestTableService }).service };
  } catch {
    return { ok: false, code: "network" };
  }
}

export async function sendTableRequest(merchantSlug: string, type: TableServiceType, note?: string): Promise<TableServiceResult<{ requestedAt: string }>> {
  try {
    const response = await fetch(tableUrl(merchantSlug), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type, note }),
    });
    if (!response.ok) return { ok: false, code: await errorCode(response) };
    const json = (await response.json()) as { request: { requestedAt: string } };
    return { ok: true, value: { requestedAt: json.request.requestedAt } };
  } catch {
    return { ok: false, code: "network" };
  }
}

/** A request the guest just sent shows as pending at once, before the next read confirms it. */
export function withPending(service: GuestTableService, type: TableServiceType, requestedAt: string): GuestTableService {
  if (service.pending.some((p) => p.type === type)) return service;
  return { ...service, pending: [...service.pending, { type, requestedAt }] };
}
