// One-off Singapay sandbox check, run by hand on the registered server (IP 5.223.60.108):
//   npm run singapay:sandbox                 lists the accounts, so you can copy SINGAPAY_ACCOUNT_ID
//   npm run singapay:sandbox -- --qris       also makes one Rp10.000 QRIS (10 minutes) and reads its status
// Credentials come only from the environment (SINGAPAY_CLIENT_ID, SINGAPAY_CLIENT_SECRET,
// SINGAPAY_API_KEY, and SINGAPAY_ACCOUNT_ID for --qris). Nothing secret is printed.
// The QRIS carries a reference no payment of ours has, so Pay logs its webhook as "unknown payment"
// and changes nothing: paying it in the sandbox simulator is what produces a real webhook to inspect.
import { SINGAPAY_HOSTS, singapayCredentialsFromEnv } from "../src/adapters/singapay/adapter.ts";
import { dateStamp, tokenSignature } from "../src/adapters/singapay/signature.ts";
import { fetchTransport } from "../src/adapters/singapay/transport.ts";

const credentials = singapayCredentialsFromEnv();
if (!credentials) {
  console.error("Set SINGAPAY_CLIENT_ID, SINGAPAY_CLIENT_SECRET and SINGAPAY_API_KEY.");
  process.exit(1);
}
const host = SINGAPAY_HOSTS.sandbox;
const transport = fetchTransport();
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

// Singapay's docs give no zone for the token date: try Jakarta, then UTC.
let token: string | null = null;
for (const zone of ["Asia/Jakarta", "UTC"] as const) {
  const response = await transport({
    method: "POST",
    url: `${host}/api/v1.1/access-token/b2b`,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-partner-id": credentials.apiKey,
      "x-client-id": credentials.clientId,
      "x-signature": tokenSignature(credentials.clientId, credentials.clientSecret, dateStamp(new Date(), zone)),
    },
    body: JSON.stringify({ grant_type: "client_credentials" }),
  });
  console.log(`token (${zone}): HTTP ${response.status}`);
  if (response.status === 200) {
    const value = record(record(response.body).data).access_token;
    if (typeof value === "string" && value) token = value;
    break;
  }
  if (response.status !== 401) {
    console.error(String(record(record(response.body).error).message ?? "no message").slice(0, 200));
    process.exit(1);
  }
}
if (!token) {
  console.error("No access token. A 403 means this machine's IP is not registered in the Singapay dashboard.");
  process.exit(1);
}

const call = (method: "GET" | "POST", path: string, body?: unknown) =>
  transport({
    method,
    url: `${host}${path}`,
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token}`, "x-partner-id": credentials.apiKey },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const accounts = await call("GET", "/api/v1.0/accounts");
console.log(`accounts: HTTP ${accounts.status}`);
const list = record(accounts.body).data;
for (const item of Array.isArray(list) ? list : []) {
  const account = record(item);
  console.log(`  id=${String(account.id)} name=${String(account.name ?? account.account_name ?? "")}`);
}

if (process.argv.includes("--qris")) {
  const accountId = credentials.accountId;
  if (!accountId) {
    console.error("Set SINGAPAY_ACCOUNT_ID (one of the ids above) to use --qris.");
    process.exit(1);
  }
  const reference = `sandbox-check-${Date.now()}`;
  const created = await call("POST", `/api/v1.0/qris-dynamic/${encodeURIComponent(accountId)}/generate-qr`, {
    amount: 10000,
    expired_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    merchant_reff_no: reference,
  });
  const data = record(record(created.body).data);
  console.log(`generate-qr: HTTP ${created.status} id=${String(data.id)} status=${String(data.status)} reference=${reference}`);
  console.log(`qr_data: ${String(data.qr_data ?? "")}`);
  if (created.status === 200 || created.status === 201) {
    const status = await call("GET", `/api/v1.0/qris-dynamic/${encodeURIComponent(accountId)}/inquiry-status/${encodeURIComponent(String(data.id))}`);
    const body = record(record(status.body).data);
    console.log(`inquiry-status: HTTP ${status.status} status_computed=${String(body.status_computed ?? body.status)}`);
    console.log("Pay the QR in the Singapay sandbox simulator, then read the Pay log for POST /v1/webhooks/singapay.");
  }
}
