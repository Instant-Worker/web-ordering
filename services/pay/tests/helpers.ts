import path from "node:path";
import { Client } from "pg";
import { createFakeAdapter } from "../src/adapters/fake.ts";
import { createApp } from "../src/app.ts";
import { hashSecret, loadKeys } from "../src/auth.ts";
import { createDb, type Db } from "../src/db.ts";
import type { Deps } from "../src/deps.ts";
import type { DeliveryRequest } from "../src/outbound.ts";
import { migrate } from "../src/migrate.ts";

export const BASE_URL = process.env.TEST_DATABASE_URL;
export const MERCHANT = "00000000-0000-7000-8000-0000000000a1";
export const OTHER_MERCHANT = "00000000-0000-7000-8000-0000000000a2";
export const STORE = "00000000-0000-7000-8000-0000000000b1";
export const OTHER_STORE = "00000000-0000-7000-8000-0000000000b2";
export const CLIENT = "00000000-0000-7000-8000-0000000000c1";
export const OTHER_CLIENT = "00000000-0000-7000-8000-0000000000c2";
export const SECRET = "test-secret";
const CONFIG = "00000000-0000-7000-8000-0000000000f1";

export interface World {
  db: Db;
  deps: Deps;
  fake: ReturnType<typeof createFakeAdapter>;
  clock: { now: Date };
  call: (method: string, url: string, opts?: { body?: unknown; key?: string; token?: string | null; as?: "main" | "other" }) => Promise<{ status: number; body: any }>;
  /** What the fake outgoing webhook endpoint received, and what it answers next (a status, or an Error for a network failure). */
  sink: { calls: DeliveryRequest[]; answer: number | Error };
  close: () => Promise<void>;
}

/** A database of its own (dropped at the end), migrated and seeded, with a fake gateway and a clock the test moves. */
export async function makeWorld(name: string): Promise<World> {
  const dbName = `pay_test_${name}_${process.pid}`;
  const admin = new Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const url = new URL(BASE_URL!);
  url.pathname = `/${dbName}`;
  const raw = new Client({ connectionString: url.toString() });
  await raw.connect();
  await migrate(raw, path.join(import.meta.dirname, "../db/migrations"));
  await raw.end();

  const db = createDb(url.toString());
  const fake = createFakeAdapter();
  const clock = { now: new Date("2026-11-10T12:00:00Z") };
  const sink: World["sink"] = { calls: [], answer: 200 };
  const deps: Deps = {
    db,
    adapters: { fake: fake.adapter },
    now: () => clock.now,
    deliver: async (req) => {
      sink.calls.push(req);
      if (sink.answer instanceof Error) throw sink.answer;
      return { status: sink.answer };
    },
    secretsKey: Buffer.alloc(32, 7),
  };
  const secretHash = await hashSecret(SECRET);
  await db.insertInto("merchants").values([{ merchant_id: MERCHANT, slug: "m1", name: "M1" }, { merchant_id: OTHER_MERCHANT, slug: "m2", name: "M2" }]).execute();
  await db.insertInto("stores").values([{ store_id: STORE, merchant_id: MERCHANT, name: "S1" }, { store_id: OTHER_STORE, merchant_id: OTHER_MERCHANT, name: "S2" }]).execute();
  await db.insertInto("clients").values([{ client_id: CLIENT, name: "order", secret_hash: secretHash }, { client_id: OTHER_CLIENT, name: "counter", secret_hash: secretHash }]).execute();
  await db.insertInto("client_grants").values([{ client_id: CLIENT, merchant_id: MERCHANT }, { client_id: OTHER_CLIENT, merchant_id: OTHER_MERCHANT }]).execute();
  await db.insertInto("provider_configs").values({ provider_config_id: CONFIG, merchant_id: MERCHANT, provider: "fake", environment: "sandbox", status: "active" }).execute();
  await db.insertInto("enabled_methods").values([
    { enabled_method_id: "00000000-0000-7000-8000-0000000000e1", merchant_id: MERCHANT, provider_config_id: CONFIG, method: "qris" },
    { enabled_method_id: "00000000-0000-7000-8000-0000000000e2", merchant_id: MERCHANT, provider_config_id: CONFIG, method: "va_bca" },
  ]).execute();

  const app = createApp(deps, loadKeys());
  const tokens: Record<string, string> = {};
  const call: World["call"] = async (method, path_, opts = {}) => {
    const who = opts.as === "other" ? OTHER_CLIENT : CLIENT;
    let token = opts.token;
    if (token === undefined) {
      tokens[who + clock.now.getTime()] ??= ((await (await app.request("/v1/auth/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: who, client_secret: SECRET }) })).json()) as { access_token: string }).access_token;
      token = tokens[who + clock.now.getTime()];
    }
    const res = await app.request(path_, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(opts.key ? { "idempotency-key": opts.key } : {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    db,
    deps,
    fake,
    clock,
    sink,
    call,
    close: async () => {
      await db.destroy();
      await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
      await admin.end();
    },
  };
}

let n = 0;
/** A valid create-payment body; each call gets a new reference unless one is given. */
export function paymentBody(over: Record<string, unknown> = {}) {
  return { merchant_id: MERCHANT, reference: `order-${++n}`, amount: 54_500, method: "qris", ...over };
}
