import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { NativePrintOutcome, NativePrintRequest, NativePrinterStatus, ServanaCounterNative } from "@/lib/printing/bridge";
import type { KitchenTicketDocument } from "@/lib/printing/documents";
import { printerError } from "@/lib/printing/errors";
import { builtinPrinter, type LocalPrinterConfig } from "@/lib/printing/local-setup";
import {
  PrintSpooler,
  journalJob,
  RETRY_DELAYS_MS,
  STATUS_POLL_MS,
  type ClaimResult,
  type JournalEntry,
  type JournalStore,
  type PrintReport,
  type SpoolerApi,
  type SpoolerJob,
} from "@/lib/printing/spooler";

/*
 * The spooler against an in-memory server that follows the same rules as src/server/counter/printing.ts
 * (claim with a lease, one current attempt, idempotency keys, cashier decisions). The printers are fakes
 * that print, fail or go silent on cue. The counter API suite checks the real server side.
 */

const LEASE_MS = 120_000;

type FakeJob = SpoolerJob & { leaseUntil: number | null; resolved: boolean };

class FakeServer implements SpoolerApi {
  jobs = new Map<string, FakeJob>();
  private results = new Map<string, unknown>();
  failNext: { claim?: number; report?: number } = {};
  /** Every claim the server received, with the `manual` flag it carried (KSR-04). */
  claims: { jobId: string; manual: boolean }[] = [];
  now = 0;

  add(job: Partial<SpoolerJob> & { document: unknown }) {
    const id = randomUUID();
    this.jobs.set(id, {
      id,
      type: "kitchen_ticket",
      status: "queued",
      isReprint: false,
      attempts: 0,
      errorCode: null,
      error: null,
      claimedByDevice: null,
      leaseUntil: null,
      resolved: false,
      station: { id: "station-bar", name: "Bar", isCashier: false },
      targetDeviceId: null,
      ...job,
    });
    return id;
  }

  view(id: string): SpoolerJob {
    const job: Partial<FakeJob> = structuredClone(this.jobs.get(id)!);
    delete job.leaseUntil;
    delete job.resolved;
    return job as SpoolerJob;
  }

  private once<T>(key: string, run: () => T): T {
    if (!this.results.has(key)) this.results.set(key, run());
    return structuredClone(this.results.get(key)) as T;
  }

  private expire() {
    for (const job of this.jobs.values()) {
      if (job.status === "printing" && job.leaseUntil !== null && job.leaseUntil < this.now) {
        Object.assign(job, { status: "uncertain", errorCode: "timeout" });
      }
    }
  }

  deviceFor(key: string) {
    return key.split("|")[0];
  }

  async listJobs() {
    this.expire();
    return [...this.jobs.values()].filter((j) => ["queued", "failed", "printing", "uncertain"].includes(j.status)).map((j) => this.view(j.id));
  }

  async claim(jobId: string, key: string, manual: boolean): Promise<ClaimResult> {
    this.claims.push({ jobId, manual });
    // A late kitchen ticket is claimed only on a person's word (the server's rule, KSR-04).
    if (!manual && (this.jobs.get(jobId) as SpoolerJob | undefined)?.late) return { claimed: false, reason: "late", job: this.view(jobId) };
    if (this.failNext.claim) {
      this.failNext.claim--;
      // The claim went through but the answer was lost on the way back.
      this.once(key, () => this.doClaim(jobId, this.deviceFor(key)));
      throw new Error("network");
    }
    return this.once(key, () => this.doClaim(jobId, this.deviceFor(key)));
  }

  private doClaim(jobId: string, device: string): ClaimResult {
    const job = this.jobs.get(jobId)!;
    if (job.status === "printing") {
      if (job.claimedByDevice !== device && (job.leaseUntil ?? 0) >= this.now) return { claimed: false, reason: "claimed_elsewhere", job: this.view(jobId) };
      Object.assign(job, { status: "uncertain", errorCode: "unknown" });
      return { claimed: false, reason: "uncertain", job: this.view(jobId) };
    }
    if (job.status !== "queued" && job.status !== "failed") return { claimed: false, reason: job.status, job: this.view(jobId) };
    Object.assign(job, { status: "printing", attempts: job.attempts + 1, claimedByDevice: device, leaseUntil: this.now + LEASE_MS });
    return { claimed: true, attempt: job.attempts, job: this.view(jobId) };
  }

