/**
 * Guest-facing links for a merchant's social accounts. Values arrive already validated by
 * Servana Studio (handles without @, WhatsApp as 62…, https links); anything else is dropped
 * so a bad row never becomes a broken or unsafe link.
 */

export type BrandLinkKind = "instagram" | "tiktok" | "whatsapp" | "website" | "maps";

export interface BrandLink {
  kind: BrandLinkKind;
  href: string;
  /** What the guest reads: the handle, the number or the site's host. */
  label: string;
}

interface BrandLinkSource {
  instagram: string | null;
  tiktok: string | null;
  whatsapp: string | null;
  websiteUrl: string | null;
  mapsUrl: string | null;
}

const HANDLE = /^[A-Za-z0-9._]{1,30}$/;
const WHATSAPP = /^62[0-9]{8,13}$/;

function httpsUrl(value: string | null): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function brandLinks(brand: BrandLinkSource): BrandLink[] {
  const links: BrandLink[] = [];
  if (brand.instagram && HANDLE.test(brand.instagram)) {
    links.push({ kind: "instagram", href: `https://www.instagram.com/${brand.instagram}/`, label: `@${brand.instagram}` });
  }
  if (brand.tiktok && HANDLE.test(brand.tiktok)) {
    links.push({ kind: "tiktok", href: `https://www.tiktok.com/@${brand.tiktok}`, label: `@${brand.tiktok}` });
  }
  if (brand.whatsapp && WHATSAPP.test(brand.whatsapp)) {
    links.push({ kind: "whatsapp", href: `https://wa.me/${brand.whatsapp}`, label: `+${brand.whatsapp}` });
  }
  const website = httpsUrl(brand.websiteUrl);
  if (website) links.push({ kind: "website", href: website.href, label: website.hostname.replace(/^www\./, "") });
  const maps = httpsUrl(brand.mapsUrl);
  if (maps) links.push({ kind: "maps", href: maps.href, label: maps.hostname.replace(/^www\./, "") });
  return links;
}
