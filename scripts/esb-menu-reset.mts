// Empties the Servana database and fills it with a merchant's menu captured from ESB web ordering
// (db/seeds/nostro-esb.json), its stores and accounts (issue #95). Every row is backed up to object
// storage first; without a stored, read-back backup nothing is deleted.
//
// In the production container (the image carries this as jobs/esb-menu-reset.mjs):
//   ESB_RESET_CONFIRM=reset-servana ESB_RESET_PASSWORD='…' node jobs/esb-menu-reset.mjs
// Locally, with no object storage, ESB_RESET_SKIP_BACKUP=1 skips the backup and the photos.
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import seed from "../db/seeds/nostro-esb.json" with { type: "json" };
import type { DB } from "../src/server/db/types";
import { copyEsbPhotos, dumpDatabase, resetAndSeedEsbMenu, verifyDump, type EsbMenuSeed } from "../src/server/seed/esb-menu";
import { getObjectStorage } from "../src/server/storage/object-storage";

const { DATABASE_URL, ESB_RESET_CONFIRM, ESB_RESET_PASSWORD, ESB_RESET_SKIP_BACKUP } = process.env;
if (!DATABASE_URL) throw new Error("DATABASE_URL is not set.");
if (ESB_RESET_CONFIRM !== "reset-servana") throw new Error("Set ESB_RESET_CONFIRM=reset-servana to delete every merchant and account.");
if (!ESB_RESET_PASSWORD) throw new Error("Set ESB_RESET_PASSWORD, the password every new account gets.");

const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: DATABASE_URL, max: 4 }) }) });
const storage = getObjectStorage();
try {
  let backedUp: string[] | null = null;
  if (storage) {
    const now = new Date();
    const { body, counts } = await dumpDatabase(db, now);
    const key = `backups/servana-${now.toISOString().replace(/[:.]/g, "-")}-before-esb-reset.json.gz`;
    await storage.put(key, new Uint8Array(body), "application/gzip");
    // The copy must come back whole and readable, with every table and row, before anything is deleted.
    const stored = await storage.read(key);
    if (!stored) throw new Error(`Backup ${key} cannot be read back; nothing was deleted.`);
    verifyDump(new Uint8Array(await stored.arrayBuffer()), counts);
    backedUp = Object.keys(counts);
    const rows = Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
    console.log(JSON.stringify({ backup: key, bytes: body.length, rows }));
  } else if (ESB_RESET_SKIP_BACKUP !== "1") {
    throw new Error("No object storage for the backup; nothing was deleted.");
  }

  const seeded = await resetAndSeedEsbMenu(db, seed as EsbMenuSeed, ESB_RESET_PASSWORD, backedUp);
  console.log(JSON.stringify({ reset: "done", merchantId: seeded.merchantId, stores: seeded.storeIds, dishes: Object.keys(seeded.dishIds).length }));
  if (storage) console.log(JSON.stringify(await copyEsbPhotos(db, storage, seed as EsbMenuSeed, seeded)));
} catch (error) {
  console.error(`ESB reset failed: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
