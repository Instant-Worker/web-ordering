/** Longest note on "tandai sudah dijelaskan"; the same limit as recon_resolutions.note. */
export const EXPLAIN_NOTE_MAX = 300;
/** Upload limits (plan 2026-11-03, "Keamanan"): bytes are counted on the received file, rows after the header. */
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const UPLOAD_MAX_ROWS = 50_000;
export const UPLOAD_MAX_COLUMNS = 60;
export const UPLOAD_MAX_CELL = 500;
/** Sample of rejected rows kept on the upload (row number and reason, never the cell text). */
export const UPLOAD_ERROR_SAMPLE = 200;
