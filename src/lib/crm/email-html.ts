import { formatIdr } from "@/lib/ordering/cart";
import { receiptHeading, receiptMeta, receiptTotals, type ReceiptDetail } from "./receipt-detail";
import { brandLinks, type BrandLinkKind } from "@/lib/brand/links";
import { contrast, mix, normalizeHex, readableOn, textOn } from "@/lib/brand/palette";

/**
 * The branded HTML email (#539, design canvas pm-1 and pm-2). One layout for every merchant: the
 * colours, logo, name and socials come from Studio › Brand. Tables and inline styles only, 600 px,
 * one column and system fonts, because most mail apps load no web font and ignore most CSS. Dark
 * mode is a <style> block for the apps that read it; the inline colours are the light ones.
 *
 * Pure and client-safe, so Studio's preview shows the same HTML the guest receives. Every value is
 * escaped; a link is kept only when it is https (mailto is not needed here).
 */

export interface EmailBrand {
  name: string;
  /** An https logo; without one the first letter of the name stands in. */
  logoUrl: string | null;
  /** The colour the merchant chose (`palette.primary`). */
  primary: string;
  /** The primary at a shade small text reads on white (`palette.primaryText`). */
  primaryText: string;
  instagram: string | null;
  tiktok: string | null;
  whatsapp: string | null;
  websiteUrl: string | null;
  mapsUrl: string | null;
}

/** The footer as #535's `footerParts` gives it; every part is one line of plain text. */
export interface EmailFooterParts {
  identity: string[];
  reason: string;
  unsubscribePage: string | null;
}

export interface EmailReward {
  /** The {{hadiah}} sentence as it appears in the body: it is taken out there and shown as the card. */
  sentence: string;
  code: string;
  /** One line under the code, such as "Potongan Rp10.000 · min. belanja Rp50.000 · sampai 31 Okt". */
  summary: string;
}

export interface EmailHtmlInput {
  brand: EmailBrand;
  /** The store or brand line next to the logo, such as "Tebet". */
  place?: string | null;
  /** Subject = title: what the guest looks for in the inbox. */
  subject: string;
  /** The text the guest reads in the inbox list after the subject; the first sentence by default. */
  preheader?: string | null;
  /** The rendered message, without {{…}}. *x* shows as bold. Blank lines start a paragraph. */
  body: string;
  reward?: EmailReward | null;
  /** A struk: the order's lines and totals, drawn as a table under the sentence. */
  receipt?: ReceiptDetail | null;
  /** The one main action. */
  /** `fallback`: a small text link to the same url under the button, for mail apps that do not draw it; the url itself never shows. */
  button?: { label: string; url: string; note?: string | null; fallback?: string | null } | null;
  footer: EmailFooterParts;
  purpose: "marketing" | "transactional";
  /** Owner emails are sent as Servana Studio, without the merchant's socials. */
  variant?: "merchant" | "studio";
  /** Studio's preview: links stay visible but leave the Tab order, since they lead nowhere there. */
  inert?: boolean;
  /** A test sent to staff ("Kirim tes"): a promo shows its unsubscribe words without a link. */
  sample?: boolean;
  /** Servana's logo at a public https address (the base file name; the sized files sit beside it), built server-side; without it the words "Dikirim lewat Servana" stand in. */
  servanaLogoUrl?: string | null;
}

/** The brand Servana's own emails to owners use (the daily summary). */
export const SERVANA_STUDIO_BRAND: EmailBrand = {
  name: "Servana Studio",
  logoUrl: null,
  primary: "#0b6477",
  primaryText: "#0b6477",
  instagram: null,
  tiktok: null,
  whatsapp: null,
  websiteUrl: null,
  mapsUrl: null,
};

export const EMAIL_WIDTH = 600;

const LIGHT = { page: "#f3f1ee", card: "#ffffff", text: "#1d1c1a", muted: "#5f5c55", line: "#e7e3dc" };
const DARK = { page: "#121110", card: "#1f1d1b", text: "#f1eee9", muted: "#b7b0a6", line: "#3a3734" };
const FONT = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,monospace";
/** A long link or code breaks inside the column instead of widening it past a phone (QA smoke of #555). */
const WRAP = "overflow-wrap:anywhere;word-break:break-word";

