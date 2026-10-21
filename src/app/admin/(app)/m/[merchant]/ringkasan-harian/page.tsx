import { randomUUID } from "node:crypto";
import Link from "next/link";
import QRCode from "qrcode";
import type { CSSProperties } from "react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { dayLabel } from "@/lib/owner-summary/content";
import { chosenOffset, offsetLabel, zoneLabel } from "@/lib/owner-summary/schedule";
import { formatPhone } from "@/server/crm/contact";
import { getDb } from "@/server/db/client";
import { activationByReply, activationLink, activationText, isLocked, ownNumberGuidance } from "@/server/owner-summary/activation";
import { listOutbox, type OutboxRow } from "@/server/owner-summary/job";
import { connectionNote, sampleBlockedReason, summaryPreview, whatsAppConnection } from "@/server/owner-summary/preview";
import { listRecipients, MAX_RECIPIENTS, MAX_RESENDS, recipientRights, resendBlockedReason, SUPERSEDED_CONSENT, type SummaryRecipient } from "@/server/owner-summary/settings";
import { requireSummaryAccess } from "./access";
import {
  addOwnSummaryNumberAction,
  addSummaryRecipientAction,
  removeSummaryRecipientAction,
  resendSummaryConsentAction,
  saveSummarySettingAction,
  sendSummarySampleAction,
} from "./actions";
import { WhatsAppText } from "../crm/_ui/WhatsAppText";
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

/** A number that never answered its confirmation and every resend (ADR-054). */
const LOCKED = { text: `Terkunci: belum menjawab ${MAX_RESENDS + 1} undangan`, tone: "bad" };

/**
 * The recipient's only way out of the lock: a wa.me link to the merchant's WhatsApp number with the
 * keyword, which the owner shares outside Servana (ADR-054). The QR is the same link.
 */
async function ActivationShare({ id, name, link, text }: { id: string; name: string; link: string; text: string }) {
  const svg = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return (
    <details className="summary-activation">
      <summary>Bagikan link aktivasi</summary>
      <div id={`summary-activation-${id}`} className="summary-activation-body">
        <p>
          Kirim link ini ke {name} lewat WhatsApp atau tunjukkan QR-nya. Begitu {name} mengirim pesan {text} dari nomor ini, nomornya mulai menerima ringkasan.
        </p>
        {/* The SVG comes from the qrcode library for our own link. */}
        <div className="summary-activation-qr" role="img" aria-label={`QR link aktivasi untuk ${name}`} dangerouslySetInnerHTML={{ __html: svg }} />
        <a href={link} target="_blank" rel="noopener noreferrer">
          {link}
        </a>
      </div>
    </details>
  );
}

const KIND: Record<OutboxRow["kind"], string> = { summary: "Ringkasan", consent: "Konfirmasi", sample: "Contoh" };

/**
 * Quarter hours from 12.00 to 11.45 the next morning (R-STU-14-01, #501): the range the server takes
 * (`chosenOffset`), where a time before noon is the next morning.
 */