  async report(jobId: string, report: PrintReport, key: string) {
    if (this.failNext.report) {
      this.failNext.report--;
      this.once(key, () => this.doReport(jobId, report, this.deviceFor(key)));
      throw new Error("network");
    }
    return this.once(key, () => this.doReport(jobId, report, this.deviceFor(key)));
  }

  private doReport(jobId: string, report: PrintReport, device: string) {
    const job = this.jobs.get(jobId)!;
    const current = job.claimedByDevice === device && job.attempts === report.attempt;
    const open = job.status === "printing" || (job.status === "uncertain" && !job.resolved);
    if (!current || !open) return { applied: false };
    Object.assign(job, { status: report.outcome, errorCode: report.errorCode ?? null, error: report.error ?? null, leaseUntil: null });
    return { applied: true };
  }

  async resolve(jobId: string, input: { outcome: "printed" | "reprint" | "cancel" }, key: string) {
    return this.once(key, () => {
      const job = this.jobs.get(jobId)!;
      if (input.outcome === "printed") Object.assign(job, { status: "printed", resolved: true });
      else if (input.outcome === "cancel") Object.assign(job, { status: "cancelled", resolved: true });
      else {
        Object.assign(job, { status: "queued", claimedByDevice: null, leaseUntil: null, errorCode: null, error: null });
        if (input.outcome === "reprint") {
          Object.assign(job, { isReprint: true, resolved: true, document: { ...(job.document as object), reprint: true } });
        }
      }
      return { ok: true };
    });
  }
}

class FakePrinter implements Pick<ServanaCounterNative, "print" | "status"> {
  printed: NativePrintRequest[] = [];
  outcomes: (NativePrintOutcome | "throw")[] = [];
  statuses: NativePrinterStatus[] = [];
  /** Paper reaching the printer, whatever the outcome says. */
  paper: string[] = [];

  async status(): Promise<NativePrinterStatus> {
    return this.statuses.shift() ?? { ready: true, problems: [] };
  }

  async print(request: NativePrintRequest): Promise<NativePrintOutcome> {
    const next = this.outcomes.shift() ?? { outcome: "printed", warnings: [] };
    const reachedPaper = next === "throw" || next.outcome !== "failed";
    if (reachedPaper) {
      this.printed.push(request);
      const title = request.blocks.find((b) => b.type === "text");
      this.paper.push(title && title.type === "text" ? title.text : "?");
    }
    if (next === "throw") throw new Error("bridge lost");
    return next;
  }
}

class MemoryJournal implements JournalStore {
  entries = new Map<string, JournalEntry>();
  async load() {
    return [...this.entries.values()].map((e) => structuredClone(e));
  }
  async save(entry: JournalEntry) {
    this.entries.set(entry.jobId, structuredClone(entry));
  }
  async remove(jobId: string) {
    this.entries.delete(jobId);
  }
}

class Clock {
  now = 0;
  timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  set = (fn: () => void, ms: number) => {
    const id = this.next++;
    this.timers.push({ at: this.now + ms, fn, id });
    return id;
  };
  clear = (id: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== id);
  };
  /** Moves time forward, firing due timers in order, and lets their async work settle. */
  async advance(ms: number, server?: FakeServer) {
    const until = this.now + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const due = this.timers[0];
      if (!due || due.at > until) break;
      this.timers.shift();
      this.now = due.at;
      if (server) server.now = this.now;
      due.fn();
      await settle();
    }
    this.now = until;
    if (server) server.now = until;
  }
}

const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

const ticket = (orderNo: string): KitchenTicketDocument => ({
  kind: "kitchen_ticket",
  station: "Bar",
  reprint: false,
  orderNo,
  queueNumber: null,
  channel: "takeaway",
  tableCode: null,
  customerName: null,
  placedAt: "2026-09-26T06:00:00.000Z",
  orderNote: null,
  items: [{ qty: 1, name: "Kopi Susu Nostro", note: null, options: [] }],
});

let server: FakeServer;
let clock: Clock;

