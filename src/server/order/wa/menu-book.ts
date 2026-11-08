import { createHash } from "node:crypto";
import type { BrandPalette } from "@/lib/brand/palette";
import { formatIdr } from "@/lib/ordering/cart";
import { optionArtOf, type ArtKind, type OptionArtKind } from "@/lib/menu/art-kind";
import { DISH_ART_MARKUP, OPTION_ART_MARKUP, withAccent } from "@/lib/menu/default-art-motifs";
import type { MenuItem, MenuSnapshot, ModifierGroup } from "@/types/ordering";

/*
 * The WhatsApp menu book (ROB-14): style A "daftar bertitik" (no photos), B "kartu foto", C "baris foto bulat" and
 * D "unggulan + daftar", chosen per branch in Studio. The whole menu of one branch as a few 540x960 pages
 * (drawn at 2x, 1080x1920), with prices and the customization tree. No model writes any word of it: names, prices
 * and rules come from the menu snapshot, colours from the merchant's palette (design: `servana-design/buku-menu-wa`).
 * A page is an element tree for `next/og` (satori), so no browser is needed and no text is ever parsed as markup.
 * Pure and database free; `renderMenuBookPage` turns a page into a PNG. `fingerprint` changes only when a page
 * would look different, so the daily job can keep the old book when nothing changed.
 */

/** The design size; the pages are drawn at SCALE times this. */
export const PAGE_WIDTH = 540;
export const PAGE_HEIGHT = 960;
const SCALE = 2;
const u = (n: number) => n * SCALE;

const HEADER_PX = 120;
const FOOTER_PX = 56;
const BODY_PX = PAGE_HEIGHT - HEADER_PX - FOOTER_PX;
const HEADING_PX = 52;
const ITEM_PX = 40;
const ITEM_NOTE_PX = 22;
const CUSTOM_ITEM_PX = 44;
const GROUP_PX = 30;
const OPTION_PX = 26;
const OPTION_PHOTO_PX = 38;
const CUSTOM_ITEM_PHOTO_PX = 60;
/** The owner's tiers go up to 5 levels (the dish, then up to four nested groups); deeper is cut. */
const MAX_DEPTH = 5;
/** The closing page is one page: longer opening hours are cut so they cannot push the call to order off it. */
const MAX_HOURS_CHARS = 300;
const INK = "#1b1a18";
const MUTED = "#5f5851";
const DANGER = "#8a1f1f";
const DOTS = "#8d857c";

export interface MenuBookInput {
  store: { name: string; address: string | null; logoUrl: string | null };
  palette: BrandPalette;
  menu: Pick<MenuSnapshot, "categories" | "menuItems">;
  /** "Makan di tempat", "Bawa pulang": the ways a guest can order from this branch. */
  orderModes: string[];
  /** The opening hours as the branch writes them, or null when it has none. */
  hoursText: string | null;
  /** The branch's style; "a" when absent. */
  style?: MenuBookStyle;
  /** The dish style "d" shows large; without one (or when it is sold out) "d" is the plain photo list. */
  featuredItemId?: string | null;
}

export const MENU_BOOK_STYLES = ["a", "b", "c", "d"] as const;
export type MenuBookStyle = (typeof MENU_BOOK_STYLES)[number];

export type MenuBookPageKind = "cover" | "menu" | "custom" | "last";

/** A `next/og` element: a tag, a style and children (text or more elements). */
export interface BookNode {
  type: string;
  props: { style: Record<string, string | number>; children?: BookNode | string | (BookNode | string)[]; src?: string; width?: number; height?: number };
}

export interface MenuBookPage {
  kind: MenuBookPageKind;
  tree: BookNode;
}

export interface MenuBook {
  pages: MenuBookPage[];
  /** The photos the pages ask for, to be fetched before drawing (`MenuBookAssets`). */
  photoUrls: string[];
  /** Hex digest of the pages; equal when nothing a guest would see changed. */
  fingerprint: string;
}

type Child = BookNode | string;

/** satori needs every `div` to say `display`; a row is a flex row, a column a flex column. */
const box = (style: Record<string, string | number>, children?: Child | Child[]): BookNode => ({ type: "div", props: { style: { display: "flex", ...style }, children } });
const text = (style: Record<string, string | number>, value: string): BookNode => ({ type: "span", props: { style: { display: "flex", ...style }, children: value } });

