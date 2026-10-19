import Link from "next/link";
import type { CSSProperties } from "react";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { formatPhone } from "@/server/crm/contact";
import { listCustomers, type CustomerListQuery } from "@/server/crm/customers";
import { crmDb } from "@/server/crm/db";
import { listTiers } from "@/server/crm/program";
import { avatarColor, formatAgo, formatIdr, formatNumber, initials } from "../_ui/format";

export const metadata = { title: "Daftar pelanggan · Servana Studio" };

const SORTS: { value: NonNullable<CustomerListQuery["sort"]>; label: string }[] = [
  { value: "recent", label: "Terakhir datang" },
  { value: "spend", label: "Belanja terbesar" },
  { value: "points", label: "Poin terbanyak" },
  { value: "new", label: "Baru bergabung" },
];

export default async function CustomersPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const tiers = await listTiers(crm, access.merchantId);
  const sort = SORTS.find((s) => s.value === query.sort)?.value ?? "recent";
  const tierId = tiers.some((t) => t.id === query.tier) ? query.tier : undefined;
  const page = Math.max(1, Number(query.page) || 1);
  const result = await listCustomers(crm, access.merchantId, { search: query.q, tierId, sort, page, pageSize: 25, scope: storeScope });
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const base = `/admin/m/${slug}/crm/customers`;
  const link = (p: number) => {
    const next = new URLSearchParams();
    if (query.q) next.set("q", query.q);
    if (tierId) next.set("tier", tierId);
    if (sort !== "recent") next.set("sort", sort);
    if (p > 1) next.set("page", String(p));
    const qs = next.toString();
    return qs ? `${base}?${qs}` : base;
  };
  const now = new Date();

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Pelanggan</h1>
          <p className="admin-muted">
            {formatNumber(result.total)} pelanggan{query.q ? ` cocok dengan "${query.q}"` : ""}.
            {storeScope && " Hanya pelanggan yang pernah memesan di cabang yang Anda kelola. Pesanan, total belanja, dan poin mereka dihitung dari semua cabang."}
          </p>
        </div>
      </header>

      <form className="crm-toolbar crm-rise" style={{ "--i": 1 } as CSSProperties} role="search" action={base}>
        <label className="crm-search">
          Cari
          <input type="search" name="q" defaultValue={query.q ?? ""} placeholder="Nama, nomor HP, atau email" />
        </label>
        <label>
          Level
          <select name="tier" defaultValue={tierId ?? ""}>
            <option value="">Semua level</option>
            {tiers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Urutkan
          <select name="sort" defaultValue={sort}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="admin-button">
          Terapkan
        </button>
      </form>

      <section className="crm-card crm-rise" style={{ "--i": 2, padding: "6px 8px" } as CSSProperties}>
        {result.items.length === 0 ? (
          <div className="crm-empty">
            <strong>{query.q ? "Tidak ada yang cocok" : "Belum ada pelanggan"}</strong>
            <span>{query.q ? "Coba nomor HP tanpa 0 di depan, atau sebagian nama." : "Pelanggan muncul di sini setelah pesanan pertama dengan nomor HP atau email."}</span>
          </div>
        ) : (
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Pelanggan</th>
                <th scope="col">Level</th>
                <th scope="col" className="crm-num">
                  Poin
                </th>
                <th scope="col" className="crm-num crm-hide-sm">
                  Pesanan
                </th>
                <th scope="col" className="crm-num crm-hide-sm">
                  Total belanja
                </th>
                <th scope="col" className="crm-hide-sm">
                  Terakhir datang
                </th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((c, i) => (
                <tr key={c.id} className="crm-rise" style={{ "--i": Math.min(i, 12) } as CSSProperties}>
                  <td>
                    <Link href={`${base}/${c.id}`} className="crm-person">
                      <span className="crm-avatar" style={{ "--avatar": avatarColor(c.id) } as CSSProperties} aria-hidden="true">
                        {initials(c.name)}
                      </span>
                      <span>
                        <strong>{c.name ?? "Tanpa nama"}</strong>
                        <small>{c.phone ? formatPhone(c.phone) : (c.email ?? "")}</small>
                      </span>
                    </Link>
                  </td>
                  <td>{c.tierName && <span className="crm-chip" style={{ "--chip": c.tierColor ?? undefined } as CSSProperties}>{c.tierName}</span>}</td>
                  <td className="crm-num">{formatNumber(c.pointsBalance)}</td>
                  <td className="crm-num crm-hide-sm">{formatNumber(c.orderCount)}</td>
                  <td className="crm-num crm-hide-sm">{formatIdr(c.totalSpent)}</td>
                  <td className="crm-hide-sm">{formatAgo(c.lastOrderAt, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {pages > 1 && (
        <nav className="crm-pager" aria-label="Halaman">
          {page > 1 ? <Link href={link(page - 1)}>← Sebelumnya</Link> : <span />}
          <span className="admin-muted">
            Halaman {page} dari {pages}
          </span>
          {page < pages ? <Link href={link(page + 1)}>Berikutnya →</Link> : <span />}
        </nav>
      )}
    </>
  );
}
