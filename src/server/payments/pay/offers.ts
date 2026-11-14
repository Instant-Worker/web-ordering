import "server-only";
import type { AmountRange } from "@/types/ordering";
import { payClientFor, type PaySetup } from "./client";

/*
 * What a guest may be offered online for a merchant on Servana Pay (PAY-07). The switches Studio sets live in
 * Pay, so the guest page and order placement read them from there: a store's own setting decides for that store,
 * on or off, and the merchant-wide setting speaks only when the store has none (the rule Pay itself applies when
 * it makes a charge). A gateway Pay has not tested yet takes no payment. If Pay cannot be asked, nothing online is
 * offered, so a guest is never sent to a method that would fail; "Bayar di kasir" does not come from here.
 */

/** The method codes switched on for this store at a tested gateway. */
export function payOnlineMethods(setup: PaySetup, storeId: string): Set<string> {
  const on = new Set<string>();
  for (const gateway of setup.gateways) {
    if (gateway.status !== "sandbox_ok" && gateway.status !== "active") continue;
    for (const method of new Set(gateway.methods.map((m) => m.method))) {
      const own = gateway.methods.find((m) => m.method === method && m.store_id === storeId);
      const wide = gateway.methods.find((m) => m.method === method && m.store_id === null);
      if (own ? own.enabled : wide?.enabled) on.add(method);
    }
  }
  return on;
}

const larger = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
const smaller = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));

/**
 * The total each switched-on method takes for this store (#1513): the limit the gateway itself has (a virtual account starts at
 * Rp10.000) together with the one the merchant set in Studio, the stricter of each. Pay refuses a total outside it, so the
 * guest page uses the same range instead of letting the guest press Pay and fail.
 */
export function payOnlineRanges(setup: PaySetup, storeId: string): Map<string, AmountRange> {
  const ranges = new Map<string, AmountRange>();
  for (const gateway of setup.gateways) {
    if (gateway.status !== "sandbox_ok" && gateway.status !== "active") continue;
    for (const method of new Set(gateway.methods.map((m) => m.method))) {
      const own = gateway.methods.find((m) => m.method === method && m.store_id === storeId);
      const row = own ?? gateway.methods.find((m) => m.method === method && m.store_id === null);
      if (!row?.enabled) continue;
      const cap = gateway.supported_methods.find((m) => m.method === method);
      ranges.set(method, { min: larger(row.min_amount, cap?.min_amount ?? null), max: smaller(row.max_amount, cap?.max_amount ?? null) });
    }
  }
  return ranges;
}

type Loader = (merchantId: string) => Promise<PaySetup | null>;
/** A guest menu waits at most this long for Pay: a stalled Pay must not hold the page (the read is cached after). */
const SETUP_TIMEOUT_MS = 3_000;
const defaultLoader: Loader = async (merchantId) => (await payClientFor(merchantId, SETUP_TIMEOUT_MS)?.getSetup()) ?? null;

const OK_MS = 30_000;
const FAIL_MS = 5_000;
const cache = new Map<string, { at: number; setup: PaySetup | null }>();
const MAX_CACHED = 500;

/** Pay's setup of the merchant, kept for 30 seconds (5 after a failure) so the guest page does not call Pay on every view. `null` = could not be read. */
async function setupOf(merchantId: string, load: Loader, now: number): Promise<PaySetup | null> {
  const hit = cache.get(merchantId);
  if (hit && now >= hit.at && now - hit.at < (hit.setup ? OK_MS : FAIL_MS)) return hit.setup;
  let setup: PaySetup | null = null;
  try {
    setup = await load(merchantId);
  } catch (error) {
    console.error("pay setup unreadable for guest offers", merchantId, error instanceof Error ? error.message : "unknown");
  }
  cache.delete(merchantId);
  cache.set(merchantId, { at: now, setup });
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  return setup;
}

/** The online method codes this store may offer now; empty when Pay cannot be read. */
export async function payOnlineMethodsFor(merchantId: string, storeId: string, load: Loader = defaultLoader, now: () => number = Date.now): Promise<Set<string>> {
  const setup = await setupOf(merchantId, load, now());
  return setup ? payOnlineMethods(setup, storeId) : new Set();
}

/** The limits of the online methods this store may offer now; empty when Pay cannot be read. */
export async function payOnlineRangesFor(merchantId: string, storeId: string, load: Loader = defaultLoader, now: () => number = Date.now): Promise<Map<string, AmountRange>> {
  const setup = await setupOf(merchantId, load, now());
  return setup ? payOnlineRanges(setup, storeId) : new Map();
}

/** Forgets what was read, for tests. */
export function forgetPayOffers(): void {
  cache.clear();
}
