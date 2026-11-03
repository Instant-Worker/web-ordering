import "server-only";
import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { CsvError, decodeCsv } from "@/lib/recon/csv";
import { UPLOAD_MAX_BYTES } from "@/lib/recon/limits";
import { normalizeReport, readColumnMap, type ColumnMap, type Normalized, type ReportKind } from "@/lib/recon/settlement";
import type { DB } from "@/server/db/types";
import { MIDTRANS_PRESETS, MIDTRANS_SOURCE } from "@/server/payments/midtrans/recon-presets";
import { ReconError } from "./level1";

/*
 * Upload of a settlement report (ADR-089 part b). The raw file is never kept: only its sha256, the normalized
 * lines and the column map used. Two layers of idempotency: the file hash (the same file again writes nothing)
 * and the row hash (overlapping files do not double a row). One transaction per upload, under an advisory lock
 * per merchant and kind, so two uploads at once cannot race. Every query names the merchant of the session.
 */

export interface UploadActor {
  merchantId: string;
  membershipId: string;
}

export interface UploadResult {
  duplicateFile: { at: Date } | null;
  rowCount: number;
  added: number;
  /** Rows whose content was already stored (an overlapping file, or the same row twice in this one). */
  skipped: number;
  errorCount: number;
  errors: { row: number; reason: string }[];
}

const wrap = <T,>(fn: () => T): T => {
  try {
    return fn();
  } catch (error) {
    if (error instanceof CsvError) throw new ReconError(error.message);
    throw error;
  }
};

/** The map staff last used for this kind, else the preset (data, marked as an assumption on the screen). */
export async function savedMap(db: Kysely<DB>, merchantId: string, kind: ReportKind): Promise<{ map: ColumnMap; saved: boolean }> {
  const row = await db.selectFrom("recon_column_maps").select("map").where("merchant_id", "=", merchantId).where("source", "=", MIDTRANS_SOURCE).where("report_kind", "=", kind).executeTakeFirst();
  const map = row ? readColumnMap(row.map) : null;
  return map ? { map, saved: true } : { map: MIDTRANS_PRESETS[kind], saved: false };
}

function checkFile(bytes: Uint8Array): string {
  if (bytes.length > UPLOAD_MAX_BYTES) throw new ReconError(`Berkas lebih dari ${UPLOAD_MAX_BYTES / 1024 / 1024} MB. Unggah per periode yang lebih pendek.`);
  return wrap(() => decodeCsv(bytes));
}

/** First rows as they would be stored, without writing anything. */
export function previewReport(bytes: Uint8Array, map: ColumnMap, kind: ReportKind): Normalized {
  const text = checkFile(bytes);
  return wrap(() => normalizeReport(text, map, MIDTRANS_SOURCE, kind));
}

export async function importReport(db: Kysely<DB>, actor: UploadActor, kind: ReportKind, bytes: Uint8Array, map: ColumnMap): Promise<UploadResult> {
  const text = checkFile(bytes);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const parsed = wrap(() => normalizeReport(text, map, MIDTRANS_SOURCE, kind));
  // A file with no usable row is refused and not remembered, so the same file can be sent again with a corrected map.
  if (parsed.lines.length === 0) {
    const first = parsed.errors[0];
    throw new ReconError(`Tidak ada baris yang bisa dibaca. ${first ? `Contoh, baris ke-${first.row}: ${first.reason}.` : ""} Periksa pemetaan kolom dan format angka.`);
  }
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`recon_upload:${actor.merchantId}:${MIDTRANS_SOURCE}:${kind}`}, 0))`.execute(trx);
    const same = await trx
      .selectFrom("recon_uploads")
      .select("created_at")
      .where("merchant_id", "=", actor.merchantId)
      .where("source", "=", MIDTRANS_SOURCE)
      .where("report_kind", "=", kind)
      .where("file_sha256", "=", sha)
      .executeTakeFirst();
    if (same) return { duplicateFile: { at: same.created_at }, rowCount: parsed.rowCount, added: 0, skipped: 0, errorCount: 0, errors: [] };

    const upload = await trx
      .insertInto("recon_uploads")
      .values({
        merchant_id: actor.merchantId, source: MIDTRANS_SOURCE, report_kind: kind, file_sha256: sha, byte_size: bytes.length, row_count: parsed.rowCount,
        error_count: parsed.errorCount, errors: JSON.stringify(parsed.errors), column_map: JSON.stringify(map), uploaded_by: actor.membershipId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    let added = 0;
    for (let i = 0; i < parsed.lines.length; i += 500) {
      const inserted = await trx
        .insertInto("recon_settlement_lines")
        .values(
          parsed.lines.slice(i, i + 500).map((l) => ({
            merchant_id: actor.merchantId, upload_id: upload.id, source: MIDTRANS_SOURCE, report_kind: kind, row_no: l.rowNo, row_hash: l.hash,
            provider_order_id: l.orderId, provider_transaction_id: l.transactionId, payment_type: l.paymentType, gross_amount: String(l.gross),
            fee_amount: l.fee === null ? null : String(l.fee), net_amount: l.net === null ? null : String(l.net), settled_on: l.settledOn, status_raw: l.statusRaw,
          })),
        )
        .onConflict((oc) => oc.columns(["merchant_id", "row_hash"]).doNothing())
        .returning("id")
        .execute();
      added += inserted.length;
    }
    const skipped = parsed.lines.length - added;
    await trx.updateTable("recon_uploads").set({ ok_count: added, duplicate_count: skipped }).where("merchant_id", "=", actor.merchantId).where("id", "=", upload.id).execute();
    await trx
      .insertInto("recon_column_maps")
      .values({ merchant_id: actor.merchantId, source: MIDTRANS_SOURCE, report_kind: kind, map: JSON.stringify(map), updated_by: actor.membershipId })
      .onConflict((oc) => oc.columns(["merchant_id", "source", "report_kind"]).doUpdateSet({ map: JSON.stringify(map), updated_by: actor.membershipId, updated_at: sql`now()` }))
      .execute();
    return { duplicateFile: null, rowCount: parsed.rowCount, added, skipped, errorCount: parsed.errorCount, errors: parsed.errors };
  });
}

/** When the newest report went in, and whether that was over 7 days ago (counted from created_at, no scheduled job). */
export async function lastUpload(db: Kysely<DB>, merchantId: string, now: Date = new Date()): Promise<{ at: Date | null; stale: boolean }> {
  const row = await db
    .selectFrom("recon_uploads")
    .select((eb) => eb.fn.max("created_at").as("at"))
    .where("merchant_id", "=", merchantId)
    .where("source", "=", MIDTRANS_SOURCE)
    .executeTakeFirstOrThrow();
  return { at: row.at, stale: !row.at || now.getTime() - row.at.getTime() > 7 * 86_400_000 };
}
