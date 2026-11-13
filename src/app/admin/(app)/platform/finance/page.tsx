import { Wallet } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { jakartaDate } from "@/server/platform/commission";
import { listInvoices, monthlyStatements, parseMonth } from "@/server/platform/statements";
import { draftInvoiceAction, invoiceStepAction } from "../actions";

export const metadata = { title: "Keuangan · Konsol platform" };

const rupiah = (value: number) => `Rp${value.toLocaleString("id-ID")}`;
const STATUS = { draft: "Draf", issued: "Terbit", paid: "Dibayar", void: "Batal" } as const;

export default async function PlatformFinancePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const admin = await requirePlatformPermission("platform.finance.read");
  const canManage = hasPlatformPermission(admin.platformRole, "platform.finance.manage");
  const month = parseMonth((await searchParams).month) ?? jakartaDate(new Date()).slice(0, 7);
  const db = getDb();
  const [statements, invoices] = await Promise.all([monthlyStatements(db, month), listInvoices(db, month)]);
  const invoiceOf = new Map(invoices.map((invoice) => [invoice.merchant_id, invoice]));
  const total = statements.reduce((sum, row) => sum + (invoiceOf.get(row.merchantId) ? Number(invoiceOf.get(row.merchantId)?.commission) : row.commission), 0);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Keuangan</h1>
        <p>
          Komisi per merchant dari pembayaran online yang berhasil di bulan ini (hari kalender WIB), dikurangi refund yang berhasil. Tiap hari memakai tarif yang berlaku hari itu. Tagihan dibuat sebagai draf dulu; belum ada klaim pajak.
        </p>
      </header>

      <section className="studio-section" aria-labelledby="finance-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Wallet size={20} />
          </span>
          <div>
            <h2 id="finance-title">
              {month}: {rupiah(total)} dari {statements.length} merchant
            </h2>
            <form method="get" className="admin-form platform-stack">
              <label>
                <span>Bulan</span>
                <input type="month" name="month" defaultValue={month} />
              </label>
              <span className="platform-actions">
                <button type="submit" className="admin-button admin-button-quiet">Tampilkan</button>
              </span>
            </form>
          </div>
        </header>
        {statements.length === 0 ? (
          <p className="admin-muted">Belum ada pembayaran online di bulan ini.</p>
        ) : (
          <ul className="platform-people">
            {statements.map((row) => {
              const invoice = invoiceOf.get(row.merchantId);
              return (
                <li key={row.merchantId}>
                  <span>
                    <strong>{row.merchantName}</strong>
                    <span className="admin-muted">
                      Bruto {rupiah(row.gross)} · refund {rupiah(row.refunds)} · dasar {rupiah(row.base)}
                    </span>
                  </span>
                  <strong>{rupiah(invoice ? Number(invoice.commission) : row.commission)}</strong>
                  {invoice && <span className="studio-chip">{STATUS[invoice.status as keyof typeof STATUS]}</span>}
                  {canManage && row.gross > 0 && (!invoice || invoice.status === "draft") && (
                    <ActionForm action={draftInvoiceAction.bind(null, row.merchantId, month)} className="platform-inline-form">
                      <SubmitButton variant="quiet">{invoice ? "Buat ulang draf" : "Buat draf tagihan"}</SubmitButton>
                    </ActionForm>
                  )}
                  {canManage && invoice?.status === "draft" && (
                    <ActionForm action={invoiceStepAction.bind(null, invoice.id, "issue")} confirm={`Terbitkan tagihan ${row.merchantName} ${month}? Angkanya tidak berubah lagi.`} className="platform-inline-form">
                      <SubmitButton>Terbitkan</SubmitButton>
                    </ActionForm>
                  )}
                  {canManage && invoice?.status === "issued" && (
                    <ActionForm action={invoiceStepAction.bind(null, invoice.id, "pay")} className="platform-inline-form">
                      <SubmitButton variant="quiet">Tandai dibayar</SubmitButton>
                    </ActionForm>
                  )}
                  {canManage && (invoice?.status === "draft" || invoice?.status === "issued") && (
                    <ActionForm action={invoiceStepAction.bind(null, invoice.id, "void")} confirm="Batalkan tagihan ini?" className="platform-inline-form">
                      <SubmitButton variant="danger">Batalkan</SubmitButton>
                    </ActionForm>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
