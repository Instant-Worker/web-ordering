import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { authenticateDevice, resolveSession, signIn, signOut, type CounterActor, type CounterDevice } from "./auth";
import { cancelEnrollment, completeEnrollment, startEnrollment } from "./enroll";
import { listApprovers, requestApproval, type ApprovalAction, type ApprovalRequest } from "./approvals";
import { runCommand } from "./commands";
import { normalizeVoidLines } from "./voids";
import { latestClosing, previewDay } from "./day-close";
import { CounterError } from "./errors";
import { array, boolean, date, dateTime, int, object, oneOf, optional, parse, positiveRupiah, string, uuid, RUPIAH_MAX } from "./input";
import { listKitchenItems } from "./kitchen";
import { getOrder, listOrders } from "./orders";
import { listCounterPaymentMethods } from "./payments";
import { cancelCounterQris, checkCounterQris, startCounterQris, type CounterQrisDeps } from "./qris";
import { heartbeatInput, lateTickets, recordHeartbeat } from "./heartbeat";
import { listQueuedPrintJobs } from "./printing";
import { currentShift, shiftSummary } from "./shifts";
import { buildSnapshot } from "./snapshot";
import { listStock, listStockMovements } from "./stock";
import { getStoreConfig } from "./store-config";
import { listOpenRejects, MAX_COMMANDS_PER_PUSH, pushOfflineCommands, recordPull } from "./sync";
import { listManualRefunds } from "./manual-refunds";
import { listServiceRequests } from "./service-requests";
import { getTableSession, listTables } from "./tables";
import { listCounterReservations } from "@/server/reservations/counter";
import { businessDate, loadStoreRuntime } from "./context";
import { brandForDevice, getStoreBrand } from "@/server/brand/read";
import { clientIp } from "@/server/http/client-ip";
import { captureServerError, trackServer } from "@/server/telemetry/posthog";
import { counterActor, deviceProps } from "@/server/telemetry/counter";
import { takeawayPickupSlots } from "@/server/order/schedule";
import { configuredSender, otpSendingAvailable } from "@/server/crm/providers";
import type { MessageSender } from "@/server/crm/sender";
import { liveWhatsAppGuard, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { lookupCustomer, lookupWaCode, memberView, sendMemberCode, verifyMember, type MemberTarget } from "./member";

/*
 * HTTP surface of the Counter API, version 1 (ADR-017). Mounted at /api/counter/v1 by a catch-all
 * route handler; kept here as a plain function of (db, Request) so tests call it directly.
 *
 * Headers: `X-Device-Token` on every call; `Authorization: Bearer <session token>` on
 * every call except sign-in; `Idempotency-Key: <uuid>` on every write, which becomes the
 * command id. Bodies and answers are JSON: `{ data }` or `{ error: { code, message, details } }`.
 */

const MAX_BODY_BYTES = 2 * 1024 * 1024;

interface Auth {
  device: CounterDevice;
  actor: CounterActor;
}

interface Env {
  db: Kysely<DB>;
  request: Request;
  url: URL;
  now: Date;
  orderBaseUrl: string | null;
  paymentDeps: CounterQrisDeps;
  /** The WhatsApp sender for member codes, read when a code is sent. */
  otp: () => { sender: MessageSender | null; guard: WhatsAppGuard | null };
}

type Handler = (env: Env, params: string[], auth: Auth) => Promise<Response>;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const ok = (data: unknown, headers: Record<string, string> = {}) => json(200, { data }, headers);

async function readBody(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) throw new CounterError("invalid_input", "Isi permintaan terlalu besar.");
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new CounterError("invalid_input", "Isi permintaan terlalu besar.");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new CounterError("invalid_input", "Isi permintaan bukan JSON yang valid.");
  }
}

function bearer(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) throw new CounterError("unauthorized", "Masuk dulu sebagai kasir.");
  return match[1];
}

