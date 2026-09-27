"use client";

import { useEffect, useState } from "react";
import { canPrintJob, PRINTER_ROLE_LABELS } from "@/lib/printing/roles";
import { holdsIncoming } from "@/lib/counter/sounds";
import type { SpoolerAlert, SpoolerJob } from "@/lib/printing/spooler";
import { useCounter } from "./CounterProvider";
import { timeOf } from "./format";

/*
 * Everything about printing in one place: problems that need the cashier (paper out, printer off, a
 * ticket that may or may not have printed), the queue, the printers this device drives, and the
 * on-screen preview printer for a browser without the Android shell.
 */

const JOB_LABEL: Record<string, string> = {
  receipt: "Struk",
  kitchen_ticket: "Tiket dapur",
  void_ticket: "Tiket batal",
  bill: "Bill",
  table_qr: "QR meja",
  shift_report: "Laporan shift",
};

const JOB_STATUS: Record<string, { label: string; tone: string }> = {
  queued: { label: "Antre", tone: "" },
  printing: { label: "Mencetak", tone: "warn" },
  failed: { label: "Gagal", tone: "bad" },
  uncertain: { label: "Perlu dicek", tone: "warn" },
};

export function jobLabel(type: string): string {
  return JOB_LABEL[type] ?? type;
}

function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

