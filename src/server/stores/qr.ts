/** Links printed on QR codes. Pure, so the URL shape is tested without a request. */

export function tableOrderUrl(baseUrl: string, merchantSlug: string, qrToken: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/order/${encodeURIComponent(merchantSlug)}?t=${encodeURIComponent(qrToken)}`;
}

export function takeawayOrderUrl(baseUrl: string, merchantSlug: string, storeCode: string): string {
  const url = `${baseUrl.replace(/\/+$/, "")}/order/${encodeURIComponent(merchantSlug)}`;
  return `${url}?store=${encodeURIComponent(storeCode)}&channel=takeaway`;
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
