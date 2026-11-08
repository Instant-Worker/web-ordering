import {
  buildPrintRequest,
  opensDrawer,
  printThroughShell,
  type NativePrintOutcome,
  type NativePrinterStatus,
  type PrinterConnection,
  type PrinterDriver,
  type PrinterTarget,
  type ServanaCounterNative,
} from "./bridge";
import { isPrintDocument } from "./documents";
import { printerError, type PrinterErrorCode, type PrinterErrorInfo } from "./errors";

/*
 * Drives the print jobs of one Counter device (ADR-022). The rules that keep a ticket from being lost
 * or printed twice:
 *
 * 1. A job is claimed on the server before it is printed, so only one device prints it.
 * 2. Every step is written to a journal on the device before it happens, without the job's document,
 *    which holds customer data (JournalJob). After a crash, a job that was being sent to the printer
 *    is reported uncertain, never sent again on its own.
 * 3. Claims and reports carry an idempotency key kept in the journal, so a retry after a lost answer
 *    gets the first answer back.
 * 4. Only a job that surely did not print (failed) is retried by the app. An uncertain job waits for
 *    the cashier: "it printed" or "print again", and the second copy says CETAK ULANG.
 * 5. The printer's status is checked before claiming, so a printer without paper is not sent the job.
 */

export interface SpoolerJob {
  id: string;
  type: string;
  status: "queued" | "printing" | "printed" | "failed" | "uncertain" | "cancelled";
  isReprint: boolean;
  document: unknown;
  attempts: number;
  errorCode: string | null;
  error: string | null;
  claimedByDevice: string | null;
  /** The device that asked for it; null when the server queued it for a guest's order. */
  requestedByDevice?: string | null;
  createdAt?: string;
  /** The station the job is for (null for old history). Which printer prints it is this device's own setting. */
  station: { id: string; name: string; isCashier: boolean } | null;
  /** The device that prints it; null when no device held the station, so any device that holds it may. */
  targetDeviceId?: string | null;
  /** The "TANPA STATION" slip. */
  isUnassigned?: boolean;
  /** A first kitchen ticket still waiting 10 minutes after it was queued (KSR-04): the app never prints it by itself. */
  late?: boolean;
}

/**
 * The printer this device prints with (ADR-110: the device decides, not the server). Until the local
 * setup screen (KSR-03) the app uses the built-in printer of a Sunmi device.
 */
export interface LocalPrinter {
  driver: PrinterDriver;
  connection: PrinterConnection;
  address: string | null;
  paperWidthMm: 58 | 80;
  copies: number;
  /** The cash drawer hangs off this printer: it opens for a cash receipt from the Kasir station. */
  opensDrawer: boolean;
  /** Count a job whose bytes were all written as printed; plain ESC/POS printers cannot confirm. */
  acceptUnconfirmed: boolean;
}

export const DEFAULT_LOCAL_PRINTER: LocalPrinter = {
  driver: "sunmi",
  connection: "sunmi_builtin",
  address: null,
  paperWidthMm: 58,
  copies: 1,
  opensDrawer: true,
  acceptUnconfirmed: false,
};

export type ClaimResult = { claimed: true; attempt: number; job: SpoolerJob } | { claimed: false; reason: string; job: SpoolerJob };

export interface PrintReport {
  attempt: number;
  outcome: "printed" | "failed" | "uncertain";
  errorCode?: PrinterErrorCode;
  error?: string;
}

/** The Counter API calls the spooler needs. Each write takes the idempotency key it must reuse on retry. */
export interface SpoolerApi {
  listJobs(): Promise<SpoolerJob[]>;
  /** `manual` is true when a person tapped Cetak; a late kitchen ticket is claimed only then (KSR-04). */
  claim(jobId: string, idempotencyKey: string, manual: boolean): Promise<ClaimResult>;
  report(jobId: string, report: PrintReport, idempotencyKey: string): Promise<unknown>;
  resolve(
    jobId: string,
    input: { outcome: "printed" | "reprint" | "cancel" },
    idempotencyKey: string,
  ): Promise<unknown>;
}

