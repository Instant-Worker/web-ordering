import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { CostForm } from "@/components/admin/CostForm";
import { COST_CATEGORY_LABELS } from "@/lib/pnl/proration";
import { hasPermission } from "@/server/auth/policy";
import { listCosts, type OperatingCost } from "@/server/pnl/costs";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { formatIdr } from "../crm/_ui/format";
import "../crm/crm.css";
import "../_reports/reports.css";
import "../profit/profit.css";
import { deleteCostAction, saveCostAction } from "./actions";

export const metadata = { title: "Biaya operasional · Servana Studio" };

const dateFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const showDate = (date: string) => dateFormat.format(new Date(`${date}T00:00:00Z`));

function when(cost: OperatingCost): string {
  if (cost.recurrence === "once") return `Sekali, ${showDate(cost.startsOn)}`;
  return cost.endsOn ? `Tiap bulan, ${showDate(cost.startsOn)} s/d ${showDate(cost.endsOn)}` : `Tiap bulan sejak ${showDate(cost.startsOn)}`;
}

export default async function CostsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { db, scope, stores, access } = await requireReportAccess(slug);
  if (!hasPermission(access, "expense.manage")) notFound();
  const costs = await listCosts(db, scope);
  const headOffice = scope.storeIds === null;
  const today = todayFor(stores, null);
  const save = saveCostAction.bind(null, slug);

  return (
    <div className="crm reports pnl">
      <header className="studio-page-head">
        <p className="studio-eyebrow">Uang</p>
        <h1>Biaya operasional</h1>
        <p>
          Sewa, gaji, listrik dan air, pemasaran, dan biaya lain per cabang. Biaya bulanan dibagi per hari di{" "}
          <Link href={`/admin/m/${slug}/profit`}>Laba rugi</Link>, jadi periode setengah bulan memakai setengah biayanya.
          {headOffice ? " Biaya pusat hanya masuk kolom Semua." : " Anda hanya melihat biaya cabang yang Anda kelola."}
        </p>
      </header>

      {stores.length === 0 && !headOffice ? (
        <p className="studio-empty">Belum ada cabang yang bisa Anda kelola.</p>
      ) : (
        <section className="crm-card pnl-section" aria-labelledby="cost-new">
          <h2 id="cost-new">Catat biaya</h2>
          <CostForm action={save.bind(null, null)} stores={stores} headOffice={headOffice} submitLabel="Simpan biaya" today={today} />
        </section>
      )}

      <section className="crm-card pnl-section" aria-labelledby="cost-list">
        <h2 id="cost-list">Biaya tercatat</h2>
        {costs.length === 0 ? (
          <p className="admin-muted">Belum ada biaya. Tanpa biaya, laba rugi hanya menghitung penjualan dan food cost.</p>
        ) : (
          <ul className="pnl-costs">
            {costs.map((cost) => (
              <li key={cost.id}>
                <div className="pnl-cost-head">
                  <div>
                    <strong>
                      {COST_CATEGORY_LABELS[cost.category]}
                      {cost.description ? ` · ${cost.description}` : ""}
                    </strong>
                    <span className="admin-muted">
                      {cost.storeName ?? "Pusat"} · {when(cost)}
                    </span>
                  </div>
                  <span className="pnl-cost-amount">
                    {formatIdr(cost.amount)}
                    {cost.recurrence === "monthly" ? " / bulan" : ""}
                  </span>
                </div>
                <details>
                  <summary>Ubah atau hapus</summary>
                  <CostForm key={cost.id} action={save.bind(null, cost.id)} stores={stores} headOffice={headOffice} initial={cost} submitLabel="Simpan perubahan" today={today} />
                  <ActionForm action={deleteCostAction.bind(null, slug, cost.id)} confirm="Hapus biaya ini dari laba rugi semua periode?" className="pnl-cost-delete">
                    <SubmitButton variant="danger">Hapus biaya</SubmitButton>
                  </ActionForm>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
