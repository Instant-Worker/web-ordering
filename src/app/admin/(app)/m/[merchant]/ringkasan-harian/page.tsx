import { randomUUID } from "node:crypto";
import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { dayLabel } from "@/lib/owner-summary/content";
import { chosenOffset, offsetLabel, zoneLabel } from "@/lib/owner-summary/schedule";
import { formatPhone } from "@/server/crm/contact";
import { getDb } from "@/server/db/client";
import { listOutbox, type OutboxRow } from "@/server/owner-summary/job";
import { summaryPreview, whatsAppConnection, type WhatsAppConnection } from "@/server/owner-summary/preview";
import { listRecipients, MAX_RECIPIENTS, type SummaryRecipient } from "@/server/owner-summary/settings";
import { requireSummaryAccess } from "./access";
import {
  addSummaryRecipientAction,
  removeSummaryRecipientAction,
  resendSummaryConsentAction,
  saveSummarySettingAction,
  sendSummarySampleAction,
} from "./actions";
import "../crm/crm.css";
import "../_reports/reports.css";
import "./summary.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ringkasan harian · Servana Studio" };

const STATUS: Record<SummaryRecipient["status"], { text: string; tone: string }> = {
  pending: { text: "Menunggu persetujuan", tone: "warn" },
  active: { text: "Setuju", tone: "good" },
  declined: { text: "Menolak", tone: "bad" },
};

const KIND: Record<OutboxRow["kind"], string> = { summary: "Ringkasan", consent: "Konfirmasi", sample: "Contoh" };