export type JournalEntry =
  | { jobId: string; stage: "claiming"; claimKey: string; job: JournalJob }
  | { jobId: string; stage: "sending"; attempt: number; job: JournalJob }
  | { jobId: string; stage: "reporting"; attempt: number; reportKey: string; report: PrintReport; job: JournalJob };

/**
 * A job as the journal keeps it: without its document. The document carries customer names, order and
 * item notes and payment references, and the journal rests in the WebView's plain localStorage.
 * Recovery never prints from the journal: it claims again (the server answers with the document) or
 * reports what happened, and both need only the job's id, type and printer.
 */
export type JournalJob = Omit<SpoolerJob, "document"> & { document: null };

export function journalJob(job: SpoolerJob): JournalJob {
  return { ...job, document: null };
}

/** Durable storage on the device; a write must be on disk when the promise resolves. */
export interface JournalStore {
  load(): Promise<JournalEntry[]>;
  save(entry: JournalEntry): Promise<void>;
  remove(jobId: string): Promise<void>;
}

export interface SpoolerAlert {
  jobId: string;
  stationId: string | null;
  stationName: string;
  jobType: string;
  kind: "error" | "decision" | "warning";
  error: PrinterErrorInfo & { code: PrinterErrorCode };
  detail: string;
  /** When the app tries again by itself, if it will. */
  nextRetryAt: number | null;
}

export interface SpoolerOptions {
  deviceId: string;
  /** This device's printer; read for every job, so a change applies at once. */
  printer?: () => LocalPrinter;
  api: SpoolerApi;
  bridge: ServanaCounterNative | null;
  journal: JournalStore;
  timeZone: string;
  /** Payment method names that are cash, for opening the drawer. */
  cashMethodNames: readonly string[];
  newId: () => string;
  /**
   * Whether a job the server queued by itself (a guest's order) waits for the cashier instead of
   * printing at once: this device's "Cetak otomatis pesanan masuk" switch is off.
   */
  holdIncoming?: (job: SpoolerJob) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Waits between automatic retries of a job that did not print: 1 s, 3 s, 10 s, 30 s, then every 60 s.
 * The first is short so a ticket still comes out within 5 seconds after one refused connection (a LAN
 * printer takes one connection at a time, so another device printing is a common cause).
 */
export const RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000, 60_000] as const;
/** How often a printer that needs fixing (paper, cover…) is asked whether it is ready again. */
export const STATUS_POLL_MS = 5_000;

