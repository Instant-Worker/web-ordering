import type { Kysely } from "kysely";
import type { DB, Json } from "@/server/db/types";
import { offlineActor, type CounterDevice } from "./auth";
import { recordIdForCommand, runCommand, tableForCommand, type CommandEnvelope } from "./commands";
import { CounterError } from "./errors";

/*
 * Offline replay (ADR-014, ADR-017). The device sends the commands it queued, oldest first, each with
 * the cashier who did it and the device time. They run one by one in order; a refused command is kept
 * in device_sync_rejects with its payload and the rest carry on, so one bad row never blocks a day of
 * sales. A command that was applied before (the device lost the answer) comes back as `replayed`.
 */

export const MAX_COMMANDS_PER_PUSH = 500;
/** A device clock further ahead than this is wrong, and its business dates would be too. */
const MAX_CLOCK_AHEAD_MS = 10 * 60 * 1000;
/**
 * The oldest offline work accepted. A device is not offline for weeks; an older time means its clock
 * was wrong (reset to a factory date), and accepting it would file sales under a long-closed day.
 */
const MAX_OFFLINE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface OfflineCommand extends CommandEnvelope {
  membershipId: string;
  deviceCreatedAt: Date;
}

export interface PushResult {
  runId: string;
  status: "succeeded" | "partial" | "failed";
  results: { commandId: string; status: "applied" | "replayed" | "rejected"; result?: unknown; error?: { code: string; message: string } }[];
}

export async function pushOfflineCommands(
  db: Kysely<DB>,
  device: CounterDevice,
  input: { appVersion: string | null; commands: OfflineCommand[] },
  options: { now: Date; orderBaseUrl: string | null },
): Promise<PushResult> {
  const run = await db
    .insertInto("device_sync_runs")
    .values({ device_id: device.id, direction: "push", records_received: input.commands.length, app_version: input.appVersion, started_at: options.now })
    .returning("id")
    .executeTakeFirstOrThrow();

  const results: PushResult["results"] = [];
  let applied = 0;
  let rejected = 0;
  for (const command of input.commands) {
    try {
      if (command.deviceCreatedAt.getTime() > options.now.getTime() + MAX_CLOCK_AHEAD_MS) {
        throw new CounterError("unprocessable", "Jam perangkat lebih cepat dari jam server. Atur jam perangkat lalu kirim ulang.", {
          reason: "clock_ahead",
        });
      }
      if (command.deviceCreatedAt.getTime() < options.now.getTime() - MAX_OFFLINE_AGE_MS) {
        throw new CounterError("unprocessable", "Jam perangkat jauh tertinggal dari jam server. Atur jam perangkat lalu kirim ulang.", {
          reason: "clock_behind",
        });
      }
      const actor = await offlineActor(db, device, command.membershipId, command.deviceCreatedAt);
      const outcome = await runCommand(db, command, {
        device,
        actor,
        now: options.now,
        offline: true,
        deviceCreatedAt: command.deviceCreatedAt,
        syncRunId: run.id,
        orderBaseUrl: options.orderBaseUrl,
      });
      if (outcome.status === "applied") applied += 1;
      results.push({ commandId: command.commandId, status: outcome.status, result: outcome.result });
    } catch (error) {
      rejected += 1;
      const known = error instanceof CounterError;
      const message = known ? error.message : `Server gagal memproses perintah: ${(error as Error).message}`;
      if (!known) console.error("counter sync command failed", { deviceId: device.id, commandId: command.commandId, type: command.type }, error);
      await db
        .insertInto("device_sync_rejects")
        .values({
          run_id: run.id,
          table_name: tableForCommand(command.type),
          record_id: recordIdForCommand(command.type, command.payload) ?? command.commandId,
          reason: known ? `${error.code}: ${message}` : message,
          payload: JSON.stringify({
            commandId: command.commandId,
            type: command.type,
            membershipId: command.membershipId,
            deviceCreatedAt: command.deviceCreatedAt.toISOString(),
            payload: command.payload,
          }) as unknown as Json,
        })
        .execute();
      results.push({ commandId: command.commandId, status: "rejected", error: { code: known ? error.code : "server_error", message } });
    }
  }

  const status = rejected === 0 ? "succeeded" : rejected === input.commands.length ? "failed" : "partial";
  await db
    .updateTable("device_sync_runs")
    .set({
      finished_at: new Date(),
      records_applied: applied,
      records_rejected: rejected,
      status,
      error: rejected ? `${rejected} perintah ditolak` : null,
    })
    .where("id", "=", run.id)
    .execute();
  await db.updateTable("ordering_devices").set({ last_synced_at: options.now }).where("id", "=", device.id).execute();
  return { runId: run.id, status, results };
}

/** Logs a pull and remembers the cursor the device now holds. */
export async function recordPull(db: Kysely<DB>, device: CounterDevice, cursor: string, appVersion: string | null, now: Date) {
  await db
    .insertInto("device_sync_runs")
    .values({ device_id: device.id, direction: "pull", status: "succeeded", started_at: now, finished_at: now, app_version: appVersion })
    .execute();
  await db
    .updateTable("ordering_devices")
    .set({ sync_cursor: cursor, last_synced_at: now, ...(appVersion ? { app_version: appVersion } : {}) })
    .where("id", "=", device.id)
    .execute();
}

/** Offline commands from this device the server refused and nobody has resolved yet. */
export async function listOpenRejects(db: Kysely<DB>, device: CounterDevice) {
  const rows = await db
    .selectFrom("device_sync_rejects as r")
    .innerJoin("device_sync_runs as s", "s.id", "r.run_id")
    .select(["r.id", "r.table_name", "r.record_id", "r.reason", "r.payload", "r.created_at"])
    .where("s.device_id", "=", device.id)
    .where("r.resolved_at", "is", null)
    .orderBy("r.id")
    .limit(200)
    .execute();
  return rows.map((row) => ({ id: Number(row.id), table: row.table_name, recordId: row.record_id, reason: row.reason, payload: row.payload, createdAt: row.created_at }));
}