/** Quarter hours from 17.00 to 03.00, the hours a day's summary is useful. */
const TIMES = Array.from({ length: 41 }, (_, i) => {
  const minutes = (17 * 60 + i * 15) % (24 * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

const clock = (timeZone: string) => new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });

function connectionNote(connection: WhatsAppConnection): string | null {
  if (connection.connected) return null;
  if (connection.mode === "live") {
    return "WhatsApp tersambung, tetapi template ringkasan belum diatur. Ringkasan tetap dibuat setiap hari dan bisa dibaca di sini.";
  }
  const base = "WhatsApp belum tersambung. Ringkasan tetap dibuat setiap hari dan bisa dibaca di sini. Pengiriman mulai setelah akun WhatsApp bisnis disambungkan.";
  return connection.mode === "fake" ? `${base} Mode uji: pesan ditandai terkirim tanpa benar-benar keluar.` : base;
}

function outboxStatus(row: OutboxRow): { text: string; tone: string } {
  if (row.status === "sent") return row.sentMode === "fake" ? { text: "Mode uji, tidak benar-benar terkirim", tone: "warn" } : { text: "Terkirim", tone: "good" };
  if (row.status === "failed") return { text: `Gagal: ${row.error ?? "ditolak penyedia"}`, tone: "bad" };
  return { text: row.error ? `Menunggu: ${row.error}` : "Menunggu dikirim", tone: "warn" };
}

export default async function DailySummaryPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, canManage } = await requireSummaryAccess(slug);
  const db = getDb();
  const [preview, recipients, outbox, stores] = await Promise.all([
    summaryPreview(db, access.merchantId),
    listRecipients(db, access.merchantId),
    listOutbox(db, access.merchantId),
    db.selectFrom("stores").select("id").where("merchant_id", "=", access.merchantId).where("deleted_at", "is", null).where("is_active", "=", true).execute(),
  ]);
  const connection = whatsAppConnection();
  const note = connectionNote(connection);
  const zone = zoneLabel(preview.timeZone);
  const agreed = recipients.filter((r) => r.status === "active");
  const sampleBlocked = !connection.connected
    ? "Belum bisa dikirim karena WhatsApp belum tersambung. Setelah tersambung, penerima harus setuju dulu lewat pesan konfirmasi pertama."
    : agreed.length === 0
      ? "Belum ada penerima yang setuju. Penerima setuju lewat pesan konfirmasi pertama."
      : null;
  const fmt = clock(preview.timeZone);
  const sendText = preview.setting.sendTime
    ? `${offsetLabel(chosenOffset(preview.setting.sendTime))} ${zone}`
    : `30 menit setelah toko terakhir tutup (${dayLabel(preview.next.date)}: ${offsetLabel(preview.next.offset)} ${zone})`;

  return (
    <div className="crm summary-page">
      <header className="crm-head crm-rise">
        <div>
          <h1>Ringkasan harian</h1>
          <p className="admin-muted">
            Satu pesan WhatsApp setiap malam untuk pemilik: penjualan, cabang yang berbeda dari biasanya, pembatalan, shift kasir yang perlu dilihat, stok, dan satu
            saran. Angkanya sama dengan halaman <Link href={`/admin/m/${slug}/sales`}>Laporan</Link>.
          </p>
        </div>
      </header>

      {note && (
        <p className="summary-banner crm-rise" role="status">
          {note}
        </p>
      )}

      <section className="crm-card crm-section crm-rise" style={{ "--i": 1 } as CSSProperties} aria-labelledby="summary-preview">
        <header>
          <h2 id="summary-preview">Pratinjau pesan WhatsApp</h2>
          <span className="crm-status" data-tone={preview.builtAt ? "good" : "accent"}>
            {preview.builtAt ? `Dibuat ${fmt.format(preview.builtAt)}` : "Dari angka saat ini"}
          </span>
        </header>
        <p className="admin-muted">
          {dayLabel(preview.date)}.{" "}
          {preview.builtAt ? "Persis seperti yang dikirim ke penerima." : "Belum dibuat untuk hari ini; isinya bisa berubah sampai jam kirim."}
        </p>
        <div className="summary-chat">
          <p className="summary-bubble" data-testid="summary-preview">
            {preview.content.body}
          </p>
        </div>
        <p className="admin-muted summary-rules">Paling banyak 6 baris. Tautan membuka Studio dan tetap minta login. Nama kasir tidak pernah disebut di WhatsApp.</p>
      </section>

      {!canManage && (
        <p className="summary-banner" role="note">
          Hanya pemilik atau staf yang mengelola semua cabang yang bisa mengatur ringkasan ini, karena isinya mencakup semua cabang.
        </p>
      )}

      <section className="crm-card crm-section crm-rise" style={{ "--i": 2 } as CSSProperties} aria-labelledby="summary-setting">
        <h2 id="summary-setting">Pengiriman</h2>
        <ul className="summary-facts">
          <li>
            <span>Status</span>
            <strong>{preview.setting.enabled ? "Aktif" : "Mati"}</strong>
          </li>
          <li>
            <span>Jam kirim</span>
            <strong>{sendText}</strong>
          </li>
          <li>
            <span>Cabang</span>
            <strong>Semua ({stores.length})</strong>
          </li>
        </ul>
        {canManage && (
          <ActionForm action={saveSummarySettingAction.bind(null, slug)} className="summary-form" aria-label="Atur pengiriman">
            <label className="summary-switch">
              <input type="checkbox" name="enabled" defaultChecked={preview.setting.enabled} />
              <span>Kirim ringkasan setiap hari</span>
            </label>
            <label>
              Jam kirim ({zone})
              <select name="sendTime" defaultValue={preview.setting.sendTime ?? "auto"}>
                <option value="auto">30 menit setelah toko terakhir tutup</option>
                {TIMES.map((time) => (
                  <option key={time} value={time}>
                    {offsetLabel(chosenOffset(time))}
                  </option>
                ))}
              </select>
            </label>
            <div className="reports-actions">
              <SubmitButton>Simpan</SubmitButton>
            </div>
          </ActionForm>
        )}
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 3 } as CSSProperties} aria-labelledby="summary-recipients">
        <h2 id="summary-recipients">Penerima</h2>
        <p className="admin-muted">
          Nomor WhatsApp staf, paling banyak {MAX_RECIPIENTS}. Setiap nomor dikirimi pesan konfirmasi dulu, dan baru menerima ringkasan setelah pemiliknya setuju.
        </p>
        {recipients.length === 0 ? (
          <p className="crm-empty">
            <strong>Belum ada penerima</strong>
            <span>Tambahkan nomor pemilik atau manajer di bawah.</span>
          </p>
        ) : (
          <ul className="summary-recipients">
            {recipients.map((r) => (
              <li key={r.id}>
                <div>
                  <strong>{r.name}</strong>
                  <small>{formatPhone(r.phone)}</small>
                </div>
                <span className="crm-status" data-tone={STATUS[r.status].tone}>
                  {STATUS[r.status].text}
                </span>
                {canManage && (
                  <div className="summary-row-actions">
                    {r.status !== "active" && (
                      <ActionForm action={resendSummaryConsentAction.bind(null, slug, r.id)} aria-label={`Kirim ulang konfirmasi ke ${r.name}`}>
                        <SubmitButton variant="quiet">Kirim ulang konfirmasi</SubmitButton>
                      </ActionForm>
                    )}
                    <ActionForm action={removeSummaryRecipientAction.bind(null, slug, r.id)} aria-label={`Hapus ${r.name}`} confirm={`Hapus ${r.name} dari penerima?`}>
                      <SubmitButton variant="danger" aria-label={`Hapus ${r.name}`}>
                        Hapus
                      </SubmitButton>
                    </ActionForm>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage && recipients.length < MAX_RECIPIENTS && (
          <ActionForm action={addSummaryRecipientAction.bind(null, slug)} className="summary-form" aria-label="Tambah penerima" resetOnSave>
            <div className="reports-fields">
              <ActionField name="name" label="Nama" hint="Agar Anda tahu nomor siapa." placeholder="mis. Sari" maxLength={60} autoComplete="off" required />
              <ActionField name="phone" label="Nomor WhatsApp" hint="Nomor Indonesia boleh diawali 08." placeholder="mis. 0812-3456-7890" inputMode="tel" autoComplete="off" required />
            </div>
            <div className="reports-actions">
              <SubmitButton>Tambah dan kirim konfirmasi</SubmitButton>
            </div>
          </ActionForm>
        )}
      </section>

      {canManage && (
        <section className="crm-card crm-section crm-rise" style={{ "--i": 4 } as CSSProperties} aria-labelledby="summary-sample">
          <h2 id="summary-sample">Kirim contoh</h2>
          <ActionForm action={sendSummarySampleAction.bind(null, slug)} className="summary-form" aria-label="Kirim contoh">
            <input type="hidden" name="nonce" value={randomUUID()} />
            <label>
              Penerima
              <select name="recipient" disabled={Boolean(sampleBlocked)} aria-describedby="summary-sample-reason">
                {agreed.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} · {formatPhone(r.phone)}
                  </option>
                ))}
              </select>
            </label>
            <div className="reports-actions">
              <button type="submit" className="admin-button" disabled={Boolean(sampleBlocked)} aria-describedby="summary-sample-reason">
                Kirim contoh ke WhatsApp
              </button>
            </div>
            <p id="summary-sample-reason" className="admin-muted">
              {sampleBlocked ?? "Pesan di pratinjau dikirim sekarang ke penerima yang dipilih."}
            </p>
          </ActionForm>
        </section>
      )}

      <section className="crm-card crm-section crm-rise" style={{ "--i": 5 } as CSSProperties} aria-labelledby="summary-outbox">
        <h2 id="summary-outbox">Pesan terakhir</h2>
        {outbox.length === 0 ? (
          <p className="admin-muted">Belum ada pesan.</p>
        ) : (
          <ul className="summary-outbox">
            {outbox.map((m) => {
              const status = outboxStatus(m);
              return (
                <li key={m.id}>
                  <div>
                    <strong>
                      {KIND[m.kind]} ke {m.recipientName}
                    </strong>
                    <small>{fmt.format(m.sentAt ?? m.createdAt)}</small>
                  </div>
                  <span className="crm-status" data-tone={status.tone}>
                    {status.text}
                  </span>
                  <details>
                    <summary>Lihat isi</summary>
                    <p className="summary-bubble">{m.body}</p>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