export function AlertCard({ alert, job }: { alert: SpoolerAlert; job: SpoolerJob | undefined }) {
  const { resolvePrint, retryPrint, attempt, notify, snapshot } = useCounter();
  const [busy, setBusy] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const now = useNow(1000);
  const others = (snapshot?.printers ?? []).filter((p) => p.isActive && p.id !== alert.printerId && canPrintJob(p.role, alert.jobType));

  async function act(label: string, action: () => Promise<void>) {
    setBusy(true);
    const done = await attempt(async () => {
      await action();
      return true;
    });
    setBusy(false);
    if (done) notify("success", label);
  }

  const what = `${jobLabel(alert.jobType)} · ${alert.printerName}`;
  const seconds = alert.nextRetryAt ? Math.max(0, Math.ceil((alert.nextRetryAt - now) / 1000)) : null;

  if (alert.kind === "decision") {
    return (
      <article className="c-alert c-alert-decision" aria-labelledby={`alert-${alert.jobId}`}>
        <h3 id={`alert-${alert.jobId}`}>Apakah {jobLabel(alert.jobType).toLowerCase()} ini sudah tercetak?</h3>
        <p>
          {what}. Printer mungkin sudah mencetaknya ({alert.error.title.toLowerCase()}). Lihat kertas di printer. Aplikasi tidak mencetak ulang sendiri agar tidak dobel.
        </p>
        {job ? (
          <div className="c-alert-actions">
            <button type="button" className="c-btn c-btn-primary" disabled={busy} onClick={() => act("Ditandai sudah tercetak.", () => resolvePrint(job, "printed"))}>
              Sudah tercetak
            </button>
            <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={() => act("Dicetak ulang dengan tanda CETAK ULANG.", () => resolvePrint(job, "reprint"))}>
              Belum, cetak ulang
            </button>
            <button type="button" className="c-btn c-btn-quiet" disabled={busy} onClick={() => act("Cetakan dibatalkan.", () => resolvePrint(job, "cancel"))}>
              Batalkan
            </button>
          </div>
        ) : null}
      </article>
    );
  }

  if (alert.kind === "warning") {
    return (
      <article className="c-alert c-alert-warning">
        <h3>{alert.error.title}</h3>
        <p>
          {what}. {alert.error.action}
        </p>
      </article>
    );
  }

  return (
    <article className="c-alert" aria-labelledby={`alert-${alert.jobId}`}>
      <h3 id={`alert-${alert.jobId}`}>{alert.error.title}</h3>
      <p>
        {what}. {alert.error.action}
      </p>
      <p className="c-alert-retry" aria-live="polite">
        {seconds !== null
          ? seconds > 0
            ? `Dicoba lagi otomatis dalam ${seconds} detik.`
            : "Mencoba lagi…"
          : alert.error.retry === "after_fix"
            ? "Dicoba lagi otomatis setelah printer siap."
            : "Perlu tindakan Anda."}
      </p>
      {alert.detail ? <p className="c-muted">Detail: {alert.detail}</p> : null}
      {job ? (
        <div className="c-alert-actions">
          <button type="button" className="c-btn c-btn-primary" disabled={busy} onClick={() => act("Mencoba mencetak lagi.", () => retryPrint(job))}>
            Coba sekarang
          </button>
          {others.length ? (
            <>
              <label className="c-field c-field-inline">
                <span className="sr-only">Pindah ke printer</span>
                <select className="c-input" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                  <option value="">Pindah ke printer…</option>
                  {others.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="c-btn c-btn-ghost" disabled={busy || !moveTo} onClick={() => act("Dipindah ke printer lain.", () => resolvePrint(job, "move", moveTo))}>
                Pindah
              </button>
            </>
          ) : null}
          <button type="button" className="c-btn c-btn-quiet" disabled={busy} onClick={() => act("Cetakan dibatalkan.", () => resolvePrint(job, "cancel"))}>
            Batalkan
          </button>
        </div>
      ) : null}
    </article>
  );
}

export function PrintCenter() {
  const { alerts, printJobs, snapshot, hasShell, previewEnabled, setPreviewEnabled, previewTickets, clearPreview, sounds, printNow, attempt } = useCounter();
  const [printing, setPrinting] = useState<string | null>(null);
  // A guest's ticket waiting for the cashier because auto print is off on this device.
  const held = (job: SpoolerJob) => job.status === "queued" && !job.requestedByDevice && holdsIncoming(sounds, job.createdAt);
  async function printHeld(job: SpoolerJob) {
    if (printing) return;
    setPrinting(job.id);
    await attempt(() => printNow(job));
    setPrinting(null);
  }
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";
  const deviceId = snapshot?.device.id;
  const printers = (snapshot?.printers ?? []).filter((p) => p.isActive);
  const alerted = new Set(alerts.map((a) => a.jobId));
  const queue = printJobs.filter((j) => !alerted.has(j.id));

  return (
    <div className="c-page">
      {!hasShell ? (
        <section className="c-card">
          <h2>Printer di browser</h2>
          <p className="c-muted">
            Aplikasi ini berjalan di browser, tanpa aplikasi Android Servana Counter, jadi tidak bisa mencetak ke kertas. Nyalakan printer layar untuk melihat struk dan tiket di sini saat latihan atau demo.
          </p>
          <label className="c-switch">
            <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
            Printer layar
          </label>
        </section>
      ) : null}

      {alerts.length ? (
        <section aria-label="Masalah cetak" className="c-stack">
          {alerts.map((alert) => (
            <AlertCard key={alert.jobId} alert={alert} job={printJobs.find((j) => j.id === alert.jobId)} />
          ))}
        </section>
      ) : (
        <p className="c-ok-line" role="status">
          Semua cetakan lancar.
        </p>
      )}

      <section className="c-card">
        <h2>Antrean cetak</h2>
        {queue.length === 0 ? (
          <p className="c-muted">Tidak ada yang menunggu dicetak.</p>
        ) : (
          <ul className="c-rows">
            {queue.map((job, i) => {
              const status = JOB_STATUS[job.status] ?? { label: job.status, tone: "" };
              return (
                <li key={job.id} className="c-row" style={{ "--i": i } as React.CSSProperties}>
                  <span className="c-row-main">
                    <strong>
                      {jobLabel(job.type)}
                      {job.isReprint ? " · cetak ulang" : ""}
                    </strong>
                    <span>
                      {job.printer.name}
                      {job.attempts > 1 ? ` · percobaan ke-${job.attempts}` : ""}
                    </span>
                  </span>
                  {held(job) ? (
                    <button type="button" className="c-btn c-btn-primary" disabled={printing === job.id} onClick={() => void printHeld(job)}>
                      Cetak
                    </button>
                  ) : (
                    <span className={`c-status${status.tone ? ` c-status-${status.tone}` : ""}`}>{status.label}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="c-card">
        <h2>Printer</h2>
        {printers.length === 0 ? (
          <p className="c-muted">Belum ada printer. Tambahkan printer di Servana Studio.</p>
        ) : (
          <ul className="c-rows">
            {printers.map((p) => (
              <li key={p.id} className="c-row c-row-flat">
                <span className="c-row-main">
                  <strong>{p.name}</strong>
                  <span>
                    {PRINTER_ROLE_LABELS[p.role]} · {p.driver.toUpperCase()} · {p.connection.replace("_", " ")} · {p.paperWidthMm} mm
                    {p.opensDrawer ? " · buka laci" : ""}
                  </span>
                </span>
                <span className="c-status">{p.connection === "lan" ? "Semua perangkat" : p.deviceId === deviceId ? "Perangkat ini" : "Perangkat lain"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {!hasShell && previewEnabled ? (
        <section className="c-card">
          <div className="c-card-head">
            <h2>Hasil printer layar</h2>
            {previewTickets.length ? (
              <button type="button" className="c-btn c-btn-quiet" onClick={clearPreview}>
                Bersihkan
              </button>
            ) : null}
          </div>
          {previewTickets.length === 0 ? (
            <p className="c-muted">Struk dan tiket yang dicetak akan muncul di sini.</p>
          ) : (
            <div className="c-tickets">
              {previewTickets.map((t) => (
                <figure key={t.id} className="c-ticket-wrap">
                  <figcaption>
                    {t.printerName} · {timeOf(new Date(t.at).toISOString(), tz)}
                    {t.copies > 1 ? ` · ${t.copies} salinan` : ""}
                    {t.openedDrawer ? " · laci dibuka" : ""}
                  </figcaption>
                  <pre className="c-ticket">{t.text}</pre>
                </figure>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