function toTarget(printer: LocalPrinter): PrinterTarget {
  return { driver: printer.driver, connection: printer.connection, address: printer.address, paperWidthMm: printer.paperWidthMm };
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One job at a time per physical printer keeps tickets in order; this device drives one for now. */
const PRINTER_KEY = "local";

export class PrintSpooler {
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly alerts = new Map<string, SpoolerAlert>();
  private readonly retries = new Map<string, { count: number; timer: unknown; pending: boolean }>();
  private readonly busyPrinters = new Set<string>();
  private readonly inFlight = new Set<string>();
  /** Jobs a person asked to print (KSR-04): their claim says `manual: true`, which a late ticket needs. */
  private readonly manual = new Set<string>();
  /** Every start() still running, so stop() can wait for them. */
  private readonly running = new Set<Promise<void>>();
  private readonly listeners = new Set<(alerts: SpoolerAlert[]) => void>();
  private recovering: Promise<void> | null = null;
  private stopped = false;
  /** A job was passed over because its printer was busy; look again when the printer is free. */
  private passedOver = false;

  constructor(private readonly opts: SpoolerOptions) {
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  subscribe(listener: (alerts: SpoolerAlert[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.currentAlerts());
    return () => this.listeners.delete(listener);
  }

  currentAlerts(): SpoolerAlert[] {
    const order = { decision: 0, error: 1, warning: 2 } as const;
    return [...this.alerts.values()].sort((a, b) => order[a.kind] - order[b.kind]);
  }

  /**
   * Starts nothing new. Resolves once the jobs already under way have finished their journal, claim,
   * print and report, and a recovery under way has finished (#237), so a caller that awaits it sees no
   * journal write afterwards (#231). The app does not need to wait; a test reading the journal does.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const retry of this.retries.values()) this.clearTimer(retry.timer);
    this.retries.clear();
    // Recovery writes the journal too (report, remove) and runs outside start() (#237).
    await this.recovering?.catch(() => undefined);
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  /** Finishes whatever the journal says was under way when the app last stopped. Run once, before sync. */
  async recover(): Promise<void> {
    for (const entry of await this.opts.journal.load()) {
      if (entry.stage === "claiming") {
        // Nothing reached the printer. If the claim went through, hand the attempt back as failed so the
        // job is claimed afresh (with a fresh lease) instead of printing on a claim of unknown age.
        let claim: ClaimResult;
        try {
          claim = await this.opts.api.claim(entry.job.id, entry.claimKey, false);
        } catch {
          continue;
        }
        if (claim.claimed) {
          await this.finish(claim.job, claim.attempt, { outcome: "failed", code: "unknown", detail: "Aplikasi tertutup sebelum mencetak." }, false);
        } else await this.opts.journal.remove(entry.jobId);
      } else if (entry.stage === "sending") {
        await this.finish(entry.job, entry.attempt, {
          outcome: "uncertain",
          code: "unknown",
          detail: "Aplikasi tertutup saat mencetak; periksa apakah kertasnya keluar.",
        });
      } else {
        await this.sendReport(entry.job, entry.reportKey, entry.report);
      }
    }
  }

  /** Fetches the device's jobs and starts the ones that can print now. Safe to call often. */
  async sync(): Promise<void> {
    // Once, even when syncs overlap; a failed recovery runs again on the next sync.
    await (this.recovering ??= this.recover().catch((error) => {
      this.recovering = null;
      throw error;
    }));
    const jobs = await this.opts.api.listJobs();
    const open = new Set(jobs.map((j) => j.id));
    // Alerts for jobs that are finished elsewhere (printed, cancelled, resolved on another device) go away.
    for (const jobId of [...this.alerts.keys()]) if (!open.has(jobId) && !this.inFlight.has(jobId)) this.clearAlert(jobId);

    for (const job of jobs) {
      if (job.targetDeviceId && job.targetDeviceId !== this.opts.deviceId) continue;
      // A retry is already scheduled; its timer starts the job.
      if (this.retries.get(job.id)?.pending && job.status !== "uncertain") continue;
      if (job.status === "uncertain") this.setAlert(job, "decision", job.errorCode ?? "unknown", job.error ?? "", null);
      else if (job.status === "printing" && job.claimedByDevice === this.opts.deviceId && !this.inFlight.has(job.id)) {
        // This device held it but has no journal entry: claiming again turns it uncertain on the server.
        void this.start(job);
      } else if (job.late && !this.manual.has(job.id)) {
        // A late ticket is printed by a person ("Cetak" or "Cetak semua yang terlambat"), never by the spooler.
        continue;
      } else if (job.status === "queued" && !job.requestedByDevice && this.opts.holdIncoming?.(job)) {
        // Held for the cashier: it stays in the queue until someone taps "Cetak".
        continue;
      } else if (job.status === "queued" || job.status === "failed") {
        const policy = job.status === "failed" ? printerError(job.errorCode ?? "unknown").retry : "auto";
        if (policy === "manual") this.setAlert(job, "error", job.errorCode ?? "unknown", job.error ?? "", null);
        else void this.start(job);
      }
    }
  }

  /** The cashier taps "Coba lagi" on a job that did not print. */
  retryNow(job: SpoolerJob): Promise<void> {
    this.cancelRetry(job.id);
    this.manual.add(job.id);
    return this.start(job);
  }

  /** The printer's state for the device heartbeat (KSR-04); null without the Android shell. */
  async printerStatus(): Promise<NativePrinterStatus | null> {
    const bridge = this.opts.bridge;
    if (!bridge) return null;
    try {
      return await bridge.status(toTarget(this.printer()));
    } catch (error) {
      return { ready: false, problems: ["unknown"], detail: errorMessage(error) };
    }
  }

  /** The cashier decides on an uncertain or stuck job. */
  async resolve(job: SpoolerJob, outcome: "printed" | "reprint" | "cancel"): Promise<void> {
    this.cancelRetry(job.id);
    await this.opts.api.resolve(job.id, { outcome }, this.opts.newId());
    this.clearAlert(job.id);
    await this.sync();
  }

  private start(job: SpoolerJob): Promise<void> {
    const run = this.run(job);
    this.running.add(run);
    // Settles for the bookkeeping only; the caller still gets run's own rejection.
    void run.catch(() => undefined).finally(() => this.running.delete(run));
    return run;
  }

  private async run(job: SpoolerJob): Promise<void> {
    if (this.stopped || this.inFlight.has(job.id)) return;
    if (this.busyPrinters.has(PRINTER_KEY)) {
      this.passedOver = true;
      return;
    }
    this.inFlight.add(job.id);
    // One job at a time per printer keeps tickets in order.
    this.busyPrinters.add(PRINTER_KEY);
    try {
      if (job.status !== "printing") {
        const blocked = await this.checkPrinter(job);
        if (blocked) return;
      }
      await this.claimAndPrint(job, this.opts.newId());
    } finally {
      this.inFlight.delete(job.id);
      this.busyPrinters.delete(PRINTER_KEY);
      // The next ticket for this printer starts now, not at the next event or poll.
      if (this.passedOver && !this.stopped) {
        this.passedOver = false;
        void this.sync().catch(() => undefined);
      }
    }
  }

  /** Asks the printer for its state first, so a job is not sent to a printer that cannot print it. */
  private printer(): LocalPrinter {
    return this.opts.printer?.() ?? DEFAULT_LOCAL_PRINTER;
  }

  private async checkPrinter(job: SpoolerJob): Promise<boolean> {
    const bridge = this.opts.bridge;
    if (!bridge) {
      this.setAlert(job, "error", "unsupported", "Tidak berjalan di aplikasi Servana Counter.", null);
      return true;
    }
    let status: NativePrinterStatus;
    try {
      status = await bridge.status(toTarget(this.printer()));
    } catch (error) {
      status = { ready: false, problems: ["unknown"], detail: errorMessage(error) };
    }
    if (status.ready) {
      const warning = status.problems.find((p) => p === "paper_near_end");
      if (warning) this.setAlert(job, "warning", warning, "", null);
      return false;
    }
    // Older shells send no detail; a newer one says why (e.g. the bad address and an example).
    const detail = typeof status.detail === "string" ? status.detail.slice(0, 300) : "";
    this.scheduleRetry(job, status.problems[0] ?? "unknown", detail);
    return true;
  }

  private async claimAndPrint(job: SpoolerJob, claimKey: string): Promise<void> {
    await this.opts.journal.save({ jobId: job.id, stage: "claiming", claimKey, job: journalJob(job) });
    let claim: ClaimResult;
    try {
      claim = await this.opts.api.claim(job.id, claimKey, this.manual.has(job.id));
    } catch {
      // No answer: keep the journal entry and try the same claim key on the next sync or restart.
      return;
    }
    this.manual.delete(job.id);
    if (!claim.claimed) {
      await this.opts.journal.remove(job.id);
      if (claim.reason === "uncertain") this.setAlert(claim.job, "decision", claim.job.errorCode ?? "unknown", claim.job.error ?? "", null);
      else this.clearAlert(job.id);
      return;
    }

    const current = claim.job;
    if (!isPrintDocument(current.document)) {
      await this.finish(current, claim.attempt, { outcome: "failed", code: "invalid_job", detail: "Isi cetakan tidak dikenali." });
      return;
    }
    const printer = this.printer();
    const request = buildPrintRequest(current.document, toTarget(printer), {
      copies: printer.copies,
      timeZone: this.opts.timeZone,
      openDrawer: printer.opensDrawer && Boolean(current.station?.isCashier) && opensDrawer(current.document, this.opts.cashMethodNames),
      acceptUnconfirmed: printer.acceptUnconfirmed,
    });
    await this.opts.journal.save({ jobId: job.id, stage: "sending", attempt: claim.attempt, job: journalJob(current) });
    const outcome = await printThroughShell(this.opts.bridge, request);
    await this.finish(current, claim.attempt, outcome);
  }

  private async finish(job: SpoolerJob, attempt: number, outcome: NativePrintOutcome, retry = true): Promise<void> {
    const report: PrintReport =
      outcome.outcome === "printed"
        ? { attempt, outcome: "printed" }
        : { attempt, outcome: outcome.outcome, errorCode: outcome.code, error: outcome.detail.slice(0, 300) || undefined };
    const reportKey = this.opts.newId();
    await this.opts.journal.save({ jobId: job.id, stage: "reporting", attempt, reportKey, report, job: journalJob(job) });

    if (outcome.outcome === "printed") {
      this.clearAlert(job.id);
      this.cancelRetry(job.id);
      const warning = outcome.warnings.find((w) => w === "paper_near_end");
      if (warning) this.setAlert(job, "warning", warning, "", null);
    } else if (outcome.outcome === "uncertain") {
      this.cancelRetry(job.id);
      this.setAlert(job, "decision", outcome.code, outcome.detail, null);
    } else if (retry) {
      this.scheduleRetry(job, outcome.code, outcome.detail);
    }
    await this.sendReport(job, reportKey, report);
  }

  private async sendReport(job: SpoolerJob, reportKey: string, report: PrintReport): Promise<void> {
    try {
      await this.opts.api.report(job.id, report, reportKey);
      await this.opts.journal.remove(job.id);
    } catch {
      // Kept in the journal and sent again with the same key on the next sync.
      this.setTimer(() => void this.retryReport(job.id), RETRY_DELAYS_MS[1]);
    }
  }

  private async retryReport(jobId: string) {
    if (this.stopped) return;
    const entry = (await this.opts.journal.load()).find((e) => e.jobId === jobId);
    if (entry?.stage === "reporting") await this.sendReport(entry.job, entry.reportKey, entry.report);
  }

  private scheduleRetry(job: SpoolerJob, code: PrinterErrorCode, detail: string) {
    const info = printerError(code);
    this.cancelRetry(job.id, false);
    if (info.retry === "manual" || this.stopped) {
      this.setAlert(job, "error", code, detail, null);
      return;
    }
    const count = (this.retries.get(job.id)?.count ?? 0) + 1;
    const delay =
      info.retry === "after_fix" ? STATUS_POLL_MS : RETRY_DELAYS_MS[Math.min(count - 1, RETRY_DELAYS_MS.length - 1)];
    const retryJob: SpoolerJob = { ...job, status: "failed" };
    const timer = this.setTimer(() => {
      const retry = this.retries.get(job.id);
      if (retry) retry.pending = false;
      void this.start(retryJob);
    }, delay);
    this.retries.set(job.id, { count, timer, pending: true });
    this.setAlert(job, "error", code, detail, this.now() + delay);
  }

  private cancelRetry(jobId: string, forget = true) {
    const retry = this.retries.get(jobId);
    if (retry) {
      this.clearTimer(retry.timer);
      retry.pending = false;
    }
    if (forget) this.retries.delete(jobId);
  }

  private setAlert(job: SpoolerJob, kind: SpoolerAlert["kind"], code: string, detail: string, nextRetryAt: number | null) {
    this.alerts.set(job.id, {
      jobId: job.id,
      stationId: job.station?.id ?? null,
      stationName: job.station?.name ?? "",
      jobType: job.type,
      kind,
      error: printerError(code),
      detail,
      nextRetryAt,
    });
    this.emit();
  }

  private clearAlert(jobId: string) {
    if (this.alerts.delete(jobId)) this.emit();
  }

  private emit() {
    const alerts = this.currentAlerts();
    for (const listener of this.listeners) listener(alerts);
  }
}
