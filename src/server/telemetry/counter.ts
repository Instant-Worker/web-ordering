import { counterCommandEvent, type CounterCommandProps } from "@/lib/telemetry/events";
import type { CounterActor, CounterDevice } from "@/server/counter/auth";
import { CounterError } from "@/server/counter/errors";
import { captureServerError, trackServer, type Actor } from "./posthog";

/*
 * Counter telemetry. Every write the cashier app makes is a command (docs/COUNTER_API.md), online or
 * replayed from the offline queue, so recording commands in one place covers every Counter action.
 * Events carry ids, counts, amounts and enums read from the command; never the customer name, notes
 * or reasons a cashier typed.
 */

export function counterActor(device: CounterDevice, actor?: Pick<CounterActor, "userId"> | null): Actor {
  return { distinctId: actor?.userId ?? `device:${device.id}`, merchantId: device.merchantId, storeId: device.storeId };
}

export function deviceProps(device: CounterDevice) {
  return { merchant_id: device.merchantId, store_id: device.storeId, device_id: device.id };
}

interface CommandContext {
  device: CounterDevice;
  actor: CounterActor;
  offline: boolean;
}

const pick = <T,>(value: unknown, guard: (v: unknown) => v is T): T | undefined => (guard(value) ? value : undefined);
const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";

/** The few safe details worth slicing by, read from a command's payload. */
export function commandDetails(type: string, payload: unknown): Partial<CounterCommandProps> {
  if (typeof payload !== "object" || payload === null) return {};
  const p = payload as Record<string, unknown>;
  const details: Partial<CounterCommandProps> = {};
  const items = Array.isArray(p.items) ? p.items : Array.isArray(p.itemIds) ? p.itemIds : null;
  if (items) details.item_count = items.length;
  details.channel = pick(p.channel, isString);
  details.method = pick(p.method, isString);
  details.reprint = pick(p.reprint, isBoolean);
  details.error_code = pick(p.errorCode, isString);
  details.outcome = pick(p.outcome, isString);
  details.status = pick(p.status, isString);
  switch (type) {
    case "payment.create":
    case "cash_movement.create":
      details.amount_rupiah = pick(p.amount, isNumber);
      if (type === "cash_movement.create") details.kind = pick(p.type, isString);
      break;
    case "shift.open":
      details.amount_rupiah = pick(p.openingCash, isNumber);
      break;
    case "shift.close":
      details.amount_rupiah = pick(p.countedCash, isNumber);
      break;
    case "order.create":
      details.amount_rupiah = pick(p.expectedGrandTotal, isNumber);
      break;
    case "order.discount":
      details.amount_rupiah = pick(p.amount, isNumber);
      details.kind = p.percent !== undefined ? "percent" : "amount";
      break;
    case "print.document":
    case "print.record":
      details.kind = pick(p.kind ?? p.type, isString);
      break;
    case "stock.movement":
      details.movement_type = pick(p.type, isString);
      break;
    case "dish.availability":
      details.status = p.isAvailable === true ? "available" : p.isAvailable === false ? "sold_out" : undefined;
      break;
    case "store.channel":
      details.status = p.isEnabled === true ? "enabled" : p.isEnabled === false ? "disabled" : undefined;
      break;
    case "store.update":
      details.status = p.isPaused === true ? "paused" : p.isPaused === false ? "open" : undefined;
      break;
  }
  return Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined)) as Partial<CounterCommandProps>;
}

/** A command that changed something. Replays of an already applied command are not counted again. */
export function trackCounterCommand(type: string, payload: unknown, context: CommandContext): void {
  const event = counterCommandEvent(type);
  if (!event) return;
  trackServer(
    event,
    { ...deviceProps(context.device), offline: context.offline, command: type, ...commandDetails(type, payload) },
    counterActor(context.device, context.actor),
  );
}

/**
 * A command the server refused. A CounterError is a business answer (table taken, shift closed) and
 * only counted; anything else is a bug and also goes to Sentry.
 */
export function trackCounterCommandFailed(type: string, error: unknown, context: CommandContext): void {
  const code = error instanceof CounterError ? error.code : "server_error";
  trackServer(
    "counter.command_rejected",
    { ...deviceProps(context.device), offline: context.offline, command: type, error_code: code },
    counterActor(context.device, context.actor),
  );
  if (!(error instanceof CounterError)) {
    captureServerError(error, {
      service: "counter",
      tags: { command: type, offline: context.offline, merchant_id: context.device.merchantId, store_id: context.device.storeId, device_id: context.device.id },
    });
  }
}
