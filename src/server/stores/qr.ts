/** Links printed on QR codes. Pure, so the URL shape is tested without a request. */

export function tableOrderUrl(baseUrl: string, merchantSlug: string, qrToken: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/order/${encodeURIComponent(merchantSlug)}?t=${encodeURIComponent(qrToken)}`;
}

export function takeawayOrderUrl(baseUrl: string, merchantSlug: string, storeCode: string): string {
  const url = `${baseUrl.replace(/\/+$/, "")}/order/${encodeURIComponent(merchantSlug)}`;
  return `${url}?store=${encodeURIComponent(storeCode)}&channel=takeaway`;
}

/** A store's order mode, such as room service (ADR-038). */
export function orderModeUrl(baseUrl: string, merchantSlug: string, storeCode: string, modeId: string): string {
  const url = `${baseUrl.replace(/\/+$/, "")}/order/${encodeURIComponent(merchantSlug)}`;
  return `${url}?store=${encodeURIComponent(storeCode)}&mode=${encodeURIComponent(modeId)}`;
}

/**
 * The address printed on QR codes. ORDER_BASE_URL wins when it is a valid http(s) address. Outside
 * production the address Servana Studio was opened on is good enough; in production it is not, because
 * a QR printed from a staging or internal address stops working the day that address changes.
 */
export function resolveOrderBaseUrl(
  env: { ORDER_BASE_URL?: string; NODE_ENV?: string },
  requestOrigin: string,
): string | null {
  const configured = env.ORDER_BASE_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" || url.protocol === "http:") return configured;
    } catch {
      // Falls through: a malformed setting is treated as missing.
    }
  }
  return env.NODE_ENV === "production" ? null : requestOrigin;
}

/** Next table codes after the numeric ones already used: existing 1..3 and "VIP" → 4, 5, 6. */
export function nextTableCodes(existing: readonly string[], count: number): string[] {
  const used = new Set(existing);
  const numbers = existing.map((code) => (/^\d+$/.test(code) ? Number(code) : 0));
  let next = Math.max(0, ...numbers) + 1;
  const codes: string[] = [];
  while (codes.length < count) {
    const code = String(next++);
    if (!used.has(code)) codes.push(code);
  }
  return codes;
}