function deviceToken(request: Request): string {
  const token = request.headers.get("x-device-token");
  if (!token) throw new CounterError("unauthorized", "Perangkat belum terpasang.");
  return token;
}

function requestMeta(request: Request) {
  return { ip: clientIp((name) => request.headers.get(name)), userAgent: request.headers.get("user-agent") };
}

/** A write endpoint: the request becomes one command, keyed by the Idempotency-Key header. */
function command(type: string, build: (body: Record<string, unknown>, params: string[]) => unknown = (body) => body): Handler {
  return async (env, params, auth) => {
    const commandId = uuid(env.request.headers.get("idempotency-key") ?? undefined, "Idempotency-Key");
    const body = await readBody(env.request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CounterError("invalid_input", "body: harus objek");
    const outcome = await runCommand(
      env.db,
      { commandId, type, payload: build(body as Record<string, unknown>, params) },
      { device: auth.device, actor: auth.actor, now: env.now, offline: false, deviceCreatedAt: null, syncRunId: null, orderBaseUrl: env.orderBaseUrl },
    );
    return ok(outcome.result, outcome.status === "replayed" ? { "idempotent-replayed": "true" } : {});
  };
}

const pushInput = object({
  appVersion: optional(string({ max: 40 })),
  commands: array(
    object({
      commandId: uuid,
      type: string({ max: 60 }),
      membershipId: uuid,
      deviceCreatedAt: dateTime,
      payload: (value: unknown) => value,
    }),
    { min: 1, max: MAX_COMMANDS_PER_PUSH },
  ),
});

const routes: { method: string; pattern: string[]; handler: Handler }[] = [];
const route = (method: string, path: string, handler: Handler) => routes.push({ method, pattern: path.split("/"), handler });

route("GET", "me", async (env, _params, { device, actor }) => {
  const brand = await getStoreBrand(env.db, device.merchantId, device.storeId);
  return ok({
    device: { id: device.id, code: device.code, name: device.name },
    store: { id: device.storeId, code: device.storeCode, name: device.storeName },
    merchant: { id: device.merchantId, name: device.merchantName, slug: device.merchantSlug },
    brand: brand ? brandForDevice(brand) : null,
    cashier: { membershipId: actor.membershipId, name: actor.fullName, email: actor.email, role: actor.roleName, permissions: [...actor.permissions].sort() },
  });
});
route("POST", "auth/logout", async (env, _params, { device, actor }) => {
  if (actor.sessionId) await signOut(env.db, actor.sessionId, env.now);
  trackServer("counter.cashier_signed_out", deviceProps(device), counterActor(device, actor));
  return ok({ signedOut: true });
});

route("GET", "sync/pull", async (env, _params, { device, actor }) => {
  const snapshot = await buildSnapshot(env.db, device, actor, env.url.searchParams.get("cursor"), env.now);
  await recordPull(env.db, device, snapshot.cursor, env.request.headers.get("x-app-version"), env.now);
  return ok(snapshot);
});
route("POST", "sync/push", async (env, _params, { device, actor }) => {
  const body = parse(pushInput, await readBody(env.request));
  const pushed = await pushOfflineCommands(env.db, device, { appVersion: body.appVersion ?? null, commands: body.commands }, { now: env.now, orderBaseUrl: env.orderBaseUrl });
  trackServer(
    "counter.sync_pushed",
    {
      ...deviceProps(device),
      commands: body.commands.length,
      applied: pushed.results.filter((r) => r.status === "applied").length,
      rejected: pushed.results.filter((r) => r.status === "rejected").length,
      app_version: body.appVersion ?? null,
    },
    counterActor(device, actor),
  );
  return ok(pushed);
});
route("GET", "sync/rejects", async (env, _params, { device }) => ok(await listOpenRejects(env.db, device)));

route("GET", "orders", async (env, _params, { device }) => {
  const asked = env.url.searchParams.get("scope");
  const scope = asked === "today" || asked === "scheduled" ? asked : "open";
  const day = env.url.searchParams.get("date");
  return ok(await listOrders({ db: env.db, device, now: env.now }, { scope, businessDate: day ? parse(date, day) : undefined }));
});
route("GET", "orders/:id", async (env, [id], { device }) => ok(await getOrder(env.db, device.storeId, parse(uuid, id), env.now)));
route("POST", "orders", command("order.create"));
route("POST", "orders/:id/void", command("order.void_items", (body, [id]) => ({ ...body, orderId: id })));
route("POST", "orders/:id/discounts", command("order.discount", (body, [id]) => ({ ...body, orderId: id })));
route("DELETE", "orders/:id/discounts/:discountId", command("order.remove_discount", (_body, [id, discountId]) => ({ orderId: id, discountId })));
route("POST", "orders/:id/cancel", command("order.cancel", (body, [id]) => ({ ...body, orderId: id })));
route("DELETE", "orders/:id", command("order.delete_test", (_body, [id]) => ({ orderId: id })));

// Manager approval (ADR-057): online only and not commands, so a wrong PIN is recorded and counted
// even though the answer is a refusal, and nothing about a PIN is ever queued on the device.
const approvalAction = oneOf<ApprovalAction>(["void", "cancel", "discount"]);
route("GET", "approvers", async (env, _params, { device }) => {
  const action = parse(approvalAction, env.url.searchParams.get("action") ?? undefined);
  return ok({ approvers: await listApprovers(env.db, device, action, env.now) });
});
const approvalInput = object({
  action: approvalAction,
  orderId: uuid,
  /** `orderId` is the id the app made for an order it has not sent yet (#281); discounts only. */
  newOrder: optional(boolean),
  /** With `newOrder`: the cart subtotal shown to the manager; the approval is for that basket only. */
  subtotal: optional(int({ min: 1, max: RUPIAH_MAX })),
  managerId: uuid,
  pin: string({ min: 1, max: 12 }),
  reason: string({ max: 300 }),
  itemIds: optional(array(uuid, { min: 1, max: 200 })),
  lines: optional(array(object({ itemId: uuid, qty: int({ min: 1, max: 9999 }) }), { min: 1, max: 200 })),
  amount: optional(int({ min: 1, max: RUPIAH_MAX })),
  percent: optional(string({ max: 7 })),
});
route("POST", "approvals", async (env, _params, { device, actor }) => {
  const body = parse(approvalInput, await readBody(env.request));
  let request: ApprovalRequest;
  if (body.action === "void") {
    // Read the same way the void command reads them, so whole lines get their current quantity.
    const items = await env.db
      .selectFrom("order_items as oi")
      .innerJoin("orders as o", "o.id", "oi.order_id")
      .select(["oi.id", "oi.depth", "oi.qty", "oi.voided_at"])
      .where("o.id", "=", body.orderId)
      .where("o.store_id", "=", device.storeId)
      .where("o.merchant_id", "=", device.merchantId)
      .execute();
    request = { action: "void", lines: normalizeVoidLines(items, body) };
  } else if (body.action === "discount") {
    if ((body.amount === undefined) === (body.percent === undefined)) throw new CounterError("invalid_input", "Diskon diisi nominal atau persen, salah satu.");
    if (body.percent !== undefined && !/^\d{1,3}(\.\d{1,3})?$/.test(body.percent)) throw new CounterError("invalid_input", "percent: harus persen", { field: "percent" });
    request = { action: "discount", amount: body.amount, percent: body.percent };
  } else {
    request = { action: "cancel" };
  }
  const approval = await requestApproval(env.db, device, actor, { managerId: body.managerId, pin: body.pin, orderId: body.orderId, newOrder: body.newOrder === true, subtotal: body.subtotal, reason: body.reason, request }, env.now);
  return ok(approval);
});
// The guest at the till (#403, ADR-077). Lookup and verification are routes, not commands: a wrong
// code's try must be stored even though the answer is a refusal (as approvals above). Using a voucher
// or a reward is a command, so the same Idempotency-Key never uses it twice.
route("GET", "customers/lookup", async (env, _params, { device, actor }) =>
  ok(await lookupCustomer(env.db, device, actor, env.url.searchParams.get("phone") ?? undefined, env.now)),
);
route("GET", "customers/wa-code", async (env, _params, { device, actor }) =>
  ok(await lookupWaCode(env.db, device, actor, env.url.searchParams.get("phone") ?? undefined, env.now, env.url.searchParams.get("reveal") === "1")),
);
// The same panel on a table bill (#611, ADR-081): one number, one proof and one voucher per payment.
for (const [prefix, target] of [
  ["orders", (id: string): MemberTarget => ({ orderId: id })],
  ["table-sessions", (id: string): MemberTarget => ({ tableSessionId: id })],
] as const) {
  route("POST", `${prefix}/:id/member/code`, async (env, [id], { device, actor }) => {
    const body = parse(object({ phone: string({ min: 1, max: 20 }) }), await readBody(env.request));
    const { sender, guard } = env.otp();
    return ok(await sendMemberCode(env.db, device, actor, { target: target(parse(uuid, id)), phone: body.phone }, sender, guard, env.now));
  });
  route("POST", `${prefix}/:id/member/verify`, async (env, [id], { device, actor }) => {
    const body = parse(
      object({ phone: optional(string({ min: 1, max: 20 })), code: optional(string({ min: 1, max: 12 })), memberToken: optional(string({ min: 1, max: 80 })) }),
      await readBody(env.request),
    );
    if (!body.memberToken && (!body.phone || !body.code)) throw new CounterError("invalid_input", "Isi nomor HP dan kode, atau pindai QR member.");
    return ok(await verifyMember(env.db, device, actor, { target: target(parse(uuid, id)), ...body }, env.now));
  });
  route("GET", `${prefix}/:id/member`, async (env, [id], { device, actor }) => ok(await memberView(env.db, device, actor, target(parse(uuid, id)), env.now)));
}
route("POST", "orders/:id/customer-phone", command("order.customer_phone", (body, [id]) => ({ ...body, orderId: id })));
route("POST", "orders/:id/member-voucher", command("order.member_voucher", (body, [id]) => ({ ...body, orderId: id })));
route("POST", "orders/:id/member-reward", command("order.member_reward", (body, [id]) => ({ ...body, orderId: id })));
route("POST", "orders/:id/wa-code", command("order.wa_code", (body, [id]) => ({ ...body, orderId: id })));
route("POST", "table-sessions/:id/customer-phone", command("table_session.customer_phone", (body, [id]) => ({ ...body, tableSessionId: id })));
route("POST", "table-sessions/:id/member-voucher", command("table_session.member_voucher", (body, [id]) => ({ ...body, tableSessionId: id })));
route("POST", "table-sessions/:id/member-reward", command("table_session.member_reward", (body, [id]) => ({ ...body, tableSessionId: id })));
route("POST", "orders/:id/print-kitchen", command("print.kitchen", (body, [id]) => ({ ...body, orderId: id })));
route("POST", "orders/:id/receipt", command("order.send_receipt", (body, [id]) => ({ ...body, orderId: id })));

route("GET", "payment-methods", async (env, _params, { device }) => ok(await listCounterPaymentMethods({ db: env.db, device })));
route("POST", "payments", command("payment.create"));
// Counter QRIS (#154): online only, through the payment gateway, so not offline commands. The payment
// id is the idempotency key: the same id answers the same QR and never charges twice.
const qrisStart = object({ id: uuid, orderId: optional(uuid), tableSessionId: optional(uuid), amount: positiveRupiah, shiftId: optional(uuid) });
route("POST", "payments/qris", async (env, _params, { device, actor }) => {
  const body = parse(qrisStart, await readBody(env.request));
  return ok(await startCounterQris(env.db, device, actor, body, env.paymentDeps, env.now));
});
route("GET", "payments/:id", async (env, [id], { device, actor }) => ok(await checkCounterQris(env.db, device, actor, parse(uuid, id), env.paymentDeps, env.now)));
route("POST", "payments/:id/cancel", async (env, [id], { device, actor }) => ok(await cancelCounterQris(env.db, device, actor, parse(uuid, id), env.paymentDeps, env.now)));

route("GET", "tables", async (env, _params, { device }) => ok(await listTables({ db: env.db, device, now: env.now })));
route("POST", "table-sessions", command("table_session.open"));
route("GET", "table-sessions/:id", async (env, [id], { device }) => ok(await getTableSession(env.db, device.storeId, parse(uuid, id), env.now)));
route("POST", "table-sessions/:id/move", command("table_session.move", (body, [id]) => ({ ...body, tableSessionId: id })));
route("POST", "table-sessions/:id/bill", command("table_session.request_bill", (body, [id]) => ({ ...body, tableSessionId: id })));
route("POST", "table-sessions/:id/close", command("table_session.close", (body, [id]) => ({ ...body, tableSessionId: id })));

route("GET", "reservations", async (env, _params, { device }) => ok(await listCounterReservations({ db: env.db, device, now: env.now })));
route("POST", "reservations/:id/mark", command("reservation.mark", (body, [id]) => ({ ...body, reservationId: id })));
route("GET", "service-requests", async (env, _params, { device }) => ok(await listServiceRequests({ db: env.db, device })));
route("POST", "service-requests/:id/done", command("service_request.resolve", (_body, [id]) => ({ requestId: id })));

route("GET", "refunds/pending", async (env, _params, { device, actor }) => ok(await listManualRefunds({ db: env.db, device, actor })));
route("POST", "refunds/:id/done", command("refund.complete", (_body, [id]) => ({ refundId: id })));

route("GET", "shifts/current", async (env, _params, { device }) => ok(await currentShift({ db: env.db, device })));
route("GET", "shifts/:id", async (env, [id], { device }) => ok(await shiftSummary(env.db, device.storeId, parse(uuid, id))));
route("POST", "shifts", command("shift.open"));
route("POST", "shifts/:id/close", command("shift.close", (body, [id]) => ({ ...body, shiftId: id })));
route("POST", "cash-movements", command("cash_movement.create"));

route("GET", "kitchen/items", async (env, _params, { device }) => {
  const status = env.url.searchParams.get("status");
  const statuses = status ? status.split(",").filter((s) => ["queued", "preparing", "ready", "served"].includes(s)) : undefined;
  return ok(await listKitchenItems({ db: env.db, device }, { statuses }));
});
route("POST", "kitchen/items/status", command("kitchen.update"));

route("GET", "stock", async (env, _params, { device }) => ok(await listStock({ db: env.db, device })));
route("GET", "stock/:dishId/movements", async (env, [dishId], { device }) => ok(await listStockMovements({ db: env.db, device }, parse(uuid, dishId))));
route("POST", "stock/movements", command("stock.movement"));
route("POST", "stock/counts", command("stock.count"));
route("PATCH", "stock/:dishId", command("stock.settings", (body, [dishId]) => ({ ...body, dishId })));

route("GET", "print-jobs", async (env, _params, { device }) => ok(await listQueuedPrintJobs({ db: env.db, device }, env.now)));
// Detak perangkat (KSR-04): laporan keadaan, bukan perintah, jadi bukan command; mengirim ulang aman.
route("POST", "devices/heartbeat", async (env, _params, { device }) => {
  const body = parse(heartbeatInput, await readBody(env.request));
  return ok(await recordHeartbeat(env.db, device, body, env.now));
});
route("GET", "print-jobs/late", async (env, _params, { device }) => ok(await lateTickets(env.db, device.storeId, env.now)));
route("POST", "print-jobs", command("print.document"));
route("POST", "print-jobs/:id/claim", command("print.claim", (body, [id]) => ({ ...body, jobId: id })));
route("PATCH", "print-jobs/:id", command("print.status", (body, [id]) => ({ ...body, jobId: id })));
route("POST", "print-jobs/:id/resolve", command("print.resolve", (body, [id]) => ({ ...body, jobId: id })));

route("GET", "store-config", async (env, _params, { device }) => ok(await getStoreConfig({ db: env.db, device })));
route("PATCH", "store-config", command("store.update"));
route("PUT", "store-config/channels/:channel", command("store.channel", (body, [channel]) => ({ ...body, channel })));
// Scheduled takeaway (ADR-043): the slots a cashier may give as `scheduledFor` on order.create.
route("GET", "pickup-slots", async (env, _params, { device }) => ok(await takeawayPickupSlots(env.db, device.storeId, env.now)));
route("POST", "dishes/:id/availability", command("dish.availability", (body, [id]) => ({ ...body, dishId: id })));
route("PUT", "device/stations", command("device.stations"));

route("GET", "reports/day", async (env, _params, { device, actor }) => {
  const runtime = await loadStoreRuntime(env.db, device.storeId);
  const day = env.url.searchParams.get("date");
  return ok(await previewDay(env.db, device, actor, day ? parse(date, day) : businessDate(runtime, env.now), env.now));
});
route("GET", "day-closings/:date", async (env, [day], { device, actor }) => ok(await latestClosing(env.db, device, actor, parse(date, day))));
route("POST", "day-closings", command("day.close"));

function match(method: string, path: string[]): { handler: Handler; params: string[] } | "method" | null {
  let methodMismatch = false;
  for (const candidate of routes) {
    if (candidate.pattern.length !== path.length) continue;
    const params: string[] = [];
    const hit = candidate.pattern.every((part, i) => {
      if (part.startsWith(":")) {
        params.push(decodeURIComponent(path[i]));
        return true;
      }
      return part === path[i];
    });
    if (!hit) continue;
    if (candidate.method === method) return { handler: candidate.handler, params };
    methodMismatch = true;
  }
  return methodMismatch ? "method" : null;
}

/** The route without ids, so Sentry groups `orders/<uuid>/void` from every order together. */
function routeLabel(path: string[]): string {
  return path.map((part) => (/^[0-9a-f-]{36}$/i.test(part) || /^\d{4}-\d{2}-\d{2}$/.test(part) ? ":id" : part)).join("/");
}

export interface CounterHttpOptions {
  now?: Date;
  orderBaseUrl?: string | null;
  /** Tests pass a fake gateway here. */
  paymentDeps?: CounterQrisDeps;
  /** Tests pass a fake WhatsApp sender for member codes; by default the configured one (#403). */
  otpSender?: MessageSender | null;
  otpGuard?: WhatsAppGuard | null;
}

function otpFrom(options: CounterHttpOptions) {
  return () => {
    if (options.otpSender !== undefined) return { sender: options.otpSender, guard: options.otpGuard ?? null };
    const available = otpSendingAvailable();
    return { sender: available ? configuredSender() : null, guard: available ? liveWhatsAppGuard(process.env) : null };
  };
}

export async function handleCounterRequest(db: Kysely<DB>, request: Request, path: string[], options: CounterHttpOptions = {}): Promise<Response> {
  const now = options.now ?? new Date();
  const env: Env = { db, request, url: new URL(request.url), now, orderBaseUrl: options.orderBaseUrl ?? null, paymentDeps: options.paymentDeps ?? {}, otp: otpFrom(options) };
  const key = path.join("/");
  try {
    if (key === "auth/login" && request.method === "POST") {
      const device = await authenticateDevice(db, deviceToken(request), now);
      const body = parse(object({ email: string({ max: 200 }), password: string({ max: 200 }) }), await readBody(request));
      const session = await signIn(db, device, body, requestMeta(request), now).catch((error: unknown) => {
        if (error instanceof CounterError) trackServer("counter.cashier_sign_in_failed", { error_code: error.code }, counterActor(device));
        throw error;
      });
      trackServer("counter.cashier_signed_in", { ...deviceProps(device), role: session.actor.roleName }, counterActor(device, session.actor));
      return ok({
        sessionToken: session.sessionToken,
        expiresAt: session.expiresAt,
        cashier: {
          membershipId: session.actor.membershipId,
          name: session.actor.fullName,
          email: session.actor.email,
          role: session.actor.roleName,
          permissions: [...session.actor.permissions].sort(),
        },
      });
    }

    // Pairing a device inside the app (KSR-11): before the app has a device token, so it has none of the
    // two credentials every other route needs. The pairing token it gets answers only these three calls.
    if (key === "enroll/session" && request.method === "POST") {
      const body = parse(object({ email: string({ max: 200 }), password: string({ max: 200 }) }), await readBody(request));
      const started = await startEnrollment(db, body, requestMeta(request), now).catch((error: unknown) => {
        if (error instanceof CounterError) trackServer("counter.device_enroll_refused", { error_code: error.code }, { distinctId: "anonymous" });
        throw error;
      });
      return ok({ enrollToken: started.enrollToken, expiresAt: started.expiresAt, account: started.account, stores: started.stores });
    }
    if (key === "enroll/session" && request.method === "DELETE") {
      await cancelEnrollment(db, bearer(request), now);
      return ok({ cancelled: true });
    }
    if (key === "enroll/device" && request.method === "POST") {
      const requestId = uuid(request.headers.get("idempotency-key") ?? undefined, "Idempotency-Key");
      const body = parse(object({ storeId: uuid, name: optional(string({ min: 0, max: 120 })), appVersion: optional(string({ max: 40 })) }), await readBody(request));
      const enrolled = await completeEnrollment(db, bearer(request), { ...body, requestId }, now).catch((error: unknown) => {
        if (error instanceof CounterError) trackServer("counter.device_enroll_refused", { error_code: error.code }, { distinctId: "anonymous" });
        throw error;
      });
      trackServer(
        "counter.device_enrolled",
        { merchant_id: enrolled.merchantId, store_id: enrolled.store.id, device_id: enrolled.device.id },
        { distinctId: `device:${enrolled.device.id}`, merchantId: enrolled.merchantId, storeId: enrolled.store.id },
      );
      return ok({
        deviceToken: enrolled.deviceToken,
        device: enrolled.device,
        store: enrolled.store,
        session: enrolled.session && {
          sessionToken: enrolled.session.sessionToken,
          expiresAt: enrolled.session.expiresAt,
          cashier: {
            membershipId: enrolled.session.cashier.membershipId,
            name: enrolled.session.cashier.fullName,
            email: enrolled.session.cashier.email,
            role: enrolled.session.cashier.roleName,
            permissions: enrolled.session.cashier.permissions,
          },
        },
      });
    }

    const found = match(request.method, path);
    if (found === null) throw new CounterError("not_found", "Alamat API tidak dikenal.");
    if (found === "method") return json(405, { error: { code: "method_not_allowed", message: "Metode tidak didukung untuk alamat ini." } });
    const device = await authenticateDevice(db, deviceToken(request), now);
    const actor = await resolveSession(db, device, bearer(request), now);
    return await found.handler(env, found.params, { device, actor });
  } catch (error) {
    if (error instanceof CounterError) {
      return json(error.status, { error: { code: error.code, message: error.message, details: error.details ?? null } });
    }
    console.error("counter api error", { path: key, method: request.method }, error);
    captureServerError(error, { service: "counter", tags: { route: `${request.method} ${routeLabel(path)}` } });
    return json(500, { error: { code: "server_error", message: "Terjadi kesalahan di server. Coba lagi." } });
  }
}
