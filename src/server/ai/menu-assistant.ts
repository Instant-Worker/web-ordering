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
}

export class MenuAssistantError extends Error {}

export const MENU_FILE_TYPES: readonly MenuFileType[] = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
/** Total size of one upload. The server action body limit in next.config.ts is set just above it. */
export const MENU_FILES_MAX_BYTES = 10 * 1024 * 1024;
export const MENU_FILES_MAX = 5;

export type { MenuDraft };
