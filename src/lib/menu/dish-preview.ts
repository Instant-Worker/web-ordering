/*
 * The dish as a guest would get it from Servana Order, built from what staff have typed in Studio
 * before they save. It mirrors how `loadMenuSnapshot` (src/server/order/menu.ts) builds a MenuItem,
 * so the preview can use the real guest row and sheet.
 */
import type { ArtKind } from "./art-kind";
import { parseRupiah } from "@/server/menu/validation";
import type { MenuItem, ModifierGroup } from "@/types/ordering";
import { GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";
import { optionPriceSpan, type ReusableGroup } from "./reusable-groups";
import { pickCapacity } from "./selection-rule";

export interface PreviewOption {
  id: string;
  name: string;
  nameEn: string | null;
  priceDelta: number;
  /** Picked when the sheet opens ("Langsung terpilih") and how many times one portion may take it ("Boleh diambil berapa kali"), as on the guest page (#526). */
  isDefault?: boolean;
  maxQty?: number;
  /** Guests do not see an option whose dish is switched off. */
  isActive: boolean;
  /** The sample-picture kind of the option dish's category (ORD2-15b); absent means "umum". */
  artKind?: ArtKind;
  /** The highest extra at any store or channel, when that differs from `priceDelta` (quick add's copied groups). */
  storePriceMax?: number;
  /**
   * The saved customizations of the option's own dish, level 2 and deeper, as the guest menu builds them
   * (`buildModifierTree`, #364). `complete` false means a guest could not finish them, so the option is hidden.
   */
  below?: { groups: ModifierGroup[]; complete: boolean };
}

export interface PreviewGroup {
  id: string;
  name: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
  options: PreviewOption[];
}

export interface DishDraft {
  id: string;
  merchantId: string;
  name: string;
  nameEn: string | null;
  description: string | null;
  descriptionEn: string | null;
  /** Null while the price field holds something that is not a rupiah amount. */
  price: number | null;
  isActive: boolean;
  photoUrl: string | null;
  /** The sample-picture kind of the dish's category, shown while it has no photo (ORD2-15b); absent means "umum". */
  artKind?: ArtKind;
  groups: PreviewGroup[];
}

/** A form's fields in order, every value of a repeated name kept (the new-group option rows). */
export type FormEntries = [name: string, value: string][];

/** Shown in place of an empty name so the sheet keeps its shape. */
export const UNNAMED_DISH = "Nama menu";

const text = (value: string | undefined) => (value?.trim() ? value.trim() : null);

/**
 * The guest menu item for a draft: inactive options hidden, and options whose own required choices cannot
 * be filled; sold out when a required group cannot be filled. Levels below 1 come from what is saved.
 */
export function guestItem(draft: DishDraft): MenuItem {
  const allGroups = draft.groups.map((group) => ({
    id: group.id,
    name: group.name,
    nameEn: group.nameEn ?? undefined,
    helperText: "",
    minSelections: group.minSelect,
    maxSelections: group.maxSelect,
    modifierOptions: group.options
      .filter((option) => option.isActive && option.below?.complete !== false)
      .map((option) => ({
        id: option.id,
        name: option.name,
        nameEn: option.nameEn ?? undefined,
        priceDeltaRupiah: option.priceDelta,
        // The same caps as `buildModifierTree`, so the preview matches the guest page.
        ...(Math.min(option.maxQty ?? 1, GUEST_OPTION_QTY_MAX) > 1 ? { maxQty: Math.min(option.maxQty!, GUEST_OPTION_QTY_MAX) } : {}),
        ...(option.isDefault ? { isDefault: true as const } : {}),
        ...(option.artKind && option.artKind !== "umum" ? { artKind: option.artKind } : {}),
        ...(option.below?.groups.length ? { modifierGroups: option.below.groups } : {}),
      })),
  }));
  // As on the guest menu (#543): an optional group with nothing left to pick is not shown.
  const modifierGroups = allGroups.filter((group) => group.modifierOptions.length > 0 || group.minSelections > 0);
  const name = draft.name.trim() || UNNAMED_DISH;
  return {
    id: draft.id,
    tenantId: draft.merchantId,
    categoryId: "preview",
    section: "",
    name,
    nameEn: draft.nameEn ?? undefined,
    description: draft.description ?? undefined,
    descriptionEn: draft.descriptionEn ?? undefined,
    // Display only, never a price to charge: checkout prices come from the database (ADR-007 rules).
    // An unreadable price draws as Rp0 here; dishNotes says so above the phone and quick add will not save it.
    priceRupiah: draft.price ?? 0,
    // The guest menu picks the tone and motion by the dish's place in its category; one fixed pair is
    // enough for a single dish and only shows where there is no photo.
    artworkTone: "terracotta",
    imageSrc: draft.photoUrl ?? "",
    imageAlt: name,
    imageSource: "MERCHANT",
    hasDishPhoto: Boolean(draft.photoUrl),
    ...(draft.artKind && draft.artKind !== "umum" ? { artKind: draft.artKind } : {}),
    animationVariant: "drift",
    available: modifierGroups.every((group) => pickCapacity(group.modifierOptions) >= group.minSelections),
    modifierGroups,
  };
}

function count(value: string | undefined, fallback: number) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** Reads one of the dish editor's forms into the draft; forms the preview does not show are ignored. */
export function applyDishForm(draft: DishDraft, entries: FormEntries): DishDraft {
  const fields = new Map(entries);
  const all = (name: string) => entries.filter(([key]) => key === name).map(([, value]) => value);
  const groupId = fields.get("groupId");
  const optionId = fields.get("optionId");

  if (optionId && fields.has("priceDelta")) {
    const typed = fields.get("priceDelta")!;
    const price = typed.trim() === "" ? { ok: true as const, value: 0 } : parseRupiah(typed, { allowNegative: true });
    return {
      ...draft,
      groups: draft.groups.map((group) => ({
        ...group,
        options: group.options.map((option) =>
          option.id !== optionId
            ? option
            : {
                ...option,
                priceDelta: price.ok ? price.value : option.priceDelta,
                nameEn: fields.has("childNameEn") ? text(fields.get("childNameEn")) : option.nameEn,
              },
        ),
      })),
    };
  }

  if (groupId && fields.has("minSelect")) {
    return {
      ...draft,
      groups: draft.groups.map((group) =>
        group.id !== groupId
          ? group
          : {
              ...group,
              name: text(fields.get("name")) ?? group.name,
              nameEn: fields.has("nameEn") ? text(fields.get("nameEn")) : group.nameEn,
              minSelect: count(fields.get("minSelect"), group.minSelect),
              maxSelect: Math.max(1, count(fields.get("maxSelect"), group.maxSelect)),
            },
      ),
    };
  }

  // The "Tambah grup pilihan" form: shown as the last group once it has a name and a choice.
  if (!groupId && fields.has("minSelect") && fields.has("optionName")) {
    const name = text(fields.get("name"));
    const prices = all("optionPrice");
    const options = all("optionName").flatMap((optionName, index): PreviewOption[] => {
      if (!optionName.trim()) return [];
      const price = (prices[index] ?? "").trim() === "" ? null : parseRupiah(prices[index], { allowNegative: true });
      return [{ id: `new-option-${index}`, name: optionName.trim(), nameEn: null, priceDelta: price?.ok ? price.value : 0, isActive: true }];
    });
    if (!name || options.length === 0) return draft;
    const group: PreviewGroup = {
      id: "new-group",
      name,
      nameEn: text(fields.get("nameEn")),
      minSelect: count(fields.get("minSelect"), 0),
      maxSelect: Math.max(1, count(fields.get("maxSelect"), 1)),
      options,
    };
    return { ...draft, groups: [...draft.groups, group] };
  }

  if (!groupId && fields.has("basePrice") && fields.has("name")) {
    const price = parseRupiah(fields.get("basePrice")!);
    return {
      ...draft,
      name: fields.get("name")!,
      description: text(fields.get("description")),
      nameEn: fields.has("nameEn") ? text(fields.get("nameEn")) : draft.nameEn,
      descriptionEn: fields.has("descriptionEn") ? text(fields.get("descriptionEn")) : draft.descriptionEn,
      price: price.ok ? price.value : null,
      isActive: fields.get("isActive") === "on",
    };
  }
  return draft;
}

/** True when the preview would show the same thing for both drafts. */
export const sameDishDraft = (a: DishDraft, b: DishDraft) => JSON.stringify(a) === JSON.stringify(b);

/** The quick-add form as a draft: name, price and the picked groups (`groupIds`, in the order shown). */
export function quickAddDraft(merchantId: string, entries: FormEntries, groups: ReusableGroup[], photoUrl: string | null): DishDraft {
  const fields = new Map(entries);
  const picked = new Set(entries.filter(([key]) => key === "groupIds").map(([, value]) => value));
  const price = parseRupiah(fields.get("basePrice") || "0");
  return {
    id: "quick-add",
    merchantId,
    name: fields.get("name") ?? "",
    nameEn: null,
    description: null,
    descriptionEn: null,
    price: price.ok ? price.value : null,
    isActive: true,
    photoUrl,
    groups: groups
      .filter((group) => picked.has(group.id))
      .map((group) => ({
        ...group,
        options: group.options.map(({ overrides, ...option }) => {
          const span = optionPriceSpan({ priceDelta: option.priceDelta, overrides });
          return { ...option, id: `${group.id}:${option.childDishId}`, storePriceMax: span.max !== option.priceDelta ? span.max : undefined };
        }),
      })),
  };
}
