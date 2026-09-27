import type { MenuDraft } from "@/server/menu/draft";

export type MenuFileType = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";

export interface MenuFile {
  mediaType: MenuFileType;
  data: Buffer;
}

/** AI help for the menu. Implementations live behind this interface so the provider can change. */
export interface MenuAssistant {
  /** Reads a photo or PDF of an existing menu. Output is unvalidated and passes through `parseMenuDraft`. */
  extractMenu(files: MenuFile[]): Promise<unknown>;
  /** Drafts a short description from what the merchant already entered. Output passes through `parseDescription`. */
  describeDish(dish: DishContext): Promise<unknown>;
  /** Suggests customization groups for a dish. Output passes through `parseSuggestedGroups`. */
  suggestCustomizations(dish: DishContext): Promise<unknown>;
}

/** What the merchant already entered about a dish; the AI works only from this. */
export interface DishContext {
  merchantName: string;
  name: string;
  category: string | null;
  description: string | null;
  existingGroups: { name: string; options: string[] }[];
}

export class MenuAssistantError extends Error {}

/** Shown when a merchant has used today's AI calls (see rateRule in src/server/limits.ts). */
export const AI_LIMIT_MESSAGE = "Batas pemakaian AI hari ini sudah habis. Coba lagi besok, atau isi manual dulu.";

export const MENU_FILE_TYPES: readonly MenuFileType[] = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

/** The menu file type its first bytes show, or null for anything else. */
export function sniffMenuFileType(data: Uint8Array): MenuFileType | null {
  const starts = (...bytes: number[]) => bytes.every((b, i) => data[i] === b);
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  // RIFF....WEBP
  if (starts(0x52, 0x49, 0x46, 0x46) && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return "image/webp";
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  return null;
}
/** Total size of one upload. The server action body limit in next.config.ts is set just above it. */
export const MENU_FILES_MAX_BYTES = 10 * 1024 * 1024;
export const MENU_FILES_MAX = 5;

export type { MenuDraft };
