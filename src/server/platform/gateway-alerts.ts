import "server-only";
import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { SERVANA_STUDIO_BRAND } from "@/lib/crm/email-html";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { composeEmail, emailPublicBaseUrl } from "@/server/crm/email-envelope";
import type { MessageSender } from "@/server/crm/sender";
import type { DB } from "@/server/db/types";
import { payClientFor, type PaySetup } from "@/server/payments/pay/client";
import { SERVANA_PAY } from "@/server/payments/providers";

/*
 * Gateway health for Servana's own staff (ADM-03/04, owner decision 13 Nov 2026): a red banner on the
 * platform dashboard, and an email to the platform `owner` and `finance` when Servana Pay says a gateway
 * went bad or came back. Pay decides what "bad" means (3 refusals in 5 minutes, services/pay health.ts);
 * this only reads and tells. Nothing is stored here: the banner asks Pay now, the email is sent once per
 * Pay event (the provider drops a repeat of the same id).
 */

export interface GatewayProblem {
  merchantId: string;
  merchantName: string;
  slug: string;
  /** `degraded`: Pay says the gateway refuses charges. `unreachable`: Pay itself did not answer. */
  kind: "degraded" | "unreachable";
  provider: string | null;
  since: string | null;
}

type SetupLoader = (merchantId: string) => Promise<PaySetup | null>;

const defaultLoader: SetupLoader = async (merchantId) =>
  (await payClientFor(merchantId)?.getSetup()) ?? null;
const CONCURRENCY = 5;

/** The merchants on Servana Pay whose gateway is degraded now, or whose Pay could not be asked. */
export async function gatewayProblems(
  db: Kysely<DB>,
  load: SetupLoader = defaultLoader,
): Promise<GatewayProblem[]> {
  const merchants = await db
    .selectFrom("integrations as i")
    .innerJoin("merchants as m", "m.id", "i.merchant_id")
    .select(["m.id", "m.name", "m.slug"])
    .where("i.provider_code", "=", SERVANA_PAY)
    .where("i.status", "=", "active")
    .orderBy("m.name")
    .execute();
  const problems: GatewayProblem[] = [];
  for (let i = 0; i < merchants.length; i += CONCURRENCY) {
    const batch = await Promise.all(
      merchants
        .slice(i, i + CONCURRENCY)
        .map(async (m): Promise<GatewayProblem[]> => {
          const base = { merchantId: m.id, merchantName: m.name, slug: m.slug };
          try {
            const setup = await load(m.id);
            return (setup?.gateways ?? [])
              .filter((g) => g.health === "degraded")
              .map((g) => ({
                ...base,
                kind: "degraded" as const,
                provider: g.provider,
                since: g.degraded_since ?? null,
              }));
          } catch (error) {
            // Whatever went wrong, the banner must not take the dashboard down: an unknown error counts as unreachable.
            if (!(error instanceof PaymentProviderError))
              console.error("gateway health read failed", m.id, error);
            const code =
              error instanceof PaymentProviderError
                ? (error.detail as { code?: string | null } | undefined)?.code
                : undefined;
            // A merchant Pay does not know yet is not a gateway problem.
            return code === "merchant_not_granted" ||
              code === "merchant_not_found"
              ? []
              : [
                  {
                    ...base,
                    kind: "unreachable" as const,
                    provider: null,
                    since: null,
                  },
                ];
          }
        }),
    );
    problems.push(...batch.flat());
  }
  return problems;
}

const CACHE_MS = 60_000;
let cached: { at: number; problems: GatewayProblem[] } | null = null;

/** The same read for the dashboard, at most once a minute: every page load would otherwise ask Pay about every merchant. */
export async function gatewayProblemsCached(
  db: Kysely<DB>,
  now: () => number = Date.now,
): Promise<GatewayProblem[]> {
  const age = cached ? now() - cached.at : -1;
  if (cached && age >= 0 && age < CACHE_MS) return cached.problems;
  const problems = await gatewayProblems(db);
  cached = { at: now(), problems };
  return problems;
}

