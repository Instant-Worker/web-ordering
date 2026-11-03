/** A wrong receipt link answers a small page in Indonesian, not bare text (#725); the status stays 404. */
export function receiptNotFoundPage(slug: string): string {
  const menu = `/order/${encodeURIComponent(decodeSlug(slug))}`;
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Struk tidak ditemukan</title></head><body style="margin:0;font-family:system-ui,sans-serif;color:#1d1c1a;background:#fbfaf7"><main style="max-width:420px;margin:0 auto;padding:48px 20px"><h1 style="font-size:1.4rem;margin:0 0 8px">Struk tidak ditemukan</h1><p style="margin:0 0 20px;line-height:1.5">Tautannya mungkin salah ketik atau sudah tidak berlaku. Minta tautan struk terbaru ke kasir.</p><a href="${menu}" style="display:inline-block;padding:14px 20px;min-height:48px;box-sizing:border-box;color:#fff;background:#1d1c1a;border-radius:12px;text-decoration:none;font-weight:600">Buka menu</a></main></body></html>`;
}

function decodeSlug(slug: string): string {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}
