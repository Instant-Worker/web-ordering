import { Download } from "lucide-react";
import { CHANNELS, ORDER_STATUSES, PAYMENT_STATUSES, type OrderFilter, type ReportFilter } from "@/server/reports/filters";
import { channelLabel, orderStatusLabel, paymentStatusLabel } from "@/lib/reports/labels";

/**
 * The filter form above the order list and the sales report, as in ESB's report pages: pick the
 * filters, show the result, export the same selection. It is a plain GET form, so the URL holds the
 * filters and a shared link opens the same view.
 */
export function ReportFilters({
  action,
  filter,
  stores,
  methods,
  exportHref,
  submitLabel,
}: {
  action: string;
  filter: ReportFilter | OrderFilter;
  stores: readonly { id: string; name: string }[];
  /** Order list only: the merchant's payment methods. */
  methods?: readonly { code: string; name: string }[];
  exportHref: string;
  submitLabel: string;
}) {
  const orders = "status" in filter ? filter : null;
  return (
    <form className="crm-card reports-filters crm-rise" role="search" aria-label="Filter" action={action}>
      <div className="reports-fields">
        {stores.length > 1 && (
          <label>
            Toko
            <select name="store" defaultValue={filter.storeId ?? ""}>
              <option value="">Semua toko</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Dari
          <input type="date" name="from" defaultValue={filter.from} required />
        </label>
        <label>
          Sampai
          <input type="date" name="to" defaultValue={filter.to} required />
        </label>
        <label>
          Cara pesan
          <select name="channel" defaultValue={filter.channel ?? ""}>
            <option value="">Semua cara pesan</option>
            {CHANNELS.map((c) => (
              <option key={c} value={c}>
                {channelLabel(c)}
              </option>
            ))}
          </select>
        </label>
        {orders && (
          <>
            <label>
              Status pesanan
              <select name="status" defaultValue={orders.status ?? ""}>
                <option value="">Semua status</option>
                {ORDER_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {orderStatusLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status bayar
              <select name="payment" defaultValue={orders.paymentStatus ?? ""}>
                <option value="">Semua</option>
                {PAYMENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {paymentStatusLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Metode bayar
              <select name="method" defaultValue={orders.paymentMethod ?? ""}>
                <option value="">Semua metode</option>
                {methods?.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="reports-search">
              No. pesanan atau buzzer
              <input type="search" name="q" defaultValue={orders.q ?? ""} placeholder="mis. 0012 atau 27" maxLength={40} />
            </label>
          </>
        )}
      </div>
      <div className="reports-actions">
        <button type="submit" className="admin-button">
          {submitLabel}
        </button>
        <a href={exportHref} className="admin-button admin-button-quiet reports-export" download>
          <Download size={16} aria-hidden="true" />
          Ekspor CSV
        </a>
      </div>
    </form>
  );
}
