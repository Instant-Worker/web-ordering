/** Size limits for bulk menu edit (ORD2-09). ASSUMPTION until menu sizes of Nostro and the next merchants are checked. */
export const BULK_PASTE_MAX_BYTES = 256 * 1024;
export const BULK_MAX_ROWS = 500;
export const BULK_MAX_CHANGES = 3000;
export const BULK_MAX_COLUMNS = 40;
export const BULK_CELL_MAX_CHARS = 500;
export const BULK_AI_OPEN_MAX = 20;
export const BULK_AI_TTL_DAYS = 7;
/** Per row: a dish sits in few categories, and a row names few store/channel pairs. */
export const BULK_MAX_CATEGORIES_PER_ROW = 20;
export const BULK_MAX_STORES_PER_ROW = 100;
