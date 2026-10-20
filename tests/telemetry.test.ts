import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseOption, serverPostHogSettings, serverSentrySettings, sampleRate } from "@/lib/telemetry/config";
import { COUNTER_COMMAND_EVENTS, CRM_ACTIONS, STUDIO_ACTIONS, counterCommandEvent, serviceOf } from "@/lib/telemetry/events";
import { FEATURE_FLAGS, resolveFlag } from "@/lib/telemetry/flags";
import { handleSourceMapUploadError, isTransientSentryError } from "@/lib/telemetry/source-map-upload";
import { REDACTED, scrubProperties, scrubSentryEvent, scrubText, scrubUrl } from "@/lib/telemetry/scrub";
import { COMMANDS } from "@/server/counter/commands";
import { commandDetails } from "@/server/telemetry/counter";
import { isFlagEnabled, recordTelemetry, stopRecordingTelemetry, systemActor, trackServer } from "@/server/telemetry/posthog";

// Counter commands reach the payment service, which is marked server-only.
vi.mock("server-only", () => ({}));

const root = process.cwd();

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(path.join(root, dir), { withFileTypes: true, recursive: true });
  return entries.filter((e) => e.isFile() && /\.tsx?$/.test(e.name)).map((e) => path.join(e.parentPath, e.name));
}

describe("personal data is scrubbed before it reaches Sentry or PostHog", () => {
  it("redacts emails and Indonesian phone numbers in any text", () => {
    expect(scrubText("Sari <sari.w@gmail.com> minta dikirim ke 0812-3456-7890")).toBe(`Sari <${REDACTED}> minta dikirim ke ${REDACTED}`);
    expect(scrubText("WA +62 812 3456 7890 atau 6281234567890")).toBe(`WA ${REDACTED} atau ${REDACTED}`);
  });

  it("leaves ids, order numbers and rupiah amounts alone", () => {
    const text = "order 0812a3b4-5c6d-4e7f-8a9b-0c1d2e3f4a5b TBT-20260926-0042 total 62500000";
    expect(scrubText(text)).toBe(text);
  });

  it("drops a table QR token and contact details from URLs but keeps the path", () => {
    expect(scrubUrl("https://order.servana.id/order/nostro-cafe?t=abc123&store=TBT")).toBe(
      `https://order.servana.id/order/nostro-cafe?t=${REDACTED}&store=TBT`,
    );
    expect(scrubUrl("/admin/m/nostro/crm/customers?q=x&email=a@b.co#top")).toBe(`/admin/m/nostro/crm/customers?q=x&email=${REDACTED}#top`);
    expect(scrubUrl("/order/nostro-cafe/menu")).toBe("/order/nostro-cafe/menu");
  });

  it("removes personal properties but keeps menu and business names", () => {
    const scrubbed = scrubProperties({
      dish_name: "Kopi Susu Gula Aren",
      merchant_slug: "nostro-cafe",
      name: "Sari",
      customer_name: "Sari",
      phone: "081234567890",
      email: "sari@example.com",
      note: "tanpa es",
      nested: { full_name: "Budi", count: 2, reason: "hubungi 081234567890" },
      $current_url: "https://order.servana.id/order/nostro-cafe?t=secret",
    });
    expect(scrubbed).toEqual({
      dish_name: "Kopi Susu Gula Aren",
      merchant_slug: "nostro-cafe",
      nested: { count: 2, reason: `hubungi ${REDACTED}` },
      $current_url: `https://order.servana.id/order/nostro-cafe?t=${REDACTED}`,
    });
  });

  it("keeps the fields PostHog needs to accept an event", () => {
    expect(scrubProperties({ token: "phc_x", distinct_id: "u-1", $session_id: "s" })).toEqual({ token: "phc_x", distinct_id: "u-1", $session_id: "s" });
  });

  it("strips a Sentry event down to the user id, without cookies, bodies or auth headers", () => {
    const event = scrubSentryEvent({
      message: "failed for budi@nostro.test",
      user: { id: "u-1", email: "budi@nostro.test", ip_address: "10.0.0.1", username: "budi" },
      request: {
        url: "https://order.servana.id/order/nostro?t=tok",
        query_string: "t=tok&store=TBT",
        cookies: { admin_session: "s" },
        data: { password: "rahasia" },
        headers: { Authorization: "Bearer x", "X-Device-Token": "d", Cookie: "c", "User-Agent": "Android" },
      },
      exception: { values: [{ value: "no customer with phone 081234567890" }] },
      breadcrumbs: [{ message: "sent to sari@example.com", data: { url: "/api?token=abc", email: "sari@example.com" } }],
    });
    expect(event).toEqual({
      message: `failed for ${REDACTED}`,
      user: { id: "u-1" },
      request: { url: `https://order.servana.id/order/nostro?t=${REDACTED}`, query_string: `t=${REDACTED}&store=TBT`, headers: { "User-Agent": "Android" } },
      exception: { values: [{ value: `no customer with phone ${REDACTED}` }] },
      breadcrumbs: [{ message: `sent to ${REDACTED}`, data: { url: `/api?token=${REDACTED}` } }],
    });
  });

  it("scrubs the request path Next.js adds to server errors, and keeps yes/no flags about a field", () => {
    const event = scrubSentryEvent({
      contexts: {
        nextjs: { request_path: "/order/nostro?t=tok&store=TBT", router_kind: "App Router" },
        os: { name: "Linux" },
      },
    });
    expect(event.contexts).toEqual({
      nextjs: { request_path: `/order/nostro?t=${REDACTED}&store=TBT`, router_kind: "App Router" },
      os: { name: "Linux" },
    });
    expect(scrubProperties({ has_note: true, note: "tanpa gula" })).toEqual({ has_note: true });
  });
});