function device(name: string, printer: FakePrinter | null, journal = new MemoryJournal(), holdIncoming?: (job: SpoolerJob) => boolean, printerFor?: (job: SpoolerJob) => LocalPrinterConfig | null) {
  // The fake server reads the device from the idempotency key, as the real one reads it from the token.
  let n = 0;
  const spooler = new PrintSpooler({
    deviceId: name,
    api: server,
    bridge: printer ? ({ ...printer, print: printer.print.bind(printer), status: printer.status.bind(printer) } as unknown as ServanaCounterNative) : null,
    journal,
    timeZone: "Asia/Jakarta",
    cashMethodNames: ["Tunai"],
    newId: () => `${name}|${++n}|${randomUUID()}`,
    holdIncoming,
    printerFor,
    now: () => clock.now,
    setTimer: clock.set,
    clearTimer: clock.clear,
  });
  return { spooler, journal };
}

beforeEach(() => {
  server = new FakeServer();
  clock = new Clock();
});

describe("print spooler", () => {
  it("never prints a late ticket by itself, and prints it, flagged manual, when a person taps (KSR-04)", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001"), late: true });
    const fresh = server.add({ document: ticket("A002") });
    await spooler.sync();
    await settle();
    // The ordinary ticket printed with `manual: false`; the late one was not even claimed.
    expect(printer.paper).toEqual(["BAR"]);
    expect(server.jobs.get(fresh)).toMatchObject({ status: "printed" });
    expect(server.jobs.get(id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(server.claims).toEqual([{ jobId: fresh, manual: false }]);
    // Polling again does not try it either.
    await spooler.sync();
    await settle();
    expect(server.claims).toHaveLength(1);
    // "Cetak" on the row: the claim says manual and the ticket comes out once.
    await spooler.retryNow(server.view(id));
    await settle();
    expect(server.claims.at(-1)).toEqual({ jobId: id, manual: true });
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", attempts: 1 });
    expect(printer.paper).toEqual(["BAR", "BAR"]);
  });

  it("prints a late ticket that waited behind another one when a person asked for both (Cetak semua yang terlambat)", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    const first = server.add({ document: ticket("A001"), late: true });
    const second = server.add({ document: ticket("A002"), late: true });
    // The second tap lands while the printer is busy with the first; the next sync picks it up, still as a person's request.
    await Promise.all([spooler.retryNow(server.view(first)), spooler.retryNow(server.view(second))]);
    await spooler.sync();
    await settle();
    expect(server.jobs.get(first)).toMatchObject({ status: "printed" });
    expect(server.jobs.get(second)).toMatchObject({ status: "printed" });
    expect(server.claims.every((c) => c.manual)).toBe(true);
    expect(printer.paper).toHaveLength(2);
  });

  it("reports the printer's state for the heartbeat, or nothing without the shell", async () => {
    const printer = new FakePrinter();
    printer.statuses = [{ ready: false, problems: ["paper_out"] }];
    expect(await device("POS-01", printer).spooler.printerStatus(builtinPrinter())).toEqual({ ready: false, problems: ["paper_out"] });
    expect(await device("POS-02", null).spooler.printerStatus(builtinPrinter())).toBeNull();
  });

  it("claims, prints once and reports", async () => {
    const printer = new FakePrinter();
    const { spooler, journal } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual(["BAR"]);
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", attempts: 1, claimedByDevice: "POS-01" });
    expect(journal.entries.size).toBe(0);
    expect(spooler.currentAlerts()).toEqual([]);

    await spooler.sync();
    await settle();
    expect(printer.paper).toHaveLength(1);
  });

  it("lets a job that is under way finish before stop() resolves, and writes nothing to the journal after it (#231)", async () => {
    const printer = new FakePrinter();
    // The printer's status answer is held, so the job sync started is mid-flight when stop() is called.
    let answer!: () => void;
    printer.status = () => new Promise<NativePrinterStatus>((resolve) => (answer = () => resolve({ ready: true, problems: [] })));
    const journal = new MemoryJournal();
    const writes: string[] = [];
    const save = journal.save.bind(journal);
    const remove = journal.remove.bind(journal);
    journal.save = async (entry) => (writes.push(entry.stage), save(entry));
    journal.remove = async (jobId) => (writes.push("remove"), remove(jobId));
    const { spooler } = device("POS-01", printer, journal);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(writes).toEqual([]);

    const stopping = spooler.stop();
    answer();
    await stopping;
    const atStop = [...writes];
    await settle();
    // Before the fix stop() returned at once and the claim, print and report were written after it.
    expect(writes).toEqual(atStop);
    expect(atStop).toEqual(["claiming", "sending", "reporting", "remove"]);
    expect(journal.entries.size).toBe(0);
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", attempts: 1 });

    // Stopped means stopped: a later sync starts nothing.
    server.add({ document: ticket("A002") });
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual(["BAR"]);
  });

  it("prints once when a live event, a poll and a pull to refresh all sync at the same moment", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    server.add({ document: ticket("A001") });
    await Promise.all([spooler.sync(), spooler.sync(), spooler.sync()]);
    await settle();
    await Promise.all([spooler.sync(), spooler.sync()]);
    await settle();
    expect(printer.paper).toEqual(["BAR"]);
  });

  it("holds a guest's ticket while auto print is off, prints the till's own, and prints the held one once on Cetak", async () => {
    const printer = new FakePrinter();
    let hold = true;
    const { spooler } = device("POS-01", printer, new MemoryJournal(), () => hold);
    const guest = server.add({ document: ticket("A001"), requestedByDevice: null });
    server.add({ document: ticket("A002"), requestedByDevice: "POS-01" });
    await spooler.sync();
    await settle();
    expect(printer.paper).toHaveLength(1);
    expect(server.jobs.get(guest)).toMatchObject({ status: "queued" });

    await Promise.all([spooler.retryNow(server.view(guest)), spooler.retryNow(server.view(guest))]);
    await settle();
    expect(printer.paper).toHaveLength(2);
    expect(server.jobs.get(guest)).toMatchObject({ status: "printed", attempts: 1 });
    hold = false;
    await spooler.sync();
    await settle();
    expect(printer.paper).toHaveLength(2);
  });

  it("waits for paper before sending, then prints once", async () => {
    const printer = new FakePrinter();
    printer.statuses = [{ ready: false, problems: ["paper_out"] }, { ready: false, problems: ["paper_out", "cover_open"] }];
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual([]);
    // Nothing was claimed: the job never left the queue.
    expect(server.jobs.get(id)).toMatchObject({ status: "queued", attempts: 0 });
    const [alert] = spooler.currentAlerts();
    expect(alert).toMatchObject({ kind: "error", stationName: "Bar", error: { code: "paper_out", title: "Kertas habis", retry: "after_fix" } });
    expect(alert.nextRetryAt).toBe(STATUS_POLL_MS);

    // A sync while the retry waits does not start the job a second time.
    await spooler.sync();
    await settle();
    await clock.advance(STATUS_POLL_MS, server);
    expect(spooler.currentAlerts()[0].error.code).toBe("paper_out");
    await clock.advance(STATUS_POLL_MS, server);
    expect(printer.paper).toEqual(["BAR"]);
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", attempts: 1 });
    expect(spooler.currentAlerts()).toEqual([]);
  });

  it("retries a job that did not print with a growing wait", async () => {
    const printer = new FakePrinter();
    printer.outcomes = [
      { outcome: "failed", code: "printer_offline", detail: "ERR_CONNECT" },
      { outcome: "failed", code: "timeout", detail: "connect timeout" },
    ];
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(server.jobs.get(id)).toMatchObject({ status: "failed", errorCode: "printer_offline", error: "ERR_CONNECT" });
    expect(spooler.currentAlerts()[0]).toMatchObject({ kind: "error", error: { title: "Printer tidak tersambung" }, nextRetryAt: RETRY_DELAYS_MS[0] });

    await clock.advance(RETRY_DELAYS_MS[0], server);
    expect(server.jobs.get(id)).toMatchObject({ status: "failed", attempts: 2, errorCode: "timeout" });
    expect(spooler.currentAlerts()[0].nextRetryAt).toBe(RETRY_DELAYS_MS[0] + RETRY_DELAYS_MS[1]);
    await clock.advance(RETRY_DELAYS_MS[1] - 1, server);
    expect(server.jobs.get(id)!.attempts).toBe(2);
    await clock.advance(1, server);
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", attempts: 3 });
    expect(printer.paper).toEqual(["BAR"]);
    expect(spooler.currentAlerts()).toEqual([]);
  });

  it("never retries an uncertain print by itself; the cashier's reprint says CETAK ULANG", async () => {
    const printer = new FakePrinter();
    printer.outcomes = ["throw"];
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(server.jobs.get(id)).toMatchObject({ status: "uncertain", errorCode: "unknown", error: "bridge lost" });
    expect(spooler.currentAlerts()[0]).toMatchObject({ kind: "decision", nextRetryAt: null });

    await clock.advance(10 * 60_000, server);
    await spooler.sync();
    await settle();
    expect(printer.paper).toHaveLength(1);

    await spooler.resolve(server.view(id), "reprint");
    await settle();
    expect(printer.paper).toHaveLength(2);
    expect(printer.printed[1].blocks).toContainEqual(expect.objectContaining({ text: "*** CETAK ULANG ***" }));
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", isReprint: true, attempts: 2 });
    expect(spooler.currentAlerts()).toEqual([]);
  });

  it("takes the cashier's word that an uncertain ticket came out", async () => {
    const printer = new FakePrinter();
    printer.outcomes = [{ outcome: "uncertain", code: "disconnected", detail: "socket closed after 812 bytes" }];
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(spooler.currentAlerts()[0]).toMatchObject({ kind: "decision", error: { code: "disconnected" }, detail: "socket closed after 812 bytes" });
    await spooler.resolve(server.view(id), "printed");
    await settle();
    expect(server.jobs.get(id)!.status).toBe("printed");
    expect(printer.paper).toHaveLength(1);
  });

  it("after a crash mid-print, asks instead of printing again", async () => {
    const printer = new FakePrinter();
    const journal = new MemoryJournal();
    const id = server.add({ document: ticket("A001") });
    // The first app claimed the job and handed it to the printer, then died before the answer.
    const claim = (await server.claim(id, `POS-01|x|${randomUUID()}`, false)) as Extract<ClaimResult, { claimed: true }>;
    await journal.save({ jobId: id, stage: "sending", attempt: claim.attempt, job: journalJob(claim.job) });

    const { spooler } = device("POS-01", printer, journal);
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual([]);
    expect(server.jobs.get(id)).toMatchObject({ status: "uncertain", errorCode: "unknown" });
    expect(spooler.currentAlerts()[0].kind).toBe("decision");
    expect(journal.entries.size).toBe(0);
  });

  it("lets a recovery that is under way finish before stop() resolves (#237)", async () => {
    const printer = new FakePrinter();
    const journal = new MemoryJournal();
    const id = server.add({ document: ticket("A001") });
    const claim = (await server.claim(id, `POS-01|x|${randomUUID()}`, false)) as Extract<ClaimResult, { claimed: true }>;
    await journal.save({ jobId: id, stage: "sending", attempt: claim.attempt, job: journalJob(claim.job) });
    // The journal's answer is held, so recovery is mid-way when stop() is called.
    let answer!: () => void;
    const load = journal.load.bind(journal);
    journal.load = () => new Promise<JournalEntry[]>((resolve) => (answer = () => void load().then(resolve)));
    const writes: string[] = [];
    const save = journal.save.bind(journal);
    const remove = journal.remove.bind(journal);
    journal.save = async (entry) => (writes.push(entry.stage), save(entry));
    journal.remove = async (jobId) => (writes.push("remove"), remove(jobId));

    const { spooler } = device("POS-01", printer, journal);
    const syncing = spooler.sync();
    await settle();
    const stopping = spooler.stop();
    answer();
    await stopping;
    const atStop = [...writes];
    await syncing;
    await settle();
    // Before the fix stop() resolved at once and recovery's report and remove landed after it.
    expect(writes).toEqual(atStop);
    expect(atStop).toEqual(["reporting", "remove"]);
    expect(journal.entries.size).toBe(0);
    expect(server.jobs.get(id)).toMatchObject({ status: "uncertain" });
    expect(printer.paper).toEqual([]);
  });

  it("after a crash between claim and print, hands the attempt back and prints once", async () => {
    const printer = new FakePrinter();
    const journal = new MemoryJournal();
    const id = server.add({ document: ticket("A001") });
    const claimKey = `POS-01|x|${randomUUID()}`;
    await server.claim(id, claimKey, false);
    await journal.save({ jobId: id, stage: "claiming", claimKey, job: journalJob(server.view(id)) });

    const { spooler } = device("POS-01", printer, journal);
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual(["BAR"]);
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", attempts: 2 });
  });

  it("does not print a claim whose answer was lost until the claim is known", async () => {
    const printer = new FakePrinter();
    const { spooler, journal } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    server.failNext.claim = 1;
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual([]);
    expect(journal.entries.get(id)?.stage).toBe("claiming");
    expect(server.jobs.get(id)!.status).toBe("printing");

    // The restarted app replays the same claim key, gets the first answer, and prints once.
    const restarted = device("POS-01", printer, journal).spooler;
    await restarted.sync();
    await settle();
    expect(printer.paper).toEqual(["BAR"]);
    expect(server.jobs.get(id)).toMatchObject({ status: "printed", attempts: 2 });
  });

  it("keeps sending a lost report with the same key until it lands", async () => {
    const printer = new FakePrinter();
    const { spooler, journal } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    server.failNext.report = 1;
    await spooler.sync();
    await settle();
    expect(journal.entries.get(id)?.stage).toBe("reporting");
    await clock.advance(RETRY_DELAYS_MS[1], server);
    expect(journal.entries.size).toBe(0);
    expect(server.jobs.get(id)!.status).toBe("printed");
    expect(printer.paper).toHaveLength(1);
  });

  it("never writes a ticket's customer data to the journal, and still recovers without printing twice", async () => {
    const saved: string[] = [];
    class RecordingJournal extends MemoryJournal {
      override async save(entry: JournalEntry) {
        saved.push(JSON.stringify(entry));
        await super.save(entry);
      }
    }
    const customer: KitchenTicketDocument = {
      ...ticket("A001"),
      customerName: "Rina Wulandari",
      orderNote: "Telepon 0812-5555-0101 kalau sudah siap",
      items: [{ qty: 1, name: "Kopi Susu Nostro", note: "Tanpa gula untuk Rina", options: [] }],
    };
    const printer = new FakePrinter();
    const journal = new RecordingJournal();
    const first = server.add({ document: customer });
    const second = server.add({ document: { ...customer, orderNo: "A002" } });
    // The first claim's answer is lost; the second job's print comes back uncertain and its report is lost.
    server.failNext.claim = 1;
    printer.outcomes.push({ outcome: "uncertain", code: "timeout", detail: "" });
    server.failNext.report = 1;
    await device("POS-01", printer, journal).spooler.sync();
    await settle();
    await settle();
    expect(journal.entries.size).toBeGreaterThan(0);

    // A restarted app finishes both from the journal alone.
    const restarted = device("POS-01", printer, journal).spooler;
    await restarted.sync();
    await settle();
    expect(server.jobs.get(first)!.status).not.toBe("queued");
    expect(server.jobs.get(second)!.status).toBe("uncertain");
    // Nothing printed twice, however the lost answers were recovered.
    expect(printer.paper.length).toBeLessThanOrEqual(2);
    expect(journal.entries.size).toBe(0);

    expect(saved.length).toBeGreaterThanOrEqual(4);
    for (const json of saved) {
      // Random ids are left out: a UUID can hold "0812" by chance (CI flake on #680).
      expect(json.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g, "")).not.toMatch(/Rina|0812|Telepon|Tanpa gula|Kopi Susu/);
      expect(JSON.parse(json).job.document).toBeNull();
    }
  });

  it("lets only one of two devices take a job that no device was holding", async () => {
    const printer = new FakePrinter();
    const a = device("POS-01", printer).spooler;
    const b = device("POS-02", printer).spooler;
    const id = server.add({ document: ticket("A001") });
    await Promise.all([a.sync(), b.sync()]);
    await settle();
    expect(printer.paper).toEqual(["BAR"]);
    expect(server.jobs.get(id)!.status).toBe("printed");
    await Promise.all([a.sync(), b.sync()]);
    await settle();
    expect(printer.paper).toHaveLength(1);
  });

  it("leaves jobs for another device alone", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    server.add({ document: ticket("A001"), targetDeviceId: "POS-02" });
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual([]);
  });

  it("stops and asks the cashier for a job the printer cannot print", async () => {
    const printer = new FakePrinter();
    printer.outcomes = [{ outcome: "failed", code: "unsupported", detail: "StarXpand: unsupported model" }];
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    await clock.advance(10 * 60_000, server);
    await spooler.sync();
    await settle();
    expect(server.jobs.get(id)).toMatchObject({ status: "failed", attempts: 1 });
    expect(spooler.currentAlerts()[0]).toMatchObject({ kind: "error", error: { code: "unsupported", retry: "manual" }, nextRetryAt: null });

    await spooler.resolve(server.view(id), "cancel");
    await settle();
    expect(printer.paper).toEqual([]);
    expect(server.jobs.get(id)!.status).toBe("cancelled");
  });

  it("shows a mistyped printer address as one to fix on the device, with the shell's detail, and does not retry", async () => {
    const printer = new FakePrinter();
    const detail = 'Alamat printer LAN "192.168.1.300" tidak valid. Contoh: 192.168.1.50 atau 192.168.1.50:9100.';
    printer.statuses = [{ ready: false, problems: ["invalid_address"], detail }];
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    await clock.advance(10 * 60_000, server);
    expect(printer.paper).toEqual([]);
    expect(server.jobs.get(id)).toMatchObject({ status: "queued", attempts: 0 });
    const [alert] = spooler.currentAlerts();
    expect(alert).toMatchObject({ kind: "error", detail, nextRetryAt: null, error: { code: "invalid_address", retry: "manual" } });
    expect(alert.error.title).toBe("Alamat printer salah");
    expect(alert.error.action).toMatch(/Printer di perangkat ini/);
    expect(alert.error.action).not.toMatch(/tim Servana/);
  });

  it("reads a status without detail from an older shell, and an unknown code as unknown", async () => {
    const printer = new FakePrinter();
    printer.statuses = [{ ready: false, problems: ["cover_open"] }];
    const { spooler } = device("POS-01", printer);
    server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(spooler.currentAlerts()[0]).toMatchObject({ detail: "", error: { code: "cover_open" } });
    // What a web app without a code does with it: a generic "check the printer" alert, retried once ready.
    expect(printerError("a_code_from_a_newer_shell")).toMatchObject({ code: "unknown", retry: "after_fix" });
  });

  it("prints one job at a time per printer, in order", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    server.add({ document: ticket("A001") });
    server.add({ document: ticket("A002") });
    await spooler.sync();
    await settle();
    await spooler.sync();
    await settle();
    expect(printer.printed.map((r) => r.blocks.find((b) => b.type === "text" && b.size === "large"))).toEqual([
      expect.objectContaining({ text: "A001" }),
      expect.objectContaining({ text: "A002" }),
    ]);
  });

  it("starts the next ticket for a printer as soon as the one before it is done, without waiting for a sync", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    server.add({ document: ticket("A001") });
    server.add({ document: ticket("A002") });
    server.add({ document: ticket("A003") });
    await spooler.sync();
    await settle();
    await settle();
    expect(printer.printed.map((r) => r.blocks.find((b) => b.type === "text" && b.size === "large"))).toEqual([
      expect.objectContaining({ text: "A001" }),
      expect.objectContaining({ text: "A002" }),
      expect.objectContaining({ text: "A003" }),
    ]);
    expect([...server.jobs.values()].every((j) => j.status === "printed")).toBe(true);
  });

  it("tells the shell the device's own setting for whether written bytes count as printed", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(printer.printed.map((r) => r.acceptUnconfirmed)).toEqual([false]);
  });

  it("shows a warning when paper is running low but still prints", async () => {
    const printer = new FakePrinter();
    printer.outcomes = [{ outcome: "printed", warnings: ["paper_near_end"] }];
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(server.jobs.get(id)!.status).toBe("printed");
    expect(spooler.currentAlerts()).toEqual([expect.objectContaining({ kind: "warning", error: expect.objectContaining({ title: "Kertas hampir habis" }) })]);
  });

  it("says so when it is not running inside the Counter app", async () => {
    const { spooler } = device("POS-01", null);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(server.jobs.get(id)!.status).toBe("queued");
    expect(spooler.currentAlerts()[0]).toMatchObject({ kind: "error", error: { code: "unsupported" } });
  });

  it("marks an unreadable document failed without sending it", async () => {
    const printer = new FakePrinter();
    const { spooler } = device("POS-01", printer);
    const id = server.add({ document: { kind: "label" } });
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual([]);
    expect(server.jobs.get(id)).toMatchObject({ status: "failed", errorCode: "invalid_job" });
    expect(spooler.currentAlerts()[0].error.retry).toBe("manual");
  });
});