/** "Rp 25.000" with a plain space, so the line never breaks inside a price. */
const rupiah = (amount: number) => formatIdr(amount).replace(/\s/g, " ");

const hasPhotoUrl = (url: string | null): url is string => url !== null && /^(https?:\/\/|data:image\/)/i.test(url);

interface Line {
  height: number;
  node: BookNode;
  /** Do not leave this line as the last one on a page; it moves with the next. */
  keepWithNext?: boolean;
}

/** Cuts the lines into pages of at most BODY_PX. */
function paginate(lines: Line[]): BookNode[][] {
  const pages: BookNode[][] = [[]];
  let used = 0;
  lines.forEach((line, index) => {
    const next = line.keepWithNext ? (lines[index + 1]?.height ?? 0) : 0;
    if (used > 0 && used + line.height + next > BODY_PX) {
      pages.push([]);
      used = 0;
    }
    pages[pages.length - 1].push(line.node);
    used += line.height;
  });
  return pages.filter((page) => page.length > 0);
}

const priceCell = (item: MenuItem): BookNode =>
  item.available
    ? text({ fontSize: u(20), fontWeight: 700, color: INK }, rupiah(item.priceRupiah))
    : text({ fontSize: u(13), fontWeight: 700, color: DANGER, background: "#fbe9e7", borderRadius: u(6), padding: `${u(2)}px ${u(8)}px` }, "Habis");

const itemNote = (item: MenuItem) => {
  const groups = item.modifierGroups.map((group) => group.name);
  return groups.length > 0 ? `Pilih ${groups.slice(0, 3).join(", ")}${groups.length > 3 ? " dan lainnya" : ""}` : "";
};

const categoryHeading = (input: MenuBookInput, name: string): Line => ({
  height: HEADING_PX,
  keepWithNext: true,
  node: box({ height: u(HEADING_PX), paddingTop: u(18), fontSize: u(23), fontWeight: 700, color: input.palette.primaryText, borderBottom: `${u(2)}px solid ${input.palette.accent}` }, name),
});

const categoriesWithItems = (input: MenuBookInput) =>
  input.menu.categories.map((category) => ({ category, items: input.menu.menuItems.filter((item) => item.categoryId === category.id) })).filter((entry) => entry.items.length > 0);

