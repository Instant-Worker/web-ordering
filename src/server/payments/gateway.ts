import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { PaymentProvider } from "@/lib/integrations/payment-provider";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { accessibleStoreIds } from "@/server/stores/access";
import { MidtransPaymentProvider } from "./midtrans/adapter";
import { isMidtransEnvironment, midtransKeyProblem, snapScriptUrl, type MidtransEnvironment } from "./midtrans/config";
import { fetchTransport } from "./midtrans/transport";
import { PaymentConfigError, checkMerchantCoverage } from "./methods";
import { PayPaymentProvider, fetchPayTransport } from "./pay/client";
import { payConfigFromEnv } from "./pay/config";
import { SERVANA_PAY, gatewayCanTake, isGatewayOn } from "./providers";
import { decryptSecret, encryptSecret, secretsConfigured } from "./secrets";

/*
 * A merchant's own payment gateway account (ADR-034): one merchant-wide `integrations` row per
 * provider, with its public settings in `config` and its server key encrypted in
 * `integration_secrets`. This module is where a provider is chosen; ordering and payment code gets a
 * PaymentGateway and never sees which gateway it is or its keys.
 */

type Db = Kysely<DB> | Transaction<DB>;

const PROVIDER = "midtrans";

/** Studio's view of the account. The server key appears only as its last four characters. */
export interface GatewayAccount {
  integrationId: string;
  provider: "midtrans";
  enabled: boolean;
  environment: MidtransEnvironment;
  clientKey: string;
  merchantCode: string | null;
  serverKeyHint: string | null;
}

interface StoredConfig {
  environment: MidtransEnvironment;
  clientKey: string;
  merchantCode: string | null;
}

function readConfig(config: unknown): StoredConfig | null {
  const c = (config ?? {}) as Record<string, unknown>;
  if (!isMidtransEnvironment(c.environment) || typeof c.clientKey !== "string" || !c.clientKey) return null;
  return { environment: c.environment, clientKey: c.clientKey, merchantCode: typeof c.merchantCode === "string" && c.merchantCode ? c.merchantCode : null };
}

async function accountRow(db: Db, merchantId: string) {
  return db
    .selectFrom("integrations as i")
    .leftJoin("integration_secrets as s", (join) => join.onRef("s.integration_id", "=", "i.id").onRef("s.merchant_id", "=", "i.merchant_id"))
    .select(["i.id", "i.status", "i.config", "s.hint"])
    .where("i.merchant_id", "=", merchantId)
    .where("i.provider_code", "=", PROVIDER)
    .where("i.store_id", "is", null)
    .executeTakeFirst();
}

export async function getGatewayAccount(db: Db, merchantId: string): Promise<GatewayAccount | null> {
  const row = await accountRow(db, merchantId);
  const config = row ? readConfig(row.config) : null;
  if (!row || !config) return null;
  return { integrationId: row.id, provider: PROVIDER, enabled: row.status === "active", ...config, serverKeyHint: row.hint ?? null };
}

/** What a guest page may know: which gateway, its public client key and script. Null means pay-first channels are paid at the counter (ADR-034). */
export interface PublicGateway {
  provider: "midtrans" | "servana_pay";
  /** Empty for Servana Pay: the guest page draws a QR and loads no gateway script. */
  clientKey: string;
  scriptUrl: string;
  /** Whether this gateway can take a payment method (`payment_methods.code`). */
  canTake: (methodCode: string) => boolean;
}

/** The guest-facing gateway, or why there is none: "sandbox" when only sandbox keys block it (#336), else "none". */
export type PublicGatewayState = { gateway: PublicGateway; reason: null } | { gateway: null; reason: "none" | "sandbox" };

export async function publicGatewayState(db: Db, merchantId: string): Promise<PublicGatewayState> {
  // A key that cannot be decrypted here cannot take payments, so the page must not offer them.
  const on = await isGatewayOn(db, merchantId);
  // Servana Pay takes the payment as a QRIS the page draws itself (PAY-08b); it has no browser key or script.
  if (on?.providerCode === SERVANA_PAY) {
    return { gateway: { provider: SERVANA_PAY, clientKey: "", scriptUrl: "", canTake: (code) => gatewayCanTake(SERVANA_PAY, code) }, reason: null };
  }
  if (on?.providerCode !== PROVIDER) return { gateway: null, reason: "none" };
  const account = await getGatewayAccount(db, merchantId);
  if (!account) return { gateway: null, reason: "none" };
  // A sandbox account takes no money. In a production build a guest sent to it would believe they paid, so
  // it counts as no gateway and guests pay at the counter (#336). Only next dev and vitest keep sandbox.
  if (account.environment !== "production" && process.env.NODE_ENV === "production") return { gateway: null, reason: "sandbox" };
  return {
    gateway: { provider: PROVIDER, clientKey: account.clientKey, scriptUrl: snapScriptUrl(account.environment), canTake: (code) => gatewayCanTake(PROVIDER, code) },
    reason: null,
  };
}

