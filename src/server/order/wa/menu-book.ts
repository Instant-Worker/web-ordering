import { createHash } from "node:crypto";
import type { BrandPalette } from "@/lib/brand/palette";
import { formatIdr } from "@/lib/ordering/cart";
import type { MenuItem, MenuSnapshot, ModifierGroup } from "@/types/ordering";

/*
 * The WhatsApp menu book (ROB-14, option A "daftar bertitik"): the whole menu of one branch as a few 540x960
 * pages, with prices and the customization tree, written as plain HTML. No model writes any word of it: names,
 * prices and rules come from the menu snapshot, colours from the merchant's palette (the design is
 * `servana-design/buku-menu-wa/README.md`). Pure and database free; turning the HTML into PNG files and storing
 * them are later units. `fingerprint` changes only when a page would look different, so the daily job can keep
 * the old book when nothing changed.
 */

export const PAGE_WIDTH = 540;
export const PAGE_HEIGHT = 960;

const HEADER_PX = 120;
const FOOTER_PX = 56;
const BODY_PX = PAGE_HEIGHT - HEADER_PX - FOOTER_PX;
const HEADING_PX = 52;
const ITEM_PX = 40;
const ITEM_NOTE_PX = 22;
const CUSTOM_ITEM_PX = 44;
const GROUP_PX = 30;
const OPTION_PX = 26;
/** The owner's tiers go up to 5 levels (the dish, then up to four nested groups); deeper is cut. */
const MAX_DEPTH = 5;

export interface MenuBookInput {
  store: { name: string; address: string | null; logoUrl: string | null };
  palette: BrandPalette;
  menu: Pick<MenuSnapshot, "categories" | "menuItems">;
  /** "Makan di tempat", "Bawa pulang": the ways a guest can order from this branch. */
  orderModes: string[];
  /** The opening hours as the branch writes them, or null when it has none. */
  hoursText: string | null;
}

export type MenuBookPageKind = "cover" | "menu" | "custom" | "last";

export interface MenuBookPage {
  kind: MenuBookPageKind;
  /** A complete HTML document sized PAGE_WIDTH x PAGE_HEIGHT. */
  html: string;
}