/** The platform `owner` and `finance` addresses (`owner` covers finance too, ADM-07). */
export async function gatewayAlertRecipients(
  db: Kysely<DB>,
): Promise<string[]> {
  const rows = await db
    .selectFrom("users")
    .select("email")
    .where("is_platform_admin", "=", true)
    .where("disabled_at", "is", null)
    .where("platform_role", "in", ["owner", "finance"])
    .orderBy("email")
    .execute();
  return [...new Set(rows.map((r) => r.email.trim().toLowerCase()))];
}

const GATEWAY_NAMES: Record<string, string> = { singapay: "Singapay" };
const gatewayName = (provider: string) => GATEWAY_NAMES[provider] ?? provider;

export function buildGatewayEmail(input: {
  kind: "degraded" | "recovered";
  merchantName: string;
  provider: string;
  link: string | null;
}) {
  const gateway = gatewayName(input.provider);
  const subject =
    input.kind === "degraded"
      ? `${gateway} bermasalah di ${input.merchantName}`
      : `${gateway} pulih di ${input.merchantName}`;
  const body =
    input.kind === "degraded"
      ? [
          `Servana Pay mencatat ${gateway} menolak beberapa pembayaran berturut-turut untuk ${input.merchantName}.`,
          "Tamu yang memilih pembayaran online mungkin gagal membayar. Pesanan tetap bisa dibayar di kasir. Banner merah muncul di dasbor Servana Admin sampai gateway menerima pembayaran lagi.",
        ].join("\n\n")
      : `Servana Pay menerima pembayaran lewat ${gateway} lagi untuk ${input.merchantName}. Tidak ada yang perlu Anda lakukan.`;
  const built = composeEmail({
    purpose: "transactional",
    subject,
    body,
    identity: {
      senderName: SERVANA_STUDIO_BRAND.name,
      address: null,
      contact: null,
    },
    unsubscribe: null,
    brand: SERVANA_STUDIO_BRAND,
    button: input.link
      ? {
          label: "Buka dasbor Servana Admin",
          url: input.link,
          fallback: "Tombol tidak bisa ditekan? Buka dasbor Servana Admin",
        }
      : null,
    reason:
      "Email ini dikirim ke pemilik dan staf keuangan Servana setiap kali kesehatan gateway pembayaran berubah.",
  });
  return { subject, ...built };
}

/** Same event and address, same id: a repeat of one Pay event is the provider's duplicate, not a second email. */
export function gatewayEmailId(eventId: string, to: string): string {
  const hex = createHash("sha256")
    .update(`gateway-alert:${eventId}:${to}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Emails the platform owner and finance about one Pay event. Returns how many went out; never throws for a sender that errs. */
export async function sendGatewayAlert(
  db: Kysely<DB>,
  sender: MessageSender | null,
  input: {
    eventId: string;
    kind: "degraded" | "recovered";
    merchantId: string;
    provider: string;
  },
): Promise<number> {
  if (!sender?.channels.includes("email")) return 0;
  const merchant = await db
    .selectFrom("merchants")
    .select("name")
    .where("id", "=", input.merchantId)
    .executeTakeFirst();
  if (!merchant) return 0;
  const base = emailPublicBaseUrl();
  const email = buildGatewayEmail({
    kind: input.kind,
    merchantName: merchant.name,
    provider: input.provider,
    link: base ? `${base}/admin/platform` : null,
  });
  let sent = 0;
  for (const to of await gatewayAlertRecipients(db)) {
    try {
      await sender.send({
        id: gatewayEmailId(input.eventId, to),
        channel: "email",
        to,
        subject: email.subject,
        body: email.text,
        purpose: "transactional",
        email: {
          fromName: SERVANA_STUDIO_BRAND.name,
          headers: email.headers,
          html: email.html,
        },
      });
      sent += 1;
    } catch {
      // One address failing does not stop the others; Pay is not asked to resend an alert.
    }
  }
  return sent;
}