export async function getPublicGateway(db: Db, merchantId: string): Promise<PublicGateway | null> {
  return (await publicGatewayState(db, merchantId)).gateway;
}

export type GatewayCredentials =
  | { provider: "midtrans"; environment: MidtransEnvironment; serverKey: string }
  // Servana Pay: the platform's own client (env), so nothing per merchant is stored.
  | { provider: "servana_pay"; merchantId: string };

export type ProviderFactory = (credentials: GatewayCredentials) => PaymentProvider;

export const defaultProviderFactory: ProviderFactory = (credentials) => {
  if (credentials.provider === SERVANA_PAY) {
    const config = payConfigFromEnv();
    if (!config) throw new PaymentConfigError("Servana Pay belum diatur di server ini.");
    return new PayPaymentProvider(config, credentials.merchantId, fetchPayTransport());
  }
  return new MidtransPaymentProvider({ environment: credentials.environment, serverKey: credentials.serverKey }, fetchTransport());
};

/** A merchant's gateway, ready to call. */
export interface PaymentGateway {
  integrationId: string;
  provider: PaymentProvider;
  canTake: (methodCode: string) => boolean;
}

/** The decrypted credentials of one of the merchant's gateway integrations, whatever its on/off state. */
export async function loadCredentials(db: Db, merchantId: string, integrationId: string): Promise<GatewayCredentials | null> {
  const row = await db
    .selectFrom("integrations as i")
    .leftJoin("integration_secrets as s", (join) => join.onRef("s.integration_id", "=", "i.id").onRef("s.merchant_id", "=", "i.merchant_id"))
    .select(["i.id", "i.provider_code", "i.config", "s.ciphertext"])
    .where("i.id", "=", integrationId)
    .where("i.merchant_id", "=", merchantId)
    .where("i.provider_code", "in", [PROVIDER, SERVANA_PAY])
    .executeTakeFirst();
  if (!row) return null;
  if (row.provider_code === SERVANA_PAY) return payConfigFromEnv() ? { provider: SERVANA_PAY, merchantId } : null;
  const config = readConfig(row.config);
  if (!config || !row.ciphertext) return null;
  return { provider: PROVIDER, environment: config.environment, serverKey: decryptSecret(row.ciphertext, row.id) };
}

/**
 * The gateway for an existing payment, looked up by its integration. It stays usable after the
 * merchant switches the account off, so payments already started can still be verified.
 */
export async function loadGatewayById(db: Db, merchantId: string, integrationId: string, factory: ProviderFactory = defaultProviderFactory): Promise<PaymentGateway | null> {
  const credentials = await loadCredentials(db, merchantId, integrationId);
  return credentials ? gatewayFrom(integrationId, credentials, factory) : null;
}

export function gatewayFrom(integrationId: string, credentials: GatewayCredentials, factory: ProviderFactory = defaultProviderFactory): PaymentGateway {
  return { integrationId, provider: factory(credentials), canTake: (code) => gatewayCanTake(credentials.provider, code) };
}

/** The gateway that takes new payments for the merchant, or null when none is switched on. */
export async function loadActiveGateway(db: Db, merchantId: string, factory: ProviderFactory = defaultProviderFactory): Promise<PaymentGateway | null> {
  const on = await isGatewayOn(db, merchantId);
  if (!on) return null;
  return loadGatewayById(db, merchantId, on.integrationId, factory);
}

export interface MidtransAccountInput {
  enabled: boolean;
  environment: string;
  clientKey: string;
  /** Blank keeps the stored key. */
  serverKey: string;
  merchantCode: string;
}

/** Who saves the gateway account, with their permissions: the account needs `integration.manage`. */
export interface GatewayActor extends Actor {
  permissions: ReadonlySet<string>;
}

/**
 * Saves the merchant's Midtrans account. Only staff with `integration.manage` ("Atur koneksi POS dan
 * payment gateway") who manage every store may change it. Methods the account can take are linked to
 * it so reports know their gateway.
 */
