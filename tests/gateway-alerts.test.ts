import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import type { PaySetup } from "@/server/payments/pay/client";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const {
  buildGatewayEmail,
  gatewayAlertRecipients,
  gatewayEmailId,
  gatewayProblems,
  gatewayProblemsCached,
  sendGatewayAlert,
} = await import("@/server/platform/gateway-alerts");
const { handlePayEvent } = await import("@/server/payments/pay/webhook");

describe("gateway alert email", () => {
  it("says what happened, in Indonesian, and names the merchant", () => {
    const down = buildGatewayEmail({
      kind: "degraded",
      merchantName: "Kopi Satu",
      provider: "singapay",
      link: "https://servana.id/admin/platform",
    });
    expect(down.subject).toBe("Singapay bermasalah di Kopi Satu");
    expect(down.text).toContain("kasir");
    const up = buildGatewayEmail({
      kind: "recovered",
      merchantName: "Kopi Satu",
      provider: "singapay",
      link: null,
    });
    expect(up.subject).toBe("Singapay pulih di Kopi Satu");
  });

  it("gives one event and address one id, and another address another", () => {
    expect(gatewayEmailId("e1", "a@x.test")).toBe(
      gatewayEmailId("e1", "a@x.test"),
    );
    expect(gatewayEmailId("e1", "a@x.test")).not.toBe(
      gatewayEmailId("e1", "b@x.test"),
    );
    expect(gatewayEmailId("e1", "a@x.test")).not.toBe(
      gatewayEmailId("e2", "a@x.test"),
    );
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("gateway alerts against PostgreSQL", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let otherId: string;
  const sent: OutgoingMessage[] = [];
  const sender: MessageSender = {
    channels: ["email"],
    async send(message) {
      sent.push(message);
      return { providerMessageId: "m1" } as never;
    },
  };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({
      dialect: new PostgresDialect({
        pool: new Pool({ connectionString: testDatabaseUrl }),
      }),
    });
    await createMerchantAccount(db, {
      businessName: "Kopi Satu",
      fullName: "A",
      email: "a@satu.test",
      password: "pemilik-rahasia-1",
    });
    merchantId = (
      await db
        .selectFrom("merchants")
        .select("id")
        .where("name", "=", "Kopi Satu")
        .executeTakeFirstOrThrow()
    ).id;
    await createMerchantAccount(db, {
      businessName: "Teh Dua",
      fullName: "B",
      email: "b@dua.test",
      password: "pemilik-rahasia-2",
    });
    otherId = (
      await db
        .selectFrom("merchants")
        .select("id")
        .where("name", "=", "Teh Dua")
        .executeTakeFirstOrThrow()
    ).id;
    for (const id of [merchantId, otherId])
      await db
        .insertInto("integrations")
        .values({
          merchant_id: id,
          provider_code: "servana_pay",
          status: "active",
        })
        .execute();
    await db
      .insertInto("users")
      .values([
        {
          email: "owner@servana.test",
          full_name: "Owner",
          is_platform_admin: true,
          platform_role: "owner",
        },
        {
          email: "uang@servana.test",
          full_name: "Uang",
          is_platform_admin: true,
          platform_role: "finance",
        },
        {
          email: "admin@servana.test",
          full_name: "Admin",
          is_platform_admin: true,
          platform_role: "admin",
        },
        {
          email: "off@servana.test",
          full_name: "Off",
          is_platform_admin: true,
          platform_role: "finance",
          disabled_at: new Date(),
        },
      ])
      .execute();
  });
  afterAll(async () => {
    await db?.destroy();
  });

  const setup = (
    health: "ok" | "degraded",
    since: string | null = null,
  ): PaySetup => ({
    stores: [],
    gateways: [
      {
        provider: "singapay",
        environment: "sandbox",
        status: "active",
        verified_at: null,
        health,
        degraded_since: since,
        supported_methods: [],
        methods: [],
      },
    ],
  });

  it("lists the merchants whose gateway is degraded, and says when Pay cannot be asked", async () => {
    const load = async (id: string) => {
      if (id === merchantId)
        return setup("degraded", "2026-11-13T10:00:00.000Z");
      throw new PaymentProviderError("down", true);
    };
    const problems = await gatewayProblems(db, load);
    expect(problems).toEqual([
      {
        merchantId,
        merchantName: "Kopi Satu",
        slug: expect.any(String),
        kind: "degraded",
        provider: "singapay",
        since: "2026-11-13T10:00:00.000Z",
      },
      {
        merchantId: otherId,
        merchantName: "Teh Dua",
        slug: expect.any(String),
        kind: "unreachable",
        provider: null,
        since: null,
      },
    ]);
  });

  it("counts an unexpected error as Pay unreachable instead of failing the dashboard", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const problems = await gatewayProblems(db, async () => {
      throw new TypeError("loader bug");
    });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
    expect(problems.map((p) => p.kind)).toEqual(["unreachable", "unreachable"]);
  });

  it("asks Pay at most once a minute for the dashboard", async () => {
    let clock = 1_000_000;
    // No Pay client is configured here, so each read gives a fresh empty list; the same array means the cache answered.
    const first = await gatewayProblemsCached(db, () => clock);
    const again = await gatewayProblemsCached(db, () => clock + 59_000);
    expect(again).toBe(first);
    clock += 61_000;
    const later = await gatewayProblemsCached(db, () => clock);
    expect(later).not.toBe(first);
    // A clock that stepped back does not keep the old answer.
    expect(await gatewayProblemsCached(db, () => clock - 120_000)).not.toBe(
      later,
    );
  });

  it("is empty while every gateway is healthy, and ignores a merchant Pay does not know", async () => {
    expect(await gatewayProblems(db, async () => setup("ok"))).toEqual([]);
    const unknown = async () => {
      throw new PaymentProviderError("no", false, {
        code: "merchant_not_found",
      });
    };
    expect(await gatewayProblems(db, unknown)).toEqual([]);
  });

  it("emails the active platform owner and finance only", async () => {
    expect(await gatewayAlertRecipients(db)).toEqual([
      "owner@servana.test",
      "uang@servana.test",
    ]);
  });

  it("sends one email per recipient for a Pay event, and nothing without an email sender", async () => {
    const event = {
      event_id: "evt-1",
      type: "provider.degraded",
      merchant_id: merchantId,
      data: { provider: "singapay" },
    };
    expect(await handlePayEvent(db, event, { sender })).toEqual({
      status: 200,
      outcome: "alert_sent",
    });
    expect(sent.map((m) => m.to).sort()).toEqual([
      "owner@servana.test",
      "uang@servana.test",
    ]);
    expect(sent[0]!.subject).toBe("Singapay bermasalah di Kopi Satu");
    expect(sent[0]!.id).toBe(gatewayEmailId("evt-1", sent[0]!.to));
    expect(await handlePayEvent(db, event, { sender: null })).toEqual({
      status: 200,
      outcome: "alert_not_sent",
    });
    expect(
      await sendGatewayAlert(
        db,
        { channels: ["whatsapp"], send: sender.send },
        { eventId: "e", kind: "degraded", merchantId, provider: "singapay" },
      ),
    ).toBe(0);
  });

  it("says recovered, and refuses an event without what it needs", async () => {
    sent.length = 0;
    await handlePayEvent(
      db,
      {
        event_id: "evt-2",
        type: "provider.recovered",
        merchant_id: merchantId,
        data: { provider: "singapay" },
      },
      { sender },
    );
    expect(sent[0]!.subject).toBe("Singapay pulih di Kopi Satu");
    expect(
      await handlePayEvent(
        db,
        {
          type: "provider.degraded",
          merchant_id: merchantId,
          data: { provider: "singapay" },
        },
        { sender },
      ),
    ).toEqual({ status: 400, outcome: "invalid" });
    expect(
      await handlePayEvent(
        db,
        {
          event_id: "e",
          type: "provider.degraded",
          merchant_id: "not-a-uuid",
          data: { provider: "singapay" },
        },
        { sender },
      ),
    ).toEqual({ status: 400, outcome: "invalid" });
  });
});
