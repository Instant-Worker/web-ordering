// ESB: dihapus permanen nanti
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { PosConfigError, posTargetFor, type PosIntegrationRow, type PosTarget } from "./factory";
import { dueNow, duePushJobs, runOrderPushJob, type JobOutcome } from "./jobs";
import { PUSH_MENU, dueMenuJobs, runMenuPushJob } from "./menu-jobs";
import { esbDisabled } from "./esb-switch";
import { releaseScheduledKitchenTickets } from "@/server/counter/printing";

/*
 * One pass of POS background work: every due order push and menu push, each run with the adapter
 * of its own integration. A scheduler calls it every minute through `POST /api/internal/pos/tick`
 * (ADR-036). Overlapping passes are safe: a job is claimed by one conditional update, and a claimed
 * job belongs to its worker until its lease runs out (jobs.ts).
 *
 * An integration that is set up wrongly (a live one without its token, say) has its jobs left
 * queued and untouched, and is reported, so a paid order is neither sent to the wrong place nor
 * marked `pos_failed` for a configuration mistake.
 */

export interface PosTickReport {
  orders: Record<JobOutcome, number>;
  menus: Record<JobOutcome, number>;
  /** Scheduled orders whose kitchen tickets this pass released (ADR-043). */
  kitchen: { released: number };
  /** Integrations whose due jobs were left queued: paused, or set up wrongly (then also in `errors`). */
  held: string[];
  errors: { integrationId: string | null; jobId: string | null; message: string }[];
  /** Things to look at that do not hold any job, such as an ignored config key. */
  warnings: { integrationId: string; message: string }[];
}

export interface PosTickOptions {
  now?: Date;
  /** Jobs of each kind taken per pass. */
  limit?: number;
  /** Jobs run at the same time. */
  concurrency?: number;
  /** Builds the adapter for an integration; tests pass one with a fake fetch. */
  targetFor?: (row: PosIntegrationRow) => PosTarget;
}

const emptyCounts = (): Record<JobOutcome, number> => ({ succeeded: 0, retry: 0, dead: 0, skipped: 0 });

async function inBatches<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  for (let start = 0; start < items.length; start += size) {
    await Promise.all(items.slice(start, start + size).map(work));
  }
}

export async function runPosTick(db: Kysely<DB>, options: PosTickOptions = {}): Promise<PosTickReport> {
  const { now, limit = 20, concurrency = 4, targetFor = (row) => posTargetFor(row) } = options;
  const report: PosTickReport = { orders: emptyCounts(), menus: emptyCounts(), kitchen: { released: 0 }, held: [], errors: [], warnings: [] };

  // Scheduled orders reach the kitchen on this tick too, POS or not; their POS jobs are simply due then.
  const kitchen = await releaseScheduledKitchenTickets(db, now ?? new Date());
  report.kitchen.released = kitchen.released.length;
  for (const failure of kitchen.errors) report.errors.push({ integrationId: null, jobId: null, message: `kitchen release ${failure.orderId}: ${failure.message}` });

  // ESB: dihapus permanen nanti (ADR-100). Switched off, no ESB job is taken, retried or marked failed.
  if (esbDisabled()) return report;

  // The POS integrations with work due. Each one's adapter is chosen once per pass, before any job is
  // taken, so jobs held back for one integration never use up the pass's limit for the others.
  const integrations = await db
    .selectFrom("integrations as i")
    .innerJoin("integration_providers as p", "p.code", "i.provider_code")
    .select(["i.id", "i.provider_code", "i.status", "i.config", "i.credentials_ref", "p.capabilities"])
    .where("p.category", "=", "pos")
    .where("i.id", "in", (eb) =>
      eb
        .selectFrom("integration_jobs")
        .select("integration_id")
        .where("action", "in", ["push_order", PUSH_MENU])
        .where(dueNow(now)),
    )
    .execute();

  const targets = new Map<string, PosTarget>();
  for (const integration of integrations) {
    // A paused integration keeps its jobs queued until it is active again.
    if (integration.status !== "active") {
      report.held.push(integration.id);
      continue;
    }
    try {
      const target = targetFor(integration);
      targets.set(integration.id, target);
      for (const message of target.warnings ?? []) report.warnings.push({ integrationId: integration.id, message });
    } catch (error) {
      if (!(error instanceof PosConfigError)) throw error;
      report.held.push(integration.id);
      report.errors.push({ integrationId: integration.id, jobId: null, message: error.message });
    }
  }
  if (targets.size === 0) return report;

  const ready = [...targets.keys()];
  const [orderIds, menuIds] = await Promise.all([duePushJobs(db, now, limit, ready), dueMenuJobs(db, now, limit, ready)]);
  const jobIds = [...orderIds, ...menuIds];
  if (jobIds.length === 0) return report;
  const jobs = await db.selectFrom("integration_jobs").select(["id", "integration_id", "action"]).where("id", "in", jobIds).execute();

  await inBatches(jobs, concurrency, async (job) => {
    const target = targets.get(job.integration_id);
    if (!target) return;
    try {
      if (job.action === PUSH_MENU) report.menus[await runMenuPushJob(db, job.id, target.create(), now)] += 1;
      else report.orders[await runOrderPushJob(db, job.id, target.create(), now)] += 1;
    } catch (error) {
      // The job functions record POS failures themselves; this is the database failing around them.
      report.errors.push({ integrationId: job.integration_id, jobId: job.id, message: (error as Error).message });
    }
  });
  return report;
}