export async function saveMidtransAccount(db: Kysely<DB>, actor: GatewayActor, input: MidtransAccountInput): Promise<void> {
  if (!hasPermission(actor, "integration.manage")) {
    throw new PaymentConfigError("Akun Anda tidak punya izin mengubah akun Midtrans.");
  }
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new PaymentConfigError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah akun Midtrans.");
  }
  if (!isMidtransEnvironment(input.environment)) throw new PaymentConfigError("Pilih mode sandbox atau production.");
  const environment = input.environment;
  const clientKey = input.clientKey.trim();
  const serverKey = input.serverKey.trim();
  const merchantCode = input.merchantCode.trim();
  const clientProblem = midtransKeyProblem("client", clientKey, environment);
  if (clientProblem) throw new PaymentConfigError(clientProblem);
  if (serverKey) {
    const serverProblem = midtransKeyProblem("server", serverKey, environment);
    if (serverProblem) throw new PaymentConfigError(serverProblem);
  }
  if (merchantCode && !/^[A-Za-z0-9-]{1,40}$/.test(merchantCode)) throw new PaymentConfigError("Merchant ID Midtrans tidak valid.");
  if (!secretsConfigured()) {
    throw new PaymentConfigError("Server belum bisa menyimpan kunci pembayaran (PAYMENT_SECRETS_KEY belum diatur). Hubungi tim Servana.");
  }

  await db.transaction().execute(async (trx) => {
    // One save at a time per merchant, so two staff saving together cannot create two accounts.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payment_gateway:${actor.merchantId}`}, 0))`.execute(trx);
    const before = await getGatewayAccount(trx, actor.merchantId);
    if (!serverKey && !before?.serverKeyHint) throw new PaymentConfigError("Isi server key Midtrans.");
    // A stored key belongs to the mode it was entered for.
    if (!serverKey && before && before.environment !== environment) {
      throw new PaymentConfigError("Mode berubah, jadi isi lagi server key untuk mode baru.");
    }
    const config = JSON.stringify({ environment, clientKey, merchantCode: merchantCode || null });
    const status = input.enabled ? "active" : "paused";
    const integrationId = before
      ? before.integrationId
      : (
          await trx
            .insertInto("integrations")
            .values({ merchant_id: actor.merchantId, store_id: null, provider_code: PROVIDER, status, config })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
    if (before) {
      await trx
        .updateTable("integrations")
        .set({ status, config })
        .where("id", "=", integrationId)
        .where("merchant_id", "=", actor.merchantId)
        .execute();
    }
    if (serverKey) {
      const values = { ciphertext: encryptSecret(serverKey, integrationId), hint: serverKey.slice(-4), updated_at: new Date() };
      await trx
        .insertInto("integration_secrets")
        .values({ integration_id: integrationId, merchant_id: actor.merchantId, ...values })
        .onConflict((oc) => oc.column("integration_id").doUpdateSet(values))
        .execute();
    }
    // Only methods Midtrans can take are linked to it. Cash and EDC cards stay unlinked, so Counter
    // keeps taking them; a method Midtrans cannot take (DANA, OVO) is not offered to guests paying first.
    const methods = await trx
      .selectFrom("merchant_payment_methods")
      .select(["id", "payment_method_code", "integration_id"])
      .where("merchant_id", "=", actor.merchantId)
      .execute();
    for (const method of methods) {
      const linked = gatewayCanTake(PROVIDER, method.payment_method_code) ? integrationId : null;
      if (method.integration_id === linked) continue;
      await trx
        .updateTable("merchant_payment_methods")
        .set({ integration_id: linked })
        .where("id", "=", method.id)
        .where("merchant_id", "=", actor.merchantId)
        .execute();
    }
    // A store paid first must still have a method the gateway (or, when switched off, the demo) can take.
    // The methods are switched on in the section below the account, so the message says to go there first.
    try {
      await checkMerchantCoverage(trx, actor.merchantId);
    } catch (error) {
      if (!(error instanceof PaymentConfigError)) throw error;
      throw new PaymentConfigError(
        `Akun Midtrans belum disimpan. ${error.message} Aktifkan minimal satu metode yang bisa diproses Midtrans (misalnya QRIS) di bagian Metode untuk semua toko, lalu simpan akun Midtrans lagi.`,
      );
    }
    const after = await getGatewayAccount(trx, actor.merchantId);
    // The audit log never holds the key, only which one (its last four characters).
    await audit(trx, actor, "integrations", integrationId, before, after);
  });
}