function menuLines(input: MenuBookInput): Line[] {
  const lines: Line[] = [];
  for (const { category, items } of categoriesWithItems(input)) {
    lines.push(categoryHeading(input, category.name));
    for (const item of items) {
      const note = itemNote(item);
      lines.push({
        height: ITEM_PX + (note ? ITEM_NOTE_PX : 0),
        node: box({ flexDirection: "column", height: u(ITEM_PX + (note ? ITEM_NOTE_PX : 0)) }, [
          box({ alignItems: "center", height: u(ITEM_PX), paddingTop: u(10) }, [
            text({ fontSize: u(20), color: item.available ? INK : "#6b645d", maxWidth: u(340), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, item.name),
            box({ flex: 1, height: u(8), margin: `0 ${u(6)}px`, borderBottom: `${u(2)}px dashed ${DOTS}` }),
            priceCell(item),
          ]),
          ...(note ? [text({ fontSize: u(13), color: MUTED, height: u(ITEM_NOTE_PX) }, note)] : []),
        ]),
      });
    }
  }
  return lines;
}

/* ---- The photo styles (B, C, D). A photo is a "slot": the photo's address when the merchant has one, else the default picture of the kind. ---- */

const SLOT_PREFIX = "slot:";
const slotSrc = (url: string | null, scope: "dish" | "option", art: ArtKind | OptionArtKind) => `${SLOT_PREFIX}${JSON.stringify({ url, scope, art })}`;
const dishSlot = (item: MenuItem) => slotSrc(item.hasDishPhoto && hasPhotoUrl(item.imageSrc) ? item.imageSrc : null, "dish", item.artKind ?? "umum");

/** A photo of a fixed size, cut at the middle; a sold-out dish is dimmed. */
const photoBox = (src: string, width: number, height: number, radius: number, dim = false): BookNode =>
  box({ width: u(width), height: u(height), borderRadius: u(radius), overflow: "hidden", flexShrink: 0, opacity: dim ? 0.45 : 1 }, [
    { type: "img", props: { src, width: u(width), height: u(height), style: { width: u(width), height: u(height), objectFit: "cover" } } },
  ]);

const CARD_GAP = 12;
const CARD_W = (PAGE_WIDTH - 56 - CARD_GAP) / 2;
const CARD_PHOTO_H = Math.round(CARD_W * 0.625);
const CARD_H = CARD_PHOTO_H + 92;
const ROW_C_PX = 92;
const ROW_D_PX = 76;
const FEATURED_PX = 232;

function cardNode(item: MenuItem): BookNode {
  const note = itemNote(item);
  return box({ flexDirection: "column", width: u(CARD_W), height: u(CARD_H), background: "#fff", border: `${u(1)}px solid #e3ddd5`, borderRadius: u(14), overflow: "hidden" }, [
    photoBox(dishSlot(item), CARD_W - 2, CARD_PHOTO_H, 0, !item.available),
    box({ flexDirection: "column", gap: u(4), padding: `${u(10)}px ${u(12)}px`, height: u(92) }, [
      text({ fontSize: u(17), fontWeight: 700, color: item.available ? INK : "#6b645d", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, item.name),
      priceCell(item),
      ...(note ? [text({ fontSize: u(12), color: MUTED, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, note)] : []),
    ]),
  ]);
}

function rowNode(item: MenuItem, size: number, round: boolean, height: number): BookNode {
  const note = itemNote(item);
  return box({ alignItems: "center", gap: u(14), height: u(height), borderBottom: `${u(1)}px solid #eee8e0` }, [
    photoBox(dishSlot(item), size, size, round ? size / 2 : 10, !item.available),
    box({ flexDirection: "column", flex: 1, gap: u(2) }, [
      text({ fontSize: u(19), color: item.available ? INK : "#6b645d", maxWidth: u(290), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, item.name),
      ...(note ? [text({ fontSize: u(13), color: MUTED, maxWidth: u(290), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, note)] : []),
    ]),
    priceCell(item),
  ]);
}

/** The one large dish of style D, with a dark band under the text so it reads on any photo. */
function featuredNode(item: MenuItem): BookNode {
  const width = PAGE_WIDTH - 56;
  const height = FEATURED_PX - 12;
  return box({ position: "relative", width: u(width), height: u(height), marginTop: u(12), borderRadius: u(16), overflow: "hidden" }, [
    { type: "img", props: { src: dishSlot(item), width: u(width), height: u(height), style: { position: "absolute", top: 0, left: 0, width: u(width), height: u(height), objectFit: "cover" } } },
    box({ position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "space-between", padding: `${u(12)}px ${u(16)}px`, background: "rgba(0,0,0,0.62)", color: "#ffffff" }, [
      box({ flexDirection: "column", flex: 1 }, [text({ fontSize: u(13) }, "Menu unggulan"), text({ fontSize: u(22), fontWeight: 700, maxWidth: u(330), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, item.name)]),
      text({ fontSize: u(20), fontWeight: 700 }, rupiah(item.priceRupiah)),
    ]),
  ]);
}

function photoMenuLines(input: MenuBookInput, style: "b" | "c" | "d"): Line[] {
  const lines: Line[] = [];
  const featured = style === "d" ? input.menu.menuItems.find((item) => item.id === input.featuredItemId && item.available && hasPhotoUrl(item.imageSrc) && item.hasDishPhoto) : undefined;
  if (featured) lines.push({ height: FEATURED_PX, node: featuredNode(featured) });
  for (const { category, items } of categoriesWithItems(input)) {
    const rest = items.filter((item) => item !== featured);
    if (rest.length === 0) continue;
    lines.push(categoryHeading(input, category.name));
    if (style === "b") {
      for (let i = 0; i < rest.length; i += 2) {
        lines.push({ height: CARD_H + CARD_GAP, node: box({ gap: u(CARD_GAP), height: u(CARD_H), marginTop: u(CARD_GAP) }, rest.slice(i, i + 2).map(cardNode)) });
      }
    } else {
      for (const item of rest) lines.push({ height: style === "c" ? ROW_C_PX : ROW_D_PX, node: rowNode(item, style === "c" ? 76 : 60, style === "c", style === "c" ? ROW_C_PX : ROW_D_PX) });
    }
  }
  return lines;
}

function groupRule(group: ModifierGroup): string {
  return `${group.minSelections > 0 ? "Wajib · " : ""}${group.maxSelections <= 1 ? "Pilih 1" : `Pilih sampai ${group.maxSelections}`}`;
}

function groupLines(groups: ModifierGroup[], depth: number, accent: string, photos: boolean): Line[] {
  if (depth > MAX_DEPTH) return [];
  const lines: Line[] = [];
  const indent = u((depth - 1) * 18);
  for (const group of groups) {
    lines.push({
      height: GROUP_PX,
      keepWithNext: true,
      node: box({ alignItems: "center", height: u(GROUP_PX), marginLeft: indent, paddingLeft: u(8), borderLeft: `${u(3)}px solid ${accent}`, gap: u(8) }, [
        text({ fontSize: u(15), fontWeight: 700, color: INK }, group.name),
        text({ fontSize: u(13), color: group.minSelections > 0 ? DANGER : MUTED }, groupRule(group)),
      ]),
    });
    for (const option of group.modifierOptions) {
      const height = photos ? OPTION_PHOTO_PX : OPTION_PX;
      const thumb = photos ? [photoBox(slotSrc(hasPhotoUrl(option.images?.[0] ?? null) ? option.images![0] : null, "option", optionArtOf(option.artKind)), 30, 30, 8)] : [];
      lines.push({
        height,
        node: box({ alignItems: "center", justifyContent: "space-between", height: u(height), marginLeft: indent + u(14), paddingLeft: u(10), borderLeft: `${u(1)}px solid #cfc8bf`, gap: u(10) }, [
          ...thumb,
          text({ fontSize: u(14), color: INK, flex: 1 }, option.name),
          ...(option.priceDeltaRupiah > 0 ? [text({ fontSize: u(14), fontWeight: 700, color: INK }, `+${rupiah(option.priceDeltaRupiah)}`)] : []),
        ]),
      });
      if (option.modifierGroups?.length) lines.push(...groupLines(option.modifierGroups, depth + 1, accent, photos));
    }
  }
  return lines;
}

function customLines(input: MenuBookInput, photos: boolean): Line[] {
  const lines: Line[] = [];
  const order = new Map(input.menu.categories.map((category, index) => [category.id, index]));
  const items = input.menu.menuItems
    .filter((item) => item.available && item.modifierGroups.length > 0)
    .sort((a, b) => (order.get(a.categoryId) ?? 0) - (order.get(b.categoryId) ?? 0));
  for (const item of items) {
    if (photos) {
      lines.push({ height: CUSTOM_ITEM_PHOTO_PX, keepWithNext: true, node: box({ alignItems: "center", gap: u(12), height: u(CUSTOM_ITEM_PHOTO_PX), paddingTop: u(12), fontSize: u(20), fontWeight: 700, color: INK }, [photoBox(dishSlot(item), 44, 44, 10), item.name]) });
    } else {
      lines.push({ height: CUSTOM_ITEM_PX, keepWithNext: true, node: box({ height: u(CUSTOM_ITEM_PX), paddingTop: u(16), fontSize: u(20), fontWeight: 700, color: INK }, item.name) });
    }
    lines.push(...groupLines(item.modifierGroups, 1, input.palette.accent, photos));
  }
  return lines;
}

function frame(input: MenuBookInput, body: BookNode[], pageNumber: number, pageCount: number): BookNode {
  const p = input.palette;
  const initial = [...input.store.name.trim()][0]?.toUpperCase() ?? "";
  const logoStyle = { width: u(64), height: u(64), borderRadius: u(16), background: "#fff" };
  const logo: BookNode = hasPhotoUrl(input.store.logoUrl)
    ? { type: "img", props: { src: input.store.logoUrl, width: u(64), height: u(64), style: { ...logoStyle, objectFit: "cover" } } }
    : box({ ...logoStyle, alignItems: "center", justifyContent: "center", fontSize: u(30), fontWeight: 700, color: p.primaryText }, initial);
  return box({ flexDirection: "column", width: u(PAGE_WIDTH), height: u(PAGE_HEIGHT), background: "#fff", color: INK, fontFamily: "Figtree" }, [
    box({ alignItems: "center", gap: u(16), height: u(HEADER_PX), padding: `0 ${u(28)}px`, background: p.primary, color: p.onPrimary }, [
      logo,
      box({ flexDirection: "column", flex: 1 }, [
        text({ fontSize: u(26), fontWeight: 700 }, input.store.name),
        ...(input.store.address ? [text({ fontSize: u(13), marginTop: u(4) }, input.store.address)] : []),
      ]),
    ]),
    box({ flexDirection: "column", height: u(BODY_PX), padding: `0 ${u(28)}px`, overflow: "hidden" }, body),
    box({ alignItems: "center", justifyContent: "space-between", height: u(FOOTER_PX), padding: `0 ${u(28)}px`, fontSize: u(13), color: MUTED, borderTop: `${u(1)}px solid #e3ddd5` }, [
      text({}, input.store.name),
      text({}, `${pageNumber}/${pageCount}`),
    ]),
  ]);
}

const heading = (value: string, color: string) => text({ fontSize: u(22), fontWeight: 700, color, paddingTop: u(28), paddingBottom: u(8) }, value);
const paragraph = (value: string) => text({ fontSize: u(16), lineHeight: 1.5, marginTop: u(8) }, value);

const COVER_HEADING_PX = 70;
const COVER_ROW_PX = 46;

/** The category list, cut into pages like the menu: a long list never loses its tail. */
function coverPages(input: MenuBookInput): BookNode[][] {
  const lines: Line[] = [{ height: COVER_HEADING_PX, keepWithNext: true, node: heading("Buku menu", input.palette.primaryText) }];
  for (const category of input.menu.categories) {
    const count = input.menu.menuItems.filter((item) => item.categoryId === category.id).length;
    if (count === 0) continue;
    lines.push({
      height: COVER_ROW_PX,
      node: box({ alignItems: "center", justifyContent: "space-between", height: u(COVER_ROW_PX), fontSize: u(20), borderBottom: `${u(1)}px dashed ${DOTS}`, gap: u(12) }, [
        text({ maxWidth: u(380), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, category.name),
        text({ whiteSpace: "nowrap" }, `${count} menu`),
      ]),
    });
  }
  return paginate(lines);
}

function lastBody(input: MenuBookInput): BookNode[] {
  const color = input.palette.primaryText;
  return [
    ...(input.orderModes.length > 0 ? [heading("Cara pesan", color), paragraph(input.orderModes.join(" · "))] : []),
    ...(input.hoursText ? [heading("Jam buka", color), paragraph(input.hoursText.slice(0, MAX_HOURS_CHARS))] : []),
    heading("Mau pesan?", color),
    paragraph("Balas dengan nama menu yang Kakak mau, atau tulis PESAN."),
  ];
}

/** Builds the book of one branch. A branch with no menu gets the cover and the last page only. */
export function buildMenuBook(input: MenuBookInput): MenuBook {
  const bodies: { kind: MenuBookPageKind; body: BookNode[] }[] = coverPages(input).map((body) => ({ kind: "cover" as const, body }));
  const style = input.style ?? "a";
  for (const page of paginate(style === "a" ? menuLines(input) : photoMenuLines(input, style))) bodies.push({ kind: "menu", body: page });
  for (const page of paginate(customLines(input, style !== "a"))) bodies.push({ kind: "custom", body: page });
  bodies.push({ kind: "last", body: lastBody(input) });
  const pages = bodies.map((page, index) => ({ kind: page.kind, tree: frame(input, page.body, index + 1, bodies.length) }));
  const fingerprint = createHash("sha256").update(JSON.stringify(pages.map((page) => page.tree))).digest("hex");
  return { pages, photoUrls: [...new Set(slotsOf(pages.map((page) => page.tree)).flatMap((slot) => (slot.url ? [slot.url] : [])))], fingerprint };
}

interface Slot {
  url: string | null;
  scope: "dish" | "option";
  art: ArtKind | OptionArtKind;
}

const parseSlot = (src: string | undefined): Slot | null => {
  if (!src?.startsWith(SLOT_PREFIX)) return null;
  try {
    return JSON.parse(src.slice(SLOT_PREFIX.length)) as Slot;
  } catch {
    return null;
  }
};

const childrenOf = (node: BookNode): Child[] => (node.props.children === undefined ? [] : Array.isArray(node.props.children) ? node.props.children : [node.props.children]);

function slotsOf(trees: BookNode[]): Slot[] {
  const found: Slot[] = [];
  const walk = (node: BookNode) => {
    const slot = parseSlot(node.props.src);
    if (slot) found.push(slot);
    for (const child of childrenOf(node)) if (typeof child !== "string") walk(child);
  };
  trees.forEach(walk);
  return found;
}

/** What the pages need to be drawn: the fetched photos by address (as data addresses), and the brand accent for the default pictures. */
export interface MenuBookAssets {
  photos: ReadonlyMap<string, string>;
  accent: string;
}

/** The default picture of a kind as an image address; the motif is the design's, with the brand accent put in. */
function artDataUri(scope: "dish" | "option", art: string, accent: string): string {
  const dish = scope === "dish";
  const markup = dish ? DISH_ART_MARKUP[art as ArtKind] ?? DISH_ART_MARKUP.umum : OPTION_ART_MARKUP[art as OptionArtKind] ?? OPTION_ART_MARKUP.umum;
  const [w, h] = dish ? [1200, 900] : [96, 96];
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}' width='${w}' height='${h}'>` +
    `<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#EFE8DA'/><stop offset='1' stop-color='#E4DAC7'/></linearGradient></defs>` +
    `<rect width='${w}' height='${h}' fill='url(#g)'/><g transform='${dish ? "translate(600 440) scale(4.2)" : "translate(48 48)"}'>${withAccent(markup, accent)}</g></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** The tree with every photo slot turned into a real image: the fetched photo, or the default picture when there is none. */
function resolveSlots(node: BookNode, assets: MenuBookAssets): BookNode {
  const slot = parseSlot(node.props.src);
  const children = node.props.children === undefined ? undefined : Array.isArray(node.props.children) ? node.props.children.map((child) => (typeof child === "string" ? child : resolveSlots(child, assets))) : typeof node.props.children === "string" ? node.props.children : resolveSlots(node.props.children, assets);
  const src = slot ? ((slot.url ? assets.photos.get(slot.url) : undefined) ?? artDataUri(slot.scope, slot.art, assets.accent)) : node.props.src;
  return { type: node.type, props: { ...node.props, ...(src !== undefined ? { src } : {}), ...(children !== undefined ? { children } : {}) } };
}

/** Read from the project folder (the standalone build copies them there, see `outputFileTracingIncludes` in next.config.ts). */
const FONT_DIR = ["src", "server", "order", "wa", "fonts"];
const FONT_FILES = [
  { weight: 400 as const, name: "figtree-latin-400-normal.woff" },
  { weight: 700 as const, name: "figtree-latin-700-normal.woff" },
];

let fonts: Promise<{ name: string; data: Buffer; weight: 400 | 700 }[]> | null = null;

/** Draws one page as a 1080x1920 PNG. The fonts ship with the code; nothing is fetched. */
export async function renderMenuBookPage(page: MenuBookPage, assets: MenuBookAssets = { photos: new Map(), accent: "#2E5F50" }): Promise<Uint8Array> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  fonts ??= Promise.all(FONT_FILES.map(async (file) => ({ name: "Figtree", data: await readFile(join(process.cwd(), ...FONT_DIR, file.name)), weight: file.weight })));
  const { ImageResponse } = await import("next/og");
  const response = new ImageResponse(resolveSlots(page.tree, assets) as unknown as React.ReactElement, { width: u(PAGE_WIDTH), height: u(PAGE_HEIGHT), fonts: await fonts });
  return new Uint8Array(await response.arrayBuffer());
}