describe("the event catalogue matches the code and the docs", () => {
  it("gives every Counter command an event, and only real commands", () => {
    expect(Object.keys(COUNTER_COMMAND_EVENTS).sort()).toEqual(Object.keys(COMMANDS).sort());
    expect(counterCommandEvent("order.create")).toBe("counter.order_created");
    expect(counterCommandEvent("toString")).toBeNull();
  });

  it("uses every Studio and CRM action name exactly where a form saves, and no name outside the catalogue", async () => {
    const files = (await sourceFiles("src/app/admin")).filter((file) => file.endsWith("actions.ts"));
    const used = { studio: new Set<string>(), crm: new Set<string>() };
    for (const file of files) {
      const text = await readFile(file, "utf8");
      const service = file.includes(`${path.sep}crm${path.sep}`) ? "crm" : "studio";
      for (const match of text.matchAll(/\b(?:run(?:Link)?|act)\("([a-z_]+)"/g)) used[service].add(match[1]);
      // Actions that answer a client component directly (no form) track the action themselves.
      for (const match of text.matchAll(/\btrackStaffAction\("(crm|studio)", "([a-z_]+)"/g)) used[match[1] as "crm" | "studio"].add(match[2]);
    }
    expect([...used.studio].sort()).toEqual([...STUDIO_ACTIONS].sort());
    expect([...used.crm].sort()).toEqual([...CRM_ACTIONS].sort());
  });

  it("documents every event and flag in docs/TELEMETRY.md", async () => {
    const docs = await readFile(path.join(root, "docs/TELEMETRY.md"), "utf8");
    const catalogue = await readFile(path.join(root, "src/lib/telemetry/events.ts"), "utf8");
    const literal = [...catalogue.matchAll(/^\s+"((?:order|studio|counter|crm|pos|site)\.[a-z_]+)":/gm)].map((m) => m[1]);
    const events = [
      ...literal,
      ...STUDIO_ACTIONS.map((a) => `studio.${a}`),
      ...CRM_ACTIONS.map((a) => `crm.${a}`),
      ...Object.values(COUNTER_COMMAND_EVENTS),
    ];
    expect(events.length).toBeGreaterThan(130);
    for (const event of events) {
      // Counter command events are documented in the command table; the rest by name.
      expect(docs, event).toContain(event.startsWith("studio.") || event.startsWith("crm.") ? event.split(".")[1] : event);
    }
    for (const flag of Object.keys(FEATURE_FLAGS)) expect(docs).toContain(`\`${flag}\``);
  });

  it("sends no event from browser code that is not in the catalogue", async () => {
    const files = [...(await sourceFiles("src/components")), ...(await sourceFiles("src/app"))];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      for (const match of text.matchAll(/\btrack(?:Server)?\("([^"]+)"/g)) {
        expect(serviceOf(match[1] as never), `${file}: ${match[1]}`).toMatch(/^(order|studio|counter|crm|pos|site)$/);
      }
    }
  });
});

describe("Counter command details", () => {
  it("keeps counts, amounts and enums, and never the customer name, notes or reasons", () => {
    expect(
      commandDetails("order.create", {
        id: "x",
        channel: "takeaway",
        customerName: "Sari",
        notes: "tanpa es",
        items: [{}, {}],
        expectedGrandTotal: 58_000,
      }),
    ).toEqual({ channel: "takeaway", item_count: 2, amount_rupiah: 58_000 });
    expect(commandDetails("payment.create", { method: "cash", amount: 60_000, tendered: 100_000, referenceNo: "EDC-1" })).toEqual({ method: "cash", amount_rupiah: 60_000 });
    expect(commandDetails("cash_movement.create", { type: "cash_out", amount: 25_000, reason: "Beli es batu" })).toEqual({ kind: "cash_out", amount_rupiah: 25_000 });
    expect(commandDetails("dish.availability", { dishId: "d", isAvailable: false })).toEqual({ status: "sold_out" });
    expect(commandDetails("print.status", { jobId: "j", attempt: 1, outcome: "failed", errorCode: "paper_out", error: "Kertas habis" })).toEqual({
      outcome: "failed",
      error_code: "paper_out",
    });
  });
});

describe("without keys, telemetry is off and flags keep their defaults", () => {
  afterEach(() => stopRecordingTelemetry());

  it("reads no settings from an empty environment", () => {
    expect(serverPostHogSettings({ NODE_ENV: "test" })).toBeNull();
    expect(serverSentrySettings({ NODE_ENV: "test" })).toBeNull();
    expect(serverPostHogSettings({ NODE_ENV: "test", NEXT_PUBLIC_POSTHOG_KEY: " phc_x " })).toEqual({
      key: "phc_x",
      host: "https://us.i.posthog.com",
      secretKey: undefined,
    });
    expect(serverSentrySettings({ NODE_ENV: "test", NEXT_PUBLIC_SENTRY_DSN: "https://k@o.ingest.sentry.io/1", SENTRY_TRACES_SAMPLE_RATE: "5" })).toMatchObject({
      dsn: "https://k@o.ingest.sentry.io/1",
      tracesSampleRate: 0.1,
    });
    expect(sampleRate("0.25", 0.1)).toBe(0.25);
  });

  it("leaves the build's injected release in place when no release is configured", () => {
    // @sentry/nextjs builds its defaults with the injected release, then spreads our options over them.
    const injected = { release: "4002cbd" };
    const unset = serverSentrySettings({ NODE_ENV: "test", NEXT_PUBLIC_SENTRY_DSN: "https://k@o.ingest.sentry.io/1" });
    expect(unset?.release).toBeUndefined();
    expect(releaseOption(unset?.release)).not.toHaveProperty("release");
    expect({ ...injected, ...releaseOption(unset?.release) }.release).toBe("4002cbd");
    expect({ ...injected, ...releaseOption(" v2 ".trim()) }.release).toBe("v2");
  });

  // The `sentry` SDK's error shapes, as its dist builds them (pinned below against the installed SDK).
  const sentryError = (message: string) => Object.assign(new Error(message), { name: "SentryError", exitCode: 30 });
  const apiError = (message: string, status: number, detail = "") => Object.assign(new Error(message), { name: "ApiError", status, detail });

  it("fails the build when Sentry refuses the upload but only warns when Sentry is unreachable", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const refused of [
      // What a bogus token got back from sentry.io through the SDK's release call.
      sentryError("Failed to create release: 401 Unauthorized"),
      apiError("Chunk upload failed: 403 Forbidden", 403),
      // A status given as a string, as some fetch wrappers do.
      Object.assign(new Error("forbidden"), { status: "403" }),
      // A token that authenticates but may not create the release.
      sentryError("Failed to create release: 400 Bad Request"),
      Object.assign(new Error("Unprocessable"), { statusCode: 422 }),
      // Sentry answered and refused the bundle; the SDK reports it as a 500 it never received.
      apiError("Artifact bundle assembly failed", 500, "Unknown error"),
      // A number elsewhere in the message is not a status.
      new Error("Unexpected page in artifacts?cursor=2: 500 entries"),
      // An answer the SDK could not read is not an outage, even with status 0.
      apiError("Failed to list organizations: unexpected response format", 0),
      // Not an outage either: the SDK's own fail-hard cases stay fatal with a handler installed.
      new Error("Options were not set correctly. See output above for more details."),
      new Error("Failed to delete source maps: EACCES"),
    ]) {
      expect(isTransientSentryError(refused)).toBe(false);
      expect(() => handleSourceMapUploadError(refused)).toThrow(refused);
    }
    const outages = [
      sentryError("Failed to create release: Network error"),
      // The transport's no-answer errors carry status 0.
      apiError("Failed to upload chunks: Network error", 0, "Unable to reach Sentry API. Cause: ECONNRESET"),
      apiError("Cannot connect to Sentry at https://sentry.io", 0, "Check your network connection and SENTRY_URL configuration"),
      apiError("TLS certificate error connecting to https://sentry.io", 0),
      new Error("fetch failed"),
      // A port after a colon is not a status.
      new Error("connect ECONNREFUSED o1.ingest.de.sentry.io:443"),
      new Error("getaddrinfo EAI_AGAIN sentry.io:443"),
      new Error("connect ENETUNREACH 2a05:d014::1:443"),
      Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
      // A wrapper that stamps a 4xx on a no-answer error does not turn it into a refusal.
      Object.assign(new Error("Failed to create release: Network error"), { status: 401 }),
      apiError("Bad Gateway", 502),
      Object.assign(new Error("Too Many Requests"), { statusCode: 429 }),
      apiError("Artifact bundle assembly timed out", 408),
      sentryError("Failed to create release: 503 Service Unavailable"),
      // A 5xx with an empty reason phrase.
      new Error("Chunk upload failed: 503 "),
    ];
    for (const outage of outages) {
      expect(isTransientSentryError(outage)).toBe(true);
      expect(() => handleSourceMapUploadError(outage)).not.toThrow();
    }
    expect(warn).toHaveBeenCalledTimes(outages.length);
    warn.mockRestore();
  });

  it("matches the error shapes the installed sentry SDK actually throws", async () => {
    // If an SDK upgrade rewords these, the shapes above no longer prove anything: re-pin them.
    const dist = await readFile(path.join(root, "node_modules/sentry/dist/index.cjs"), "utf8");
    for (const thrown of [
      'new be("Artifact bundle assembly failed",500,',
      "new be(`${n}: Network error`,0,",
      "new be(`Cannot connect to Sentry at ${df()}`,0,",
      "new be(`TLS certificate error connecting to ${df()}`,0,",
      'new be("Failed to list organizations: unexpected response format",0,',
      'Mn(r,"Failed to create release")',
      'this.name="ApiError",this.status=n,this.detail=r',
    ]) {
      expect(dist, thrown).toContain(thrown);
    }
  });

  it("answers flags with their defaults when PostHog is off, and honours overrides in tests", async () => {
    for (const flag of Object.keys(FEATURE_FLAGS) as (keyof typeof FEATURE_FLAGS)[]) {
      expect(await isFlagEnabled(flag, systemActor("test"))).toBe(FEATURE_FLAGS[flag].default);
    }
    recordTelemetry({ "crm-background-jobs": false });
    expect(await isFlagEnabled("crm-background-jobs", systemActor("crm"))).toBe(false);
    expect(await isFlagEnabled("studio-ai-assist", systemActor("crm"))).toBe(true);
  });

  it("reads PostHog's flag answers conservatively", () => {
    expect(resolveFlag("studio-ai-assist", false)).toBe(false);
    expect(resolveFlag("studio-ai-assist", "variant-a")).toBe(true);
    expect(resolveFlag("studio-ai-assist", undefined)).toBe(true);
    expect(resolveFlag("crm-background-jobs", null)).toBe(true);
  });

  it("marks system jobs as non-persons and tags events with their service and groups", () => {
    const events = recordTelemetry();
    trackServer("crm.tick_skipped", { reason: "flag_off" }, systemActor("crm"));
    trackServer("studio.signed_in", { method: "password" }, { distinctId: "u-1", merchantId: "m-1" });
    expect(events).toEqual([
      { event: "crm.tick_skipped", distinctId: "system:crm", groups: {}, properties: { reason: "flag_off", service: "crm", $process_person_profile: false } },
      { event: "studio.signed_in", distinctId: "u-1", groups: { merchant: "m-1" }, properties: { method: "password", service: "studio", merchant_id: "m-1" } },
    ]);
  });

  it("does nothing, and never throws, when PostHog is not configured", () => {
    expect(() => trackServer("pos.order_pushed", { order_id: "o", provider: "esb", attempt: 1 }, systemActor("pos"))).not.toThrow();
  });
});