describe("print spooler with several printers", () => {
  const kitchen: LocalPrinterConfig = { ...builtinPrinter(), id: "dapur", name: "Dapur", driver: "escpos", connection: "lan", address: "192.168.1.50:9100", stationIds: ["station-kitchen"], kinds: ["kitchen"] };
  const bar: LocalPrinterConfig = { ...builtinPrinter(), id: "bar", name: "Bar", driver: "escpos", connection: "lan", address: "192.168.1.51:9100", stationIds: ["station-bar"], kinds: ["kitchen"] };
  const kitchenStation = { id: "station-kitchen", name: "Dapur", isCashier: false };

  it("prints each job on the printer that serves its station", async () => {
    const printer = new FakePrinter();
    let setup = [kitchen, bar];
    const { spooler } = device("POS-01", printer, new MemoryJournal(), undefined, (job) => setup.find((p) => p.stationIds?.includes(job.station?.id ?? "")) ?? null);
    server.add({ document: ticket("A001") });
    server.add({ document: ticket("A002"), station: kitchenStation });
    await spooler.sync();
    await settle();
    await spooler.sync();
    await settle();
    expect(printer.printed.map((r) => r.address).sort()).toEqual(["192.168.1.50:9100", "192.168.1.51:9100"]);
    setup = [];
  });

  it("tells the cashier when no printer serves a job, claims nothing, and prints once one does", async () => {
    const printer = new FakePrinter();
    let setup: LocalPrinterConfig[] = [];
    const { spooler } = device("POS-01", printer, new MemoryJournal(), undefined, () => setup[0] ?? null);
    const id = server.add({ document: ticket("A001") });
    await spooler.sync();
    await settle();
    expect(server.jobs.get(id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(spooler.currentAlerts()[0].error.code).toBe("no_printer");
    expect(printer.paper).toEqual([]);

    setup = [bar];
    await spooler.sync();
    await settle();
    expect(printer.paper).toEqual(["BAR"]);
    expect(server.jobs.get(id)).toMatchObject({ status: "printed" });
    expect(spooler.currentAlerts()).toEqual([]);
  });

  it("does not let a printer that is stuck hold back another one", async () => {
    const printer = new FakePrinter();
    let release!: () => void;
    printer.status = (target?: unknown) => {
      const address = (target as { address: string }).address;
      if (address === bar.address) return new Promise<NativePrinterStatus>((resolve) => (release = () => resolve({ ready: true, problems: [] })));
      return Promise.resolve({ ready: true, problems: [] });
    };
    const { spooler } = device("POS-01", printer, new MemoryJournal(), undefined, (job) => (job.station?.id === "station-bar" ? bar : kitchen));
    server.add({ document: ticket("A001") });
    server.add({ document: ticket("A002"), station: kitchenStation });
    const sync = spooler.sync();
    await settle();
    expect(printer.printed.map((r) => r.address)).toEqual(["192.168.1.50:9100"]);
    release();
    await sync;
    await settle();
    expect(printer.printed).toHaveLength(2);
  });
});

describe("tagNativeDevice", () => {
  it("passes the device id to shells that support it, and never throws", async () => {
    const { tagNativeDevice } = await import("@/lib/printing/bridge");
    const seen: (string | null)[] = [];
    await tagNativeDevice({ setDeviceId: (id: string | null) => void seen.push(id) } as unknown as ServanaCounterNative, "dev-1");
    await tagNativeDevice({ setDeviceId: () => Promise.reject(new Error("no sentry")) } as unknown as ServanaCounterNative, null);
    // An older shell without the method, and the browser without a shell.
    await tagNativeDevice({} as ServanaCounterNative, "dev-1");
    await tagNativeDevice(null, "dev-1");
    expect(seen).toEqual(["dev-1"]);
  });
});
