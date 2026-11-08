"use client";

import { useState } from "react";
import { minutesSince } from "@/lib/counter/late";
import { holdsIncoming } from "@/lib/counter/sounds";
import type { SpoolerAlert, SpoolerJob } from "@/lib/printing/spooler";
import { useCounter } from "./CounterProvider";
import { timeOf } from "./format";
import { useNow } from "./useNow";

/*
 * Everything about printing in one place: problems that need the cashier (paper out, printer off, a
 * ticket that may or may not have printed), the queue, the stations this device prints for, and the
 * on-screen preview printer for a browser without the Android shell.
 */

const JOB_LABEL: Record<string, string> = {
  receipt: "Struk",
  kitchen_ticket: "Tiket dapur",
  void_ticket: "Tiket batal",
  table_checker: "Table Checker",
  availability_notice: "Info item habis",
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

export function AlertCard({ alert, job }: { alert: SpoolerAlert; job: SpoolerJob | undefined }) {
  const { resolvePrint, retryPrint, attempt, notify } = useCounter();
  const [busy, setBusy] = useState(false);
  const now = useNow(1000);

  async function act(label: string, action: () => Promise<void>) {
    setBusy(true);
    const done = await attempt(async () => {
      await action();
      return true;
    });
    setBusy(false);
    if (done) notify("success", label);
  }

  const what = `${jobLabel(alert.jobType)} · ${alert.stationName}`;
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
          <button type="button" className="c-btn c-btn-quiet" disabled={busy} onClick={() => act("Cetakan dibatalkan.", () => resolvePrint(job, "cancel"))}>
            Batalkan
          </button>
        </div>
      ) : null}
    </article>
  );
}

export function PrintCenter() {
  const { alerts, printJobs, snapshot, hasShell, previewEnabled, previewTickets, clearPreview, sounds, printNow, attempt } = useCounter();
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
  const heldIds = new Set(snapshot?.printStations.heldStationIds ?? []);
  const stations = (snapshot?.printStations.stations ?? []).filter((s) => heldIds.has(s.id));
  const alerted = new Set(alerts.map((a) => a.jobId));
  const now = useNow(30_000);
  const queue = printJobs.filter((j) => !alerted.has(j.id));

  return (
    <div className="c-page">
      {alerts.length ? (
        <section aria-label="Masalah cetak" className="c-stack">
          {alerts.map((alert) => (
            <AlertCard key={alert.jobId} alert={alert} job={printJobs.find((j) => j.id === alert.jobId)} />
          ))}
        </section>
      ) : (
        <p className="c-ok-line" role="status">
          Printer tidak melaporkan masalah.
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
              const lateMinutes = job.late ? minutesSince(job.createdAt ?? null, now) : 0;
              return (
                <li key={job.id} className={`c-row${job.late ? " c-row-late" : ""}`} style={{ "--i": i } as React.CSSProperties}>
                  <span className="c-row-main">
                    <strong>
                      {jobLabel(job.type)}
                      {job.isReprint ? " · cetak ulang" : ""}
                    </strong>
                    <span>
                      {job.station?.name ?? "Riwayat"}{job.isUnassigned ? " · tanpa station" : ""}
                      {job.attempts > 1 ? ` · percobaan ke-${job.attempts}` : ""}
                    </span>
                    {job.late ? <span className="c-late-tag">Terlambat{lateMinutes > 0 ? ` ${lateMinutes} menit` : ""}, belum dicetak</span> : null}
                  </span>
                  {held(job) || job.late ? (
                    <button type="button" className="c-btn c-btn-primary" disabled={printing === job.id} aria-label={`Cetak ${jobLabel(job.type).toLowerCase()} · ${job.station?.name ?? "tanpa station"}`} onClick={() => void printHeld(job)}>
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
        <h2>Station di perangkat ini</h2>
        {stations.length === 0 ? (
          <p className="c-muted">Perangkat ini belum memegang station. Minta manajer memasangkannya.</p>
        ) : (
          <ul className="c-rows">
            {stations.map((st) => (
              <li key={st.id} className="c-row c-row-flat">
                <span className="c-row-main">
                  <strong>{st.name}</strong>
                  <span>{st.isCashier ? "Struk, bill, dan tiket tanpa station" : "Tiket dapur"}</span>
                </span>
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