const TIMES = Array.from({ length: 96 }, (_, i) => {
  const minutes = (12 * 60 + i * 15) % (24 * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

const clock = (timeZone: string) => new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });

function outboxStatus(row: OutboxRow): { text: string; tone: string } {
  if (row.status === "sent") return row.sentMode === "fake" ? { text: "Mode uji, tidak benar-benar terkirim", tone: "warn" } : { text: "Terkirim", tone: "good" };
  // A confirmation replaced by a newer one did not fail; it is said as what happened (#501).
  if (row.status === "failed" && row.error === SUPERSEDED_CONSENT) return { text: SUPERSEDED_CONSENT, tone: "warn" };
  if (row.status === "failed") return { text: `Gagal: ${row.error ?? "ditolak penyedia"}`, tone: "bad" };
  return { text: row.error ? `Menunggu: ${row.error}` : "Menunggu dikirim", tone: "warn" };
}

export default async function DailySummaryPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, actor } = await requireSummaryAccess(slug);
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
  const mine = recipients.find((r) => actor.membershipId !== null && r.membershipId === actor.membershipId);
  // The owner or staff.manage sends a sample to anyone who agreed; anyone else only to their own number (#259).
  const agreed = recipients.filter((r) => r.status === "active" && (actor.canManageAll || r.id === mine?.id));
  const showSample = actor.canManageAll || Boolean(mine);
  const activation = activationByReply() ? activationLink(slug) : null;
  const notReady = sampleBlockedReason(connection);
  const sampleBlocked = notReady
    ? `${notReady} Setelah itu, penerima harus setuju dulu lewat pesan konfirmasi pertama.`
    : agreed.length === 0
      ? actor.canManageAll
        ? "Belum ada penerima yang setuju. Penerima setuju lewat pesan konfirmasi pertama."
        : mine
          ? ownNumberGuidance(mine, Boolean(activation))
          : "Nomor Anda belum setuju. Setujui lewat pesan konfirmasi di WhatsApp Anda dulu."
      : null;
  const fmt = clock(preview.timeZone);
  const now = new Date();
  const full = recipients.length >= MAX_RECIPIENTS;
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
            <WhatsAppText text={preview.content.body} />
          </p>
        </div>
        <p className="admin-muted summary-rules">Paling banyak 6 baris. Tautan membuka Studio dan tetap minta login. Nama kasir tidak pernah disebut di WhatsApp.</p>
      </section>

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
        {actor.canManageAll ? (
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
        ) : (
          <p className="admin-muted">Status dan jam kirim diatur oleh owner atau peran yang boleh mengelola staf.</p>
        )}
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 3 } as CSSProperties} aria-labelledby="summary-recipients">
        <h2 id="summary-recipients">Penerima</h2>
        <p className="admin-muted">
          Nomor WhatsApp staf, paling banyak {MAX_RECIPIENTS}. Setiap nomor dikirimi pesan konfirmasi dulu, dan baru menerima ringkasan setelah pemiliknya setuju.
          {actor.canManageAll ? " Nomor owner hanya bisa dihapus oleh owner itu sendiri." : " Anda bisa menambahkan atau menghapus nomor Anda sendiri."}
        </p>
        {recipients.length === 0 ? (
          <p className="crm-empty">
            <strong>Belum ada penerima</strong>
            <span>{actor.canManageAll ? "Tambahkan nomor pemilik atau manajer di bawah." : "Tambahkan nomor Anda sendiri di bawah."}</span>
          </p>
        ) : (
          <ul className="summary-recipients">
            {recipients.map((r) => {
              const own = r.id === mine?.id;
              const rights = recipientRights(actor, r);
              const wait = rights.resend ? resendBlockedReason(r.resend, now, preview.timeZone) : null;
              const reasonId = `summary-resend-${r.id}`;
              const locked = isLocked(r);
              const status = locked ? LOCKED : STATUS[r.status];
              const share = locked && activation && (own || actor.canManageAll) ? activation : null;
              return (
                <li key={r.id}>
                  <div>
                    <strong>
                      {r.name}
                      {own && " (Anda)"}
                      {r.ownerNumber && <span className="summary-tag">Owner</span>}
                    </strong>
                    <small>{formatPhone(r.phone)}</small>
                    {wait && <small id={reasonId}>{wait}</small>}
                  </div>
                  <span className="crm-status" data-tone={status.tone}>
                    {status.text}
                  </span>
                  <div className="summary-row-actions">
                    {rights.resend && (
                      <ActionForm action={resendSummaryConsentAction.bind(null, slug, r.id)} aria-label={`Kirim ulang konfirmasi ke ${r.name}`}>
                        <SubmitButton variant="quiet" disabled={Boolean(wait)} aria-describedby={wait ? reasonId : undefined}>
                          {own && r.status === "declined" ? "Ikut lagi" : "Kirim ulang konfirmasi"}
                        </SubmitButton>
                      </ActionForm>
                    )}
                    {rights.remove && (
                      <ActionForm
                        action={removeSummaryRecipientAction.bind(null, slug, r.id)}
                        aria-label={own ? "Berhenti menerima ringkasan" : `Hapus ${r.name}`}
                        confirm={own ? "Berhenti menerima ringkasan di nomor ini?" : `Hapus ${r.name} dari penerima?`}
                      >
                        <SubmitButton variant="danger" aria-label={own ? "Berhenti menerima ringkasan" : `Hapus ${r.name}`}>
                          {own ? "Berhenti" : "Hapus"}
                        </SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                  {share && <ActivationShare id={r.id} name={r.name} link={share} text={activationText(slug)} />}
                </li>
              );
            })}
          </ul>
        )}
        {!mine && actor.membershipId && !full && (
          <ActionForm action={addOwnSummaryNumberAction.bind(null, slug)} className="summary-form" aria-label="Nomor saya" resetOnSave>
            <h3>Nomor saya</h3>
            <div className="reports-fields">
              <ActionField name="phone" label="Nomor WhatsApp Anda" hint="Nomor Indonesia boleh diawali 08." placeholder="mis. 0812-3456-7890" inputMode="tel" autoComplete="tel" required />
            </div>
            <div className="reports-actions">
              <SubmitButton>Ikut menerima ringkasan</SubmitButton>
            </div>
          </ActionForm>
        )}
        {actor.canManageAll && !full && (
          <ActionForm action={addSummaryRecipientAction.bind(null, slug)} className="summary-form" aria-label="Tambah nomor lain" resetOnSave>
            <h3>Tambah nomor lain</h3>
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

      {showSample && (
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
                    <p className="summary-bubble">
                      <WhatsAppText text={m.body} />
                    </p>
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
