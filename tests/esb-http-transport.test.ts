import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { EsbPosAdapter, type EsbRequest } from "@/server/pos/esb/adapter";
import { FixtureEsbTransport } from "@/server/pos/esb/fixture-transport";
import { HttpEsbTransport, type EsbHttpConfig } from "@/server/pos/esb/http-transport";
import { PosConfigError, posModeOf, posPriceChannelOf, posTargetFor, type PosIntegrationRow } from "@/server/pos/factory";
import { REDACTED, jsonEscapedForms, redact, scrubSecret, scrubSecretDeep } from "@/server/pos/redact";
import { PosError, type PosMenuPush } from "@/server/pos/types";

const TOKEN = "esb-test-token-5f3a9c";

const config: EsbHttpConfig = {
  baseUrl: "https://oms.example.test/api",
  token: TOKEN,
  authHeader: "Authorization",
  authScheme: "Bearer",
  idempotencyHeader: "Idempotency-Key",
  timeoutMs: 1_000,
};

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(reply: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return reply(call);
  }) as typeof fetch;
  return { calls, impl };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const orderRequest: EsbRequest = { method: "POST", path: "/oms/orders", body: { externalOrderId: "o-1" }, idempotencyKey: "o-1" };

describe("HttpEsbTransport", () => {
  it("sends JSON with the credential and idempotency headers to the configured base URL", async () => {
    const { calls, impl } = fakeFetch(() => json(201, { orderId: "ESB-9" }));
    const response = await new HttpEsbTransport(config, impl).send(orderRequest);

    expect(response).toEqual({ status: 201, body: { orderId: "ESB-9" } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://oms.example.test/api/oms/orders");
    expect(calls[0].init).toMatchObject({ method: "POST", redirect: "error", body: JSON.stringify({ externalOrderId: "o-1" }) });
    expect(calls[0].init.headers).toMatchObject({
      Authorization: `Bearer ${TOKEN}`,
      "Idempotency-Key": "o-1",
      "content-type": "application/json",
      accept: "application/json",
    });
  });

  it("uses the configured header and scheme, and sends no body on a GET", async () => {
    const { calls, impl } = fakeFetch(() => json(200, {}));
    await new HttpEsbTransport({ ...config, authHeader: "X-Api-Key", authScheme: "" }, impl).send({ method: "GET", path: "/oms/orders/ESB-9" });
    expect(calls[0].init.headers).toEqual({ accept: "application/json", "X-Api-Key": TOKEN });
    expect(calls[0].init.body).toBeUndefined();
  });

  it("returns non-2xx replies for the adapter to judge, and keeps non-JSON text", async () => {
    const { impl } = fakeFetch(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    await expect(new HttpEsbTransport(config, impl).send(orderRequest)).resolves.toEqual({
      status: 502,
      body: { text: "<html>Bad gateway</html>" },
    });
  });

  it("cuts the token out of a reply that echoes it", async () => {
    const { impl } = fakeFetch(() => json(401, { message: `invalid token ${TOKEN}` }));
    const response = await new HttpEsbTransport(config, impl).send(orderRequest);
    expect(JSON.stringify(response)).not.toContain(TOKEN);
    expect(response.body).toEqual({ message: `invalid token ${REDACTED}` });
  });

  describe("with a token a JSON escape could hide", () => {
    // Base64-like, so it has "/" and "+", which a JSON encoder may write as "\/" (and some as "\+").
    const SLASHY = "esb/TEST+token/5f3a9c=";
    const slashy = { ...config, token: SLASHY };
    const unicodeEscaped = [...SLASHY].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    const raw = (status: number, text: string) => new Response(text, { status, headers: { "content-type": "application/json" } });
    const replies: [string, string][] = [
      ["slash-escaped", `{"message":"token esb\\/TEST+token\\/5f3a9c="}`],
      ["u-escaped", `{"message":"token ${unicodeEscaped}","errors":["${unicodeEscaped}"],"headers":{"X-Auth":"Bearer ${unicodeEscaped}"}}`],
      ["mixed-escaped", `{"message":"token esb\\/TEST\\u002btok\\u0065n\\/5f3a9c="}`],
      ["upper u-escaped", `{"message":"token ${unicodeEscaped.toUpperCase().replace(/\\U/g, "\\u")}"}`],
      ["not JSON, slash-escaped", `<html>token esb\\/TEST\\+token\\/5f3a9c=</html>`],
      ["not JSON, u-escaped", `oops ${unicodeEscaped}`],
    ];

    for (const [name, text] of replies) {
      it(`cuts a ${name} echo out of the parsed reply, the thrown error and its detail`, async () => {
        const { impl } = fakeFetch(() => raw(400, text));
        const response = await new HttpEsbTransport(slashy, impl).send(orderRequest);
        expect(JSON.stringify(response)).not.toContain(SLASHY);
        expect(JSON.stringify(response)).toContain(REDACTED);

        const adapter = new EsbPosAdapter(new HttpEsbTransport(slashy, fakeFetch(() => raw(400, text)).impl));
        const error = await adapter.submitOrder(orderForFactory).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(PosError);
        expect(JSON.stringify({ message: (error as PosError).message, detail: (error as PosError).detail })).not.toContain(SLASHY);
        expect(JSON.stringify(adapter.takeExchanges())).not.toContain(SLASHY);
      });
    }

    it("covers every JSON-escaped form of the token", () => {
      const forms = jsonEscapedForms(SLASHY);
      expect(forms).toEqual(expect.arrayContaining([SLASHY, "esb\\/TEST+token\\/5f3a9c=", "esb/TEST\\+token/5f3a9c=", unicodeEscaped, unicodeEscaped.toUpperCase().replace(/\\U/g, "\\u")]));
      for (const form of forms) expect(scrubSecret(`a ${form} b`, SLASHY)).toBe(`a ${REDACTED} b`);
    });

    it("scrubs every string at any depth, including array items, header values and keys", () => {
      const value = { errors: [SLASHY, { deep: [`x ${SLASHY}`] }], headers: { "X-Auth": `Bearer ${SLASHY}` }, [SLASHY]: 1, n: 5, ok: true, none: null };
      const clean = scrubSecretDeep(value, SLASHY);
      expect(JSON.stringify(clean)).not.toContain(SLASHY);
      expect(clean).toEqual({ errors: [REDACTED, { deep: [`x ${REDACTED}`] }], headers: { "X-Auth": `Bearer ${REDACTED}` }, [REDACTED]: 1, n: 5, ok: true, none: null });
      // By key name alone, redact() would have kept both.
      expect(JSON.stringify(redact(value))).toContain(SLASHY);
    });
  });

  it("gives up after its timeout", async () => {
    const { impl } = fakeFetch(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const started = Date.now();
    await expect(new HttpEsbTransport({ ...config, timeoutMs: 30 }, impl).send(orderRequest)).rejects.toThrow("no reply within 0.03 s");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("describes a request without the credential", () => {
    const described = new HttpEsbTransport(config, fakeFetch(() => json(200, {})).impl).describe(orderRequest);
    expect(described).toEqual({
      url: "https://oms.example.test/api/oms/orders",
      headers: { accept: "application/json", "content-type": "application/json", Authorization: `Bearer ${REDACTED}`, "Idempotency-Key": "o-1" },
    });
  });
});

describe("EsbPosAdapter over HTTP", () => {
  const order = {
    orderId: "0a2c5e9e-5b1d-4b8e-9a53-4f6c0c1f2a01",
    orderNo: "W-1",
    queueNumber: null,
    storeCode: "NOSTRO-TEBET",
    channel: "takeaway",
    tableCode: null,
    customerName: "Rina",
    note: null,
    orderMode: null,
    formAnswers: [],
    lines: [],
    subtotal: 0,
    discountTotal: 0,
    discounts: [],
    chargeTotal: 0,
    roundingAmount: 0,
    grandTotal: 0,
    paymentStatus: "paid",
    placedAt: "2026-09-26T05:00:00.000Z",
  };

  it("maps a timeout and 5xx to a retry, a 4xx to a stop, and records every call without the token", async () => {
    const replies = [json(503, { error: "busy" }), json(422, { error: "unknown branch" })];
    const { impl } = fakeFetch(() => replies.shift()!);
    const adapter = new EsbPosAdapter(new HttpEsbTransport(config, impl));

    const busy = await adapter.submitOrder(order).catch((e: unknown) => e);
    expect(busy).toBeInstanceOf(PosError);
    expect((busy as PosError).retryable).toBe(true);
    const rejected = await adapter.submitOrder(order).catch((e: unknown) => e);
    expect((rejected as PosError).retryable).toBe(false);
    expect((rejected as PosError).detail).toEqual({ error: "unknown branch" });

    const exchanges = adapter.takeExchanges();
    expect(exchanges).toHaveLength(2);
    expect(exchanges[0].request).toMatchObject({
      method: "POST",
      url: "https://oms.example.test/api/oms/orders",
      idempotencyKey: order.orderId,
      headers: { Authorization: REDACTED },
    });
    expect(exchanges[1].response).toEqual({ status: 422, body: { error: "unknown branch" } });
    expect(JSON.stringify(exchanges)).not.toContain(TOKEN);
    expect(adapter.takeExchanges()).toEqual([]);

    const slow = new EsbPosAdapter(
      new HttpEsbTransport(
        { ...config, timeoutMs: 20 },
        fakeFetch((call) => new Promise((_, reject) => call.init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))).impl,
      ),
    );
    const timedOut = await slow.submitOrder(order).catch((e: unknown) => e);
    expect((timedOut as PosError).retryable).toBe(true);
    expect(slow.takeExchanges()[0].response).toEqual({ error: "no reply within 0.02 s" });
  });
});

describe("ESB menu mapping", () => {
  it("sends the flattened menu with ESB codes, prices in rupiah and group rules", async () => {
    const transport = new FixtureEsbTransport();
    const menu: PosMenuPush = {
      storeId: "s1",
      storeCode: "NOSTRO-TEBET",
      items: [
        {
          ref: "pizza",
          code: "P01",
          name: "Pizza Bundle",
          price: 120000,
          groups: [
            { ref: "g1", name: "Minuman", minSelect: 1, maxSelect: 1, options: [{ ref: "o1", code: "C01", name: "Coca Cola", price: 5000 }] },
          ],
        },
      ],
    };
    const receipt = await new EsbPosAdapter(transport).pushMenu(menu);
    expect(receipt).toEqual({ itemCount: 1, externalRef: expect.stringMatching(/^SYNC-/) });
    expect(transport.requests[0]).toEqual({
      method: "POST",
      path: "/oms/menu",
      body: {
        branchCode: "NOSTRO-TEBET",
        menus: [
          {
            menuCode: "P01",
            name: "Pizza Bundle",
            price: 120000,
            extraGroups: [{ name: "Minuman", min: 1, max: 1, extras: [{ menuCode: "C01", name: "Coca Cola", price: 5000 }] }],
          },
        ],
      },
    });
  });
});

describe("POS adapter factory", () => {
  const row = (config: unknown, credentials_ref: string | null = "env:ESB_NOSTRO_TOKEN", provider_code = "esb"): PosIntegrationRow => ({
    id: "i1",
    provider_code,
    config,
    credentials_ref,
    capabilities: { max_modifier_depth: 1 },
  });
  const env = { ESB_NOSTRO_TOKEN: TOKEN, MIDTRANS_SERVER_KEY: "midtrans-secret" } as unknown as NodeJS.ProcessEnv;

  it("uses the fixture unless the integration is set to live", async () => {
    for (const config of [{}, { mode: "fixture", base_url: "https://oms.example.test" }, { base_url: "https://oms.example.test" }, null]) {
      expect(posModeOf(config)).toBe("fixture");
      const { calls, impl } = fakeFetch(() => json(201, { orderId: "x" }));
      const target = posTargetFor(row(config, null), env, impl);
      expect(target.mode).toBe("fixture");
      const receipt = await target.create().submitOrder({ ...orderForFactory });
      expect(receipt.posOrderId).toMatch(/^FIXTURE-/);
      expect(calls).toHaveLength(0);
    }
  });

  it("sends a live integration's requests over HTTP with the token from the environment", async () => {
    const { calls, impl } = fakeFetch(() => json(201, { orderId: "ESB-77" }));
    const target = posTargetFor(row({ mode: "live", base_url: "https://oms.example.test/v1/", timeout_ms: 5000 }), env, impl);
    expect(target.mode).toBe("live");
    await expect(target.create().submitOrder(orderForFactory)).resolves.toEqual({ posOrderId: "ESB-77", duplicate: false });
    expect(calls[0].url).toBe("https://oms.example.test/v1/oms/orders");
    expect(calls[0].init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    // Each job gets its own adapter, so its recorded calls are its own.
    expect(target.create()).not.toBe(target.create());
  });

  it("refuses a mode that is not exactly live or fixture instead of falling back to the fixture", () => {
    for (const mode of ["Live", "LIVE", true, "prod", "", null, 1]) {
      const config = { mode, base_url: "https://oms.example.test" };
      expect(() => posModeOf(config)).toThrow(PosConfigError);
      expect(() => posTargetFor(row(config), env)).toThrow(PosConfigError);
      expect(() => posTargetFor(row(config), env)).toThrow("config.mode");
    }
    for (const config of ["live", ["live"], 1]) expect(() => posModeOf(config)).toThrow("config must be an object");
  });

  it("refuses a misspelled config key, so a typo in mode is not a quiet fixture", () => {
    for (const config of [
      { Mode: "live" },
      { mode_: "live" },
      { MODE: "live" },
      { mode: "live", base_url: "https://oms.example.test", baseUrl: "x" },
      { priceChannel: "takeaway" },
      { "price-channel": "takeaway" },
      { timeout: 5000 },
      { base_ur: "https://oms.example.test" },
    ]) {
      expect(() => posModeOf(config), JSON.stringify(config)).toThrow(PosConfigError);
      expect(() => posTargetFor(row(config), env)).toThrow("looks like a misspelled");
    }
  });

  it("ignores any other unknown config key with a warning instead of holding the integration", () => {
    const config = { mode: "live", base_url: "https://oms.example.test", rollout_note: "Tebet first", webhook_secret_ref: "env:ESB_HOOK" };
    const target = posTargetFor(row(config), env);
    expect(target.mode).toBe("live");
    expect(target.warnings).toEqual([
      'config key "rollout_note" is not used and was ignored',
      'config key "webhook_secret_ref" is not used and was ignored',
    ]);
    expect(posTargetFor(row({}), env).warnings).toEqual([]);
    const full = {
      mode: "live",
      base_url: "https://oms.example.test",
      price_channel: "takeaway",
      auth_header: "X-Token",
      auth_scheme: "",
      idempotency_header: "X-Idem",
      timeout_ms: 5000,
    };
    expect(posTargetFor(row(full), env).mode).toBe("live");
  });

  it("reads the POS price channel from the config, dine-in by default", () => {
    expect(posPriceChannelOf({})).toBe("dine_in");
    expect(posPriceChannelOf(null)).toBe("dine_in");
    expect(posPriceChannelOf({ price_channel: "takeaway" })).toBe("takeaway");
    expect(posTargetFor(row({ price_channel: "takeaway" }), env).mode).toBe("fixture");
    for (const price_channel of ["Takeaway", "dine-in", "pickup", "delivery", "grabfood", "", null, 1]) {
      expect(() => posPriceChannelOf({ price_channel })).toThrow(PosConfigError);
      expect(() => posTargetFor(row({ price_channel }), env)).toThrow("config.price_channel");
    }
  });

  it("refuses a base URL on this machine, the private network or the metadata service", () => {
    const hosts = [
      "https://127.0.0.1",
      "https://0x7f.0.0.1",
      "https://2130706433",
      "https://localhost",
      "https://api.localhost",
      "https://169.254.169.254",
      "https://metadata.google.internal",
      "https://METADATA.GOOGLE.INTERNAL.",
      "https://10.0.0.5",
      "https://172.16.0.1",
      "https://172.31.255.255",
      "https://192.168.1.10",
      "https://0.0.0.0",
      "https://[::1]",
      "https://[::]",
      "https://[fe80::1]",
      "https://[fc00::1]",
      "https://[fd12:3456::1]",
      "https://[::ffff:127.0.0.1]",
      "https://[::ffff:169.254.169.254]",
    ];
    for (const base_url of hosts) {
      expect(() => posTargetFor(row({ mode: "live", base_url }), env), base_url).toThrow("must not point at a local, private or metadata address");
    }
    for (const base_url of ["https://oms.example.test", "https://8.8.8.8", "https://172.32.0.1", "https://[2001:db8::1]", "https://metadata.example.com"]) {
      expect(posTargetFor(row({ mode: "live", base_url }), env).mode, base_url).toBe("live");
    }
  });

  it("refuses a live integration that is set up wrongly", () => {
    const live = { mode: "live", base_url: "https://oms.example.test" };
    const cases: [PosIntegrationRow, string][] = [
      [row({ mode: "live" }), "config.base_url is missing"],
      [row({ ...live, base_url: "not a url" }), "not a URL"],
      [row({ ...live, base_url: "http://oms.example.test" }), "https"],
      [row({ ...live, base_url: "https://user:pw@oms.example.test" }), "credentials"],
      [row(live, null), "credentials_ref"],
      [row(live, "env:MIDTRANS_SERVER_KEY"), "credentials_ref"],
      [row(live, "ESB_NOSTRO_TOKEN"), "credentials_ref"],
      [row(live, "env:ESB_MISSING"), "ESB_MISSING is not set"],
      [row({ ...live, timeout_ms: 90_000 }), "timeout_ms"],
      [row({ ...live, auth_header: "Bad Header:" }), "auth_header"],
      [row(live, "env:ESB_NOSTRO_TOKEN", "grabfood"), "no POS adapter"],
    ];
    for (const [integration, message] of cases) {
      expect(() => posTargetFor(integration, env)).toThrow(PosConfigError);
      expect(() => posTargetFor(integration, env)).toThrow(message);
    }
  });
});

const orderForFactory = {
  orderId: "o-factory",
  orderNo: "W-2",
  queueNumber: null,
  storeCode: "S",
  channel: "takeaway",
  tableCode: null,
  customerName: null,
  note: null,
  orderMode: null,
  formAnswers: [],
  lines: [],
  subtotal: 0,
  discountTotal: 0,
  discounts: [],
  chargeTotal: 0,
  roundingAmount: 0,
  grandTotal: 0,
  paymentStatus: "paid",
  placedAt: "2026-09-26T05:00:00.000Z",
};

describe("redact", () => {
  it("replaces credentials and contact details at any depth and keeps the rest", () => {
    expect(
      redact({
        headers: { Authorization: "Bearer abc", "X-Api-Key": "k", "Idempotency-Key": "o-1" },
        customer: { name: "Rina", phone: "0812", customerPhone: "0813", email: "r@example.test" },
        items: [{ menuCode: "P01", accessToken: "t" }],
        clientSecret: null,
      }),
    ).toEqual({
      headers: { Authorization: REDACTED, "X-Api-Key": REDACTED, "Idempotency-Key": "o-1" },
      customer: { name: "Rina", phone: REDACTED, customerPhone: REDACTED, email: REDACTED },
      items: [{ menuCode: "P01", accessToken: REDACTED }],
      clientSecret: null,
    });
  });
});