const SOCIAL_NAMES: Record<BrandLinkKind, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  whatsapp: "WhatsApp",
  maps: "Google Maps",
  website: "Situs web",
};

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The URL when it is https, else null: nothing else becomes a link in an email. */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The lightest tint of `color` that reads at 4.5:1 on the dark card, for the code in dark mode. */
function readableOnDark(color: string): string {
  for (let step = 0; step <= 20; step++) {
    const tint = mix(color, "#ffffff", step * 0.05);
    if (contrast(tint, DARK.card) >= 4.5) return tint;
  }
  return "#ffffff";
}

export interface EmailColors {
  primary: string;
  onPrimary: string;
  primaryText: string;
  soft: string;
  primaryTextDark: string;
  softDark: string;
}

/** The colours the layout uses, from the brand's: the button text always reaches 4.5:1. */
export function emailColors(brand: EmailBrand): EmailColors {
  const primary = normalizeHex(brand.primary) ?? SERVANA_STUDIO_BRAND.primary;
  // The code and the card's dashed edge: at least 4.5:1 on white, whatever the brand passed (QA smoke of #555: a yellow edge was 1.43:1).
  const primaryText = readableOn(normalizeHex(brand.primaryText) ?? primary, "#ffffff");
  return {
    primary,
    onPrimary: textOn(primary),
    primaryText,
    soft: mix(primary, "#ffffff", 0.9),
    primaryTextDark: readableOnDark(primary),
    softDark: mix(primary, DARK.card, 0.82),
  };
}

/** *x* in a line of already escaped text becomes bold, as WhatsApp shows it. */
function bold(escaped: string): string {
  return escaped.replace(/\*([^*\n]+)\*/g, "<strong>$1</strong>");
}

/** The body without the reward sentence (and the full stop after it), which the card shows instead. */
export function bodyWithoutReward(body: string, sentence: string | null | undefined): string {
  if (!sentence) return body;
  const at = body.indexOf(sentence);
  if (at === -1) return body;
  const after = body.slice(at + sentence.length).replace(/^\.?[ \t]*/, "");
  return `${body.slice(0, at).replace(/[ \t]+$/, "")}${after ? ` ${after}` : ""}`.replace(/[ \t]{2,}/g, " ").trim();
}