export interface MenuBook {
  pages: MenuBookPage[];
  /** Hex digest of the pages; equal when nothing a guest would see changed. */
  fingerprint: string;
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** "Rp 25.000" with a plain space, so the line never breaks inside a price. */
const rupiah = (amount: number) => formatIdr(amount).replace(/\s/g, " ");

const hasPhotoUrl = (url: string | null) => url !== null && /^(https?:\/\/|data:image\/)/i.test(url);

interface Line {
  height: number;
  html: string;
  /** Do not leave this line as the last one on a page; it moves with the next. */
  keepWithNext?: boolean;
}

/** Cuts the lines into pages of at most BODY_PX. */
function paginate(lines: Line[]): string[][] {
  const pages: string[][] = [[]];
  let used = 0;
  lines.forEach((line, index) => {
    const next = line.keepWithNext ? (lines[index + 1]?.height ?? 0) : 0;
    if (used > 0 && used + line.height + next > BODY_PX) {
      pages.push([]);
      used = 0;
    }
    pages[pages.length - 1].push(line.html);
    used += line.height;
  });
  return pages.filter((page) => page.length > 0);
}

const priceCell = (item: MenuItem) => (item.available ? `<span class="price">${rupiah(item.priceRupiah)}</span>` : `<span class="soldout">Habis</span>`);

function menuLines(input: MenuBookInput): Line[] {
  const lines: Line[] = [];
  for (const category of input.menu.categories) {
    const items = input.menu.menuItems.filter((item) => item.categoryId === category.id);
    if (items.length === 0) continue;
    lines.push({ height: HEADING_PX, keepWithNext: true, html: `<h2>${escapeHtml(category.name)}</h2>` });
    for (const item of items) {
      const groups = item.modifierGroups.map((group) => group.name);
      const note = groups.length > 0 ? `Pilih ${groups.slice(0, 3).map(escapeHtml).join(", ")}${groups.length > 3 ? " dan lainnya" : ""}` : "";
      lines.push({
        height: ITEM_PX + (note ? ITEM_NOTE_PX : 0),
        html: `<div class="row${item.available ? "" : " off"}"><span class="name">${escapeHtml(item.name)}</span><span class="dots" aria-hidden="true"></span>${priceCell(item)}</div>${note ? `<div class="note">${note}</div>` : ""}`,
      });
    }
  }
  return lines;
}

function groupRule(group: ModifierGroup): string {
  const required = group.minSelections > 0;
  const pick = group.maxSelections <= 1 ? "Pilih 1" : `Pilih sampai ${group.maxSelections}`;
  return `${required ? `<b class="req">Wajib</b> ` : ""}${pick}`;
}

function groupLines(groups: ModifierGroup[], depth: number): Line[] {
  if (depth > MAX_DEPTH) return [];
  const lines: Line[] = [];
  for (const group of groups) {
    lines.push({
      height: GROUP_PX,
      keepWithNext: true,
      html: `<div class="group" style="margin-left:${(depth - 1) * 18}px">${escapeHtml(group.name)} <span class="rule">${groupRule(group)}</span></div>`,
    });
    for (const option of group.modifierOptions) {
      const delta = option.priceDeltaRupiah > 0 ? `<span class="delta">+${rupiah(option.priceDeltaRupiah)}</span>` : "";
      lines.push({
        height: OPTION_PX,
        html: `<div class="opt" style="margin-left:${(depth - 1) * 18 + 14}px"><span>${escapeHtml(option.name)}</span>${delta}</div>`,
      });
      if (option.modifierGroups?.length) lines.push(...groupLines(option.modifierGroups, depth + 1));
    }
  }
  return lines;
}

function customLines(input: MenuBookInput): Line[] {
  const lines: Line[] = [];
  const order = new Map(input.menu.categories.map((category, index) => [category.id, index]));
  const items = input.menu.menuItems
    .filter((item) => item.available && item.modifierGroups.length > 0)
    .sort((a, b) => (order.get(a.categoryId) ?? 0) - (order.get(b.categoryId) ?? 0));
  for (const item of items) {
    lines.push({ height: CUSTOM_ITEM_PX, keepWithNext: true, html: `<h3>${escapeHtml(item.name)}</h3>` });
    lines.push(...groupLines(item.modifierGroups, 1));
  }
  return lines;
}

function frame(input: MenuBookInput, body: string, pageNumber: number, pageCount: number): string {
  const p = input.palette;
  const logo = hasPhotoUrl(input.store.logoUrl)
    ? `<img class="logo" src="${escapeHtml(input.store.logoUrl!)}" alt="">`
    : `<span class="logo initial" aria-hidden="true">${escapeHtml([...input.store.name.trim()][0]?.toUpperCase() ?? "")}</span>`;
  const address = input.store.address ? `<div class="address">${escapeHtml(input.store.address)}</div>` : "";
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>${escapeHtml(input.store.name)}</title><style>
*{box-sizing:border-box;margin:0}
html,body{width:${PAGE_WIDTH}px;height:${PAGE_HEIGHT}px}
body{font-family:Figtree,system-ui,sans-serif;background:#fff;color:#1b1a18;font-size:16px;position:relative;overflow:hidden}
header{height:${HEADER_PX}px;background:${p.primary};color:${p.onPrimary};display:flex;align-items:center;gap:16px;padding:0 28px}
.logo{width:64px;height:64px;border-radius:16px;object-fit:cover;background:#fff;flex:none}
.initial{display:flex;align-items:center;justify-content:center;font-size:30px;font-weight:700;color:${p.primaryText}}
.store{font-size:26px;font-weight:700;line-height:1.15}
.address{font-size:13px;opacity:.9;margin-top:4px;line-height:1.3}
main{height:${BODY_PX}px;padding:0 28px;overflow:hidden}
h2{font-size:23px;color:${p.primaryText};padding-top:18px;height:${HEADING_PX}px;border-bottom:2px solid ${p.accent}}
h3{font-size:20px;padding-top:16px;height:${CUSTOM_ITEM_PX}px}
.row{display:flex;align-items:baseline;gap:6px;height:${ITEM_PX}px;padding-top:12px;font-size:20px}
.name{flex:none;max-width:340px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dots{flex:1;border-bottom:2px dotted #8d857c;transform:translateY(-4px);min-width:12px}
.price{font-weight:700;white-space:nowrap}
.soldout{font-size:13px;font-weight:700;color:#8a1f1f;background:#fbe9e7;border-radius:6px;padding:2px 8px}
.off .name{color:#6b645d}
.note{font-size:13px;color:#5f5851;height:${ITEM_NOTE_PX}px}
.group{font-size:15px;font-weight:700;height:${GROUP_PX}px;padding-top:8px;border-left:3px solid ${p.accent};padding-left:8px}
.rule{font-weight:400;color:#5f5851;font-size:13px}
.req{color:#8a1f1f}
.opt{display:flex;justify-content:space-between;font-size:14px;height:${OPTION_PX}px;padding-top:4px;border-left:1px solid #cfc8bf;padding-left:10px}
.delta{font-weight:700}
.cats li{list-style:none;display:flex;justify-content:space-between;font-size:20px;padding:10px 0;border-bottom:1px dotted #8d857c}
.big{font-size:22px;font-weight:700;color:${p.primaryText};padding:28px 0 8px}
p{font-size:16px;line-height:1.5;margin-top:8px}
footer{position:absolute;left:0;right:0;bottom:0;height:${FOOTER_PX}px;display:flex;justify-content:space-between;align-items:center;padding:0 28px;font-size:13px;color:#5f5851;border-top:1px solid #e3ddd5}
</style></head><body><header>${logo}<div><div class="store">${escapeHtml(input.store.name)}</div>${address}</div></header><main>${body}</main><footer><span>${escapeHtml(input.store.name)}</span><span>${pageNumber}/${pageCount}</span></footer></body></html>`;
}

function coverBody(input: MenuBookInput): string {
  const rows = input.menu.categories
    .map((category) => ({ name: category.name, count: input.menu.menuItems.filter((item) => item.categoryId === category.id).length }))
    .filter((row) => row.count > 0)
    .map((row) => `<li><span>${escapeHtml(row.name)}</span><span>${row.count} menu</span></li>`)
    .join("");
  return `<div class="big">Buku menu</div><ul class="cats">${rows}</ul>`;
}

function lastBody(input: MenuBookInput): string {
  const modes = input.orderModes.length > 0 ? `<div class="big">Cara pesan</div><p>${input.orderModes.map(escapeHtml).join(" · ")}</p>` : "";
  const hours = input.hoursText ? `<div class="big">Jam buka</div><p>${escapeHtml(input.hoursText)}</p>` : "";
  return `${modes}${hours}<div class="big">Mau pesan?</div><p>Balas dengan nama menu yang Kakak mau, atau tulis PESAN.</p>`;
}

/** Builds the book of one branch. A branch with no menu gets the cover and the last page only. */
export function buildMenuBook(input: MenuBookInput): MenuBook {
  const bodies: { kind: MenuBookPageKind; body: string }[] = [{ kind: "cover", body: coverBody(input) }];
  for (const page of paginate(menuLines(input))) bodies.push({ kind: "menu", body: page.join("") });
  for (const page of paginate(customLines(input))) bodies.push({ kind: "custom", body: page.join("") });
  bodies.push({ kind: "last", body: lastBody(input) });
  const pages = bodies.map((page, index) => ({ kind: page.kind, html: frame(input, page.body, index + 1, bodies.length) }));
  const fingerprint = createHash("sha256").update(pages.map((page) => page.html).join("\u0000")).digest("hex");
  return { pages, fingerprint };
}
