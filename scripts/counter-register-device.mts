// Registers a Servana Counter device for a store and prints its one-time pairing code (valid 24 hours),
// until Servana Studio has a page for it. With --reset, gives an existing device a new code and signs
// the old one out.
//
//   npm run counter:register-device -- --merchant nostro-cafe --store TBT --code POS-01 --name "Kasir depan"
//   npm run counter:register-device -- --merchant nostro-cafe --store TBT --code POS-01 --reset
import { parseArgs } from "node:util";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { registerCounterDevice, resetDevicePairing } from "../src/server/counter/auth.ts";
import type { DB } from "../src/server/db/types.ts";

const { values } = parseArgs({
  options: {
    merchant: { type: "string" },
    store: { type: "string" },
    code: { type: "string" },
    name: { type: "string" },
    reset: { type: "boolean", default: false },
  },
});

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
if (!values.merchant || !values.store || !values.code || (!values.name && !values.reset)) {
  console.error("Required: --merchant <slug> --store <store code> --code <device code>, and --name or --reset.");
  process.exit(1);
}

const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString }) }) });
try {
  const store = await db
    .selectFrom("stores as s")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .select(["s.id as storeId", "m.id as merchantId"])
    .where("m.slug", "=", values.merchant)
    .where("s.code", "=", values.store)
    .where("s.deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) throw new Error(`No store "${values.store}" for merchant "${values.merchant}".`);

  if (values.reset) {
    const device = await db
      .selectFrom("ordering_devices")
      .select("id")
      .where("store_id", "=", store.storeId)
      .where("code", "=", values.code)
      .executeTakeFirst();
    if (!device) throw new Error(`No device "${values.code}" at that store.`);
    const reset = await resetDevicePairing(db, { merchantId: store.merchantId, deviceId: device.id });
    console.log(`Pairing code for ${values.code}: ${reset.pairingCode} (until ${reset.expiresAt.toISOString()})`);
  } else {
    const registered = await registerCounterDevice(db, { merchantId: store.merchantId, storeId: store.storeId, code: values.code, name: values.name! });
    console.log(`Pairing code for ${values.code}: ${registered.pairingCode} (until ${registered.expiresAt.toISOString()})`);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