function paragraphs(text: string, color: string): string {
  return text
    .trim()
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map(
      (p) =>
        `<p class="em-text" style="margin:0 0 14px;font-size:16px;line-height:1.55;color:${color};${WRAP}">${bold(escapeHtml(p.trim())).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
}

function firstSentence(text: string): string {
  const plain = text.replace(/\*/g, "").replace(/\s+/g, " ").trim();
  const match = /^.*?[.!?](\s|$)/.exec(plain);
  return (match ? match[0] : plain).trim().slice(0, 140);
}

/** The HTML email. The plain-text part beside it is #535's `buildEmail`. */
export function renderEmailHtml(input: EmailHtmlInput): string {
  const studio = input.variant === "studio";
  const tab = input.inert ? ' tabindex="-1"' : "";
  const brand = studio ? SERVANA_STUDIO_BRAND : input.brand;
  const c = emailColors(brand);
  const name = escapeHtml(brand.name.trim() || "Servana");
  const initial = escapeHtml([...(brand.name.trim() || "S")][0]!.toUpperCase());
  const logo = safeHttpsUrl(brand.logoUrl);
  const body = bodyWithoutReward(input.body, input.reward?.sentence);
  const preheader = escapeHtml(input.preheader?.trim() || firstSentence(body));
  const place = input.place?.trim() ? escapeHtml(input.place.trim()) : "";

  const servanaLogo = safeHttpsUrl(input.servanaLogoUrl);
  // Two files on the cream tile, so the logo stays readable in a mail app's dark mode: 560x168 for the header, 280x84 for the footer.
  const servanaImg = (width: 280 | 140) => {
    const src = servanaLogo!.replace(/servana-email(-\d+)?\.png$/, `servana-email-${width * 2}.png`);
    return `<img src="${escapeHtml(src)}" width="${width}" height="${width * 0.3}" alt="Servana" style="display:block;width:${width}px;height:${width * 0.3}px;border:0">`;
  };
  // Servana's own emails (the owner summary, a staff invite) wear its logo in the header, not a letter in a box.
  const servanaHeader = servanaLogo && (studio || input.brand === SERVANA_STUDIO_BRAND);

  const mark = logo
    ? `<img src="${escapeHtml(logo)}" width="40" height="40" alt="${name}" style="display:block;width:40px;height:40px;border-radius:10px;border:0;object-fit:cover">`
    : `<div style="width:40px;height:40px;line-height:40px;border-radius:10px;background:${c.primary};color:${c.onPrimary};text-align:center;font-weight:800;font-size:18px" aria-hidden="true">${initial}</div>`;

  const reward = input.reward
    ? `<tr><td style="padding:4px 32px 18px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="em-reward" style="border:2px dashed ${c.primaryText};border-radius:14px;background:${c.soft}"><tr><td align="center" style="padding:16px 18px;text-align:center">
<div class="em-muted" style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${LIGHT.muted}">Kode voucher</div>
<div class="em-code" style="font-family:${MONO};font-size:28px;font-weight:800;letter-spacing:.14em;color:${c.primaryText};padding:4px 0;${WRAP}">${escapeHtml(input.reward.code)}</div>
<div class="em-text" style="font-size:14px;color:${LIGHT.text}">${escapeHtml(input.reward.summary)}</div>
</td></tr></table></td></tr>`
    : "";

  const money = (v: string, strong?: boolean, rule = "") => `<td align="right" class="em-text${rule ? " em-line" : ""}" style="${rule}padding:${rule ? 8 : 4}px 0 4px 12px;font-size:14px;${strong ? "font-weight:800;" : ""}white-space:nowrap;color:${LIGHT.text}">${escapeHtml(v)}</td>`;
  const receipt = input.receipt
    ? `<tr><td class="em-pad" style="padding:6px 32px 14px">
<div class="em-muted" style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${LIGHT.muted};padding-bottom:${receiptMeta(input.receipt).length ? 2 : 6}px">${escapeHtml(receiptHeading(input.receipt))}</div>
${receiptMeta(input.receipt)
  .map((line, i, all) => `<div class="em-muted" style="font-size:13px;color:${LIGHT.muted};padding-bottom:${i === all.length - 1 ? 6 : 2}px">${escapeHtml(line)}</div>`)
  .join("\n")}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="em-line" style="border-top:1px solid ${LIGHT.line};border-bottom:1px solid ${LIGHT.line}">
${input.receipt.lines
  .map((l) =>
    l.heading
      ? `<tr><td colspan="2" class="em-muted" style="padding:10px 0 2px;font-size:12px;font-weight:700;letter-spacing:.04em;color:${LIGHT.muted};${WRAP}">${escapeHtml(l.name)}</td></tr>`
      : l.depth > 0
      ? `<tr><td class="em-muted" style="padding:0 0 4px 16px;font-size:13px;color:${LIGHT.muted};${WRAP}">+ ${escapeHtml(l.name)}</td>${l.lineTotal ? money(formatIdr(l.lineTotal)) : "<td></td>"}</tr>`
      : `<tr><td class="em-text" style="padding:6px 0 2px;font-size:14px;color:${LIGHT.text};${WRAP}">${l.qty} &times; ${escapeHtml(l.name)}</td>${money(formatIdr(l.lineTotal))}</tr>`,
  )
  .join("\n")}
<tr><td colspan="2" style="height:8px;line-height:8px;font-size:0">&nbsp;</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:6px">
${receiptTotals(input.receipt)
  .map((t) => {
    // A thin line above Total (designer review).
    const rule = t.strong ? `border-top:1px solid ${LIGHT.line};` : "";
    return `<tr><td class="em-text em-line" style="padding:${t.strong ? 8 : 4}px 0 4px;font-size:14px;${rule}${t.strong ? "font-weight:800;" : ""}color:${LIGHT.text}">${escapeHtml(t.label)}</td>${money(t.value, t.strong, rule)}</tr>`;
  })
  .join("\n")}
</table>
</td></tr>`
    : "";

  const url = input.button ? safeHttpsUrl(input.button.url) : null;
  const button =
    input.button && url
      ? `<tr><td align="center" style="padding:6px 32px 22px;text-align:center">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr><td style="border-radius:12px;background:${c.primary}">
<a href="${escapeHtml(url)}"${tab} style="display:inline-block;padding:14px 28px;border-radius:12px;background:${c.primary};color:${c.onPrimary};font-size:16px;font-weight:800;text-decoration:none">${escapeHtml(input.button.label)}</a>
</td></tr></table>${
          input.button.note?.trim()
            ? `<div class="em-muted" style="padding-top:8px;font-size:13px;color:${LIGHT.muted}">${escapeHtml(input.button.note.trim())}</div>`
            : ""
        }${
          input.button.fallback?.trim()
            ? `<div style="padding-top:10px;font-size:13px;${WRAP}"><a href="${escapeHtml(url)}"${tab} class="em-muted" style="color:${LIGHT.muted};text-decoration:underline;${WRAP}">${escapeHtml(input.button.fallback.trim())}</a></div>`
            : ""
        }</td></tr>`
      : "";

  const socials = studio
    ? ""
    : brandLinks(brand)
        .map((l) => `<a href="${escapeHtml(l.href)}"${tab} class="em-muted" style="color:${LIGHT.muted};text-decoration:underline">${SOCIAL_NAMES[l.kind]}</a>`)
        .join(" &nbsp; ");
  const unsubscribe = input.purpose === "marketing" ? safeHttpsUrl(input.footer.unsubscribePage) : null;
  const footer = [
    socials ? `<div style="padding-bottom:8px">${socials}</div>` : "",
    input.footer.identity.length ? `<div style="padding-bottom:8px">${input.footer.identity.map(escapeHtml).join(" · ")}</div>` : "",
    `<div style="padding-bottom:8px">${escapeHtml(input.footer.reason)}${
      unsubscribe
        ? ` <a href="${escapeHtml(unsubscribe)}"${tab} class="em-muted" style="color:${LIGHT.muted};text-decoration:underline">Berhenti terima promo</a>`
        : input.sample && input.purpose === "marketing"
          ? ` <span class="em-muted" style="color:${LIGHT.muted}">Berhenti terima promo</span>`
          : ""
    }</div>`,
    servanaLogo && !servanaHeader ? `<div>${servanaImg(140)}</div>` : `<div style="font-size:11px">Dikirim lewat Servana</div>`,
  ].join("");

  return `<!doctype html>
<html lang="id" xml:lang="id" dir="ltr">
<head>
<meta charset="utf-8">
<meta http-equiv="content-language" content="id">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(input.subject)}</title>
<style>
@media (max-width:620px){.em-card{width:100%!important;border-radius:0!important}.em-pad{padding-left:20px!important;padding-right:20px!important}}
@media (prefers-color-scheme:dark){
.em-page{background:${DARK.page}!important}
.em-card{background:${DARK.card}!important}
.em-text,.em-title,.em-name{color:${DARK.text}!important}
.em-muted{color:${DARK.muted}!important}
.em-line{border-color:${DARK.line}!important}
.em-reward{background:${c.softDark}!important;border-color:${c.primaryTextDark}!important}
.em-code{color:${c.primaryTextDark}!important}
}
</style>
</head>
<body lang="id" class="em-page" style="margin:0;padding:0;background:${LIGHT.page}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="em-page" style="background:${LIGHT.page}"><tr><td align="center" style="padding:22px 0">
<table role="presentation" width="${EMAIL_WIDTH}" cellpadding="0" cellspacing="0" border="0" class="em-card" style="width:${EMAIL_WIDTH}px;max-width:100%;background:${LIGHT.card};border-radius:16px;overflow:hidden;font-family:${FONT};color:${LIGHT.text}">
<tr><td style="height:6px;line-height:6px;font-size:0;background:${c.primary}">&nbsp;</td></tr>
<tr><td class="em-pad" style="padding:22px 32px 6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
${
  servanaHeader
    ? `<td style="vertical-align:middle">${servanaImg(280)}</td>`
    : `<td width="40" style="width:40px;vertical-align:middle">${mark}</td>
<td class="em-name" style="padding-left:10px;font-size:16px;font-weight:700;color:${LIGHT.text};vertical-align:middle">${name}</td>`
}
${place ? `<td align="right" class="em-muted" style="font-size:13px;color:${LIGHT.muted};vertical-align:middle">${place}</td>` : ""}
</tr></table></td></tr>
<tr><td class="em-pad" style="padding:18px 32px 8px"><h1 class="em-title" style="margin:0 0 14px;font-size:28px;line-height:1.2;font-weight:800;color:${LIGHT.text};${WRAP}">${escapeHtml(input.subject)}</h1>${paragraphs(body, LIGHT.text)}</td></tr>
${reward}
${receipt}
${button}
<tr><td class="em-pad em-line em-muted" style="padding:22px 32px 26px;border-top:1px solid ${LIGHT.line};font-size:13px;line-height:1.5;color:${LIGHT.muted};${WRAP}">${footer}</td></tr>
</table>
</td></tr></table>
</body>
</html>`;
}
