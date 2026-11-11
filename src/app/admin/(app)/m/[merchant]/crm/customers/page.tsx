import Link from "next/link";
import type { CSSProperties } from "react";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { contactFor } from "@/server/crm/contact";
import { customerFiltersFor, getCustomer, listCustomers, type CustomerFilter, type CustomerListQuery } from "@/server/crm/customers";
import { contactView } from "../_lib/contact";
import { customerExportAllowed } from "../_lib/access";
import { clearSearchHref, customerExportHref, customerListHref, panelCustomerId } from "../_lib/customer-links";
import { CustomerRowLink, PanelHeading } from "../_ui/CustomerRowLink";
import { TabPages } from "../_ui/TabPages";
import { crmDb } from "@/server/crm/db";
import { REPORT_EXPORT_LIMIT, exportIsCapped } from "@/server/crm/member-report";
import { listTiers } from "@/server/crm/program";
import { liveStampCounts } from "@/server/crm/stamps";
import { ensureMerchantProgram, loadTestList } from "@/server/crm-bridge";
import { isOwner } from "@/server/anomaly/shifts";
import { listTestCustomers } from "@/server/crm/test-customers";
import { TestCustomers } from "../_ui/TestCustomers";
import { RevokeErased } from "../_ui/RevokeErased";
import { ListLoyaltyCells, ListLoyaltyHead, PanelLoyaltyFacts } from "../_ui/LoyaltyFacts";
import { avatarColor, customerSummary, formatAgo, formatDate, formatIdr, formatNumber, initials } from "../_ui/format";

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
  const page = Math.max(1, Number(query.page) || 1);
  const program = await ensureMerchantProgram(getDb(), access.merchantId);
  const stampMode = program.mode === "stamps";
  // Levels are not used by a stamp card: neither its chip nor a level in the URL (#579 item 2, Hermes on #604).
  const tierId = !stampMode && tiers.some((t) => t.id === query.tier) ? query.tier : undefined;
  const filters = customerFiltersFor(program.mode);
  const filter: CustomerFilter = filters.find((f) => f.key === query.filter)?.key ?? "all";
  const activeNote = filters.find((f) => f.key === filter)?.note;
  // Staff who may only read CRM get phone and email masked by the query itself (#550).
  const view = contactView(access);
  const fullContact = view === "full";
  // The customer open beside the list on a wide screen (#544, design crm-d2): the same query, scope
  // and masking as their own page.
  const panelId = panelCustomerId(query.pelanggan);
  // The programme is read first because it decides what "Poin terbanyak" means: in stamp mode the
  // column shows live stamps, so the ordering must be the live count too (#574 review).
  const listSort = stampMode && sort === "points" ? "stamps" : sort;
  const [result, mayExport, panelCustomer, owner] = await Promise.all([
    listCustomers(crm, access.merchantId, { search: query.q, tierId, sort: listSort, page, pageSize: 25, scope: storeScope, filter, contact: view }),
    customerExportAllowed(access),
    panelId ? getCustomer(crm, access.merchantId, panelId, new Date(), storeScope, view) : Promise.resolve(null),
    access.membershipId ? isOwner(getDb(), access.merchantId, access.membershipId) : Promise.resolve(false),
  ]);
  // Test customers (ADR-079) are the whole merchant's, so the Owner's of every store: nobody else sees the form or the list.
  const tests = owner && !storeScope ? await Promise.all([listTestCustomers(crm, access.merchantId), loadTestList(getDb(), access.merchantId)]) : null;
  const panel = panelCustomer && panelCustomer.status !== "merged" ? panelCustomer : null;
  const live = stampMode
    ? await liveStampCounts(crm, access.merchantId, [...result.items.map((c) => c.id), ...(panel ? [panel.id] : [])], new Date())
    : new Map<string, number>();
  const loyaltyCount = (c: { id: string; pointsBalance: number }) => (stampMode ? (live.get(c.id) ?? 0) : c.pointsBalance);
  const contactOf = (c: { phone: string | null; email: string | null }) =>
    c.phone ? (fullContact ? contactFor("phone", c.phone, "full") : c.phone) : c.email ?? "";
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const base = `/admin/m/${slug}/crm/customers`;
  // Paging and the filter chips keep the customer open beside the list (review of #559).
  const link = (p: number) => customerListHref(base, { q: query.q, tier: tierId, sort, filter, page: p, panel: panel?.id });
  const panelLink = (id?: string) => customerListHref(base, { q: query.q, tier: tierId, sort, filter, page, panel: id });
  const filterLink = (key: CustomerFilter) => customerListHref(base, { q: query.q, filter: key, panel: panel?.id });
  const now = new Date();

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Pelanggan</h1>
          <p className="admin-muted">
            {formatNumber(result.total)} pelanggan{query.q ? ` cocok dengan "${query.q}"` : ""}.
            {storeScope && ` Hanya pelanggan yang pernah memesan di cabang yang Anda kelola. Pesanan, total belanja, dan ${stampMode ? "stempel" : "poin"} mereka dihitung dari semua cabang.`}
          </p>
          <TabPages crmBase={`/admin/m/${slug}/crm`} tabHref={base} mode={program.mode} />
        </div>
      </header>

      <form className="crm-toolbar crm-rise" style={{ "--i": 1 } as CSSProperties} role="search" action={base}>
        <label className="crm-search">
          Cari
          <input type="search" name="q" defaultValue={query.q ?? ""} placeholder="Nama, nomor HP, atau email" />
        </label>
        {stampMode ? null : (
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
        )}
        <label>
          Urutkan
          <select name="sort" defaultValue={sort}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {stampMode && s.value === "points" ? "Stempel terbanyak" : s.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="admin-button">
          Terapkan
        </button>
      </form>

      <nav className="crm-filter-chips crm-rise" aria-label="Saring pelanggan" style={{ "--i": 1 } as CSSProperties}>
        {filters.map((f) => (
          <Link key={f.key} href={filterLink(f.key)} aria-current={filter === f.key ? "page" : undefined}>
            {f.label}
          </Link>
        ))}
      </nav>
      {activeNote && (
        <p className="admin-muted crm-filter-note">
          {filters.find((f) => f.key === filter)?.label}: {activeNote}.
        </p>
      )}
      <p className="crm-list-meta crm-rise" style={{ "--i": 1 } as CSSProperties}>
        <span className="admin-muted">
          {formatNumber(result.total)} pelanggan
          {!fullContact && " · No. HP dan email disamarkan. Nomor lengkap hanya untuk staf yang boleh mengubah atau mengirimi pelanggan."}
        </span>
        {mayExport && (
          <a href={customerExportHref(base, { q: query.q, tier: tierId, filter, sort, fullContact })} className="admin-button admin-button-quiet" download>
            Unduh daftar (Excel/CSV)
          </a>
        )}
        {exportIsCapped(result.total) && (
          <small className="admin-muted">
            File hanya berisi {formatNumber(REPORT_EXPORT_LIMIT)} pelanggan pertama dari {formatNumber(result.total)}. Persempit pencarian atau saringan untuk sisanya.
          </small>
        )}
      </p>

      <div className={panel ? "crm-list-panel" : undefined}>
        <section className="crm-card crm-rise" style={{ "--i": 2, padding: "6px 8px" } as CSSProperties}>
          {result.items.length === 0 ? (
            <div className="crm-empty">
              <strong>{query.q ? `Tidak ada pelanggan dengan "${query.q}"` : filter !== "all" ? "Belum ada pelanggan di sini" : "Belum ada pelanggan terdaftar"}</strong>
              <span>
                {query.q
                  ? "Cek lagi nomornya, atau cari pakai nama. Tamu yang belum pernah memasukkan no. HP tidak ada di daftar ini."
                  : `Tamu terdaftar otomatis saat memasukkan no. HP untuk mengumpulkan ${stampMode ? "stempel" : "poin"}, di menu QR atau di kasir.`}
              </span>
              {query.q ? (
                <Link href={clearSearchHref(base, filter)}>Hapus pencarian</Link>
              ) : filter === "all" ? (
                <Link href={`/admin/m/${slug}/crm/program`}>{stampMode ? "Mulai program stempel" : "Mulai program poin"}</Link>
              ) : null}
            </div>
          ) : (
            <div className="crm-table-scroll">
              <table className="crm-table">
                <thead>
                  <tr>
                    <th scope="col">Pelanggan</th>
                    <ListLoyaltyHead stampMode={stampMode} />
                    <th scope="col" className="crm-num crm-hide-sm crm-hide-panel">
                      Pesanan
                    </th>
                    <th scope="col" className="crm-num crm-hide-sm crm-hide-panel">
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
                        <CustomerRowLink href={`${base}/${c.id}`} panelHref={panelLink(c.id)} selected={panel?.id === c.id} className="crm-person">
                          <span className="crm-avatar" style={{ "--avatar": avatarColor(c.id) } as CSSProperties} aria-hidden="true">
                            {initials(c.name)}
                          </span>
                          <span>
                            <strong>{c.name ?? "Tanpa nama"}</strong>
                            <small>{contactOf(c)}</small>
                          </span>
                        </CustomerRowLink>
                      </td>
                      <ListLoyaltyCells stampMode={stampMode} tierName={c.tierName} tierColor={c.tierColor} count={loyaltyCount(c)} />
                      <td className="crm-num crm-hide-sm crm-hide-panel">{formatNumber(c.orderCount)}</td>
                      <td className="crm-num crm-hide-sm crm-hide-panel">{formatIdr(c.totalSpent)}</td>
                      <td className="crm-hide-sm">{formatAgo(c.lastOrderAt, now)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        {panel && (
          <aside className="crm-card crm-side-panel" aria-labelledby="crm-panel-name">
            <header className="crm-person">
              <span className="crm-avatar" style={{ "--avatar": avatarColor(panel.id) } as CSSProperties} aria-hidden="true">
                {initials(panel.name)}
              </span>
              <PanelHeading id="crm-panel-name" customerId={panel.id}>
                {panel.status === "erased" ? "Data dihapus" : (panel.name ?? "Tanpa nama")}
              </PanelHeading>
            </header>
            {panel.identities.length > 0 && (
              <ul className="crm-side-contact">
                {panel.identities.map((identity) => (
                  <li key={identity.id}>{view === "full" ? contactFor(identity.kind, identity.value, "full") : identity.value}</li>
                ))}
              </ul>
            )}
            <dl className="crm-side-facts">
              <PanelLoyaltyFacts stampMode={stampMode} tier={panel.tier} count={loyaltyCount(panel)} />
              <div>
                <dt>Terdaftar</dt>
                <dd>{formatDate(panel.createdAt)}</dd>
              </div>
            </dl>
            <p>{customerSummary({ ...panel, lastStoreName: null }, now)}</p>
            {!fullContact && <p className="admin-muted">No. HP dan email disamarkan.</p>}
            <p className="crm-side-actions">
              <Link href={`${base}/${panel.id}`} className="admin-button admin-button-link">
                Buka detail lengkap
              </Link>
              <Link href={panelLink()} className="admin-button admin-button-quiet admin-button-link">
                Tutup
              </Link>
            </p>
          </aside>
        )}
      </div>

      {pages > 1 && (
        <nav className="crm-pager" aria-label="Halaman">
          {page > 1 ? <Link href={link(page - 1)}>← Sebelumnya</Link> : <span />}
          <span className="admin-muted">
            Halaman {page} dari {pages}
          </span>
          {page < pages ? <Link href={link(page + 1)}>Berikutnya →</Link> : <span />}
        </nav>
      )}

      {tests && <TestCustomers slug={slug} customers={tests[0]} list={tests[1]} />}
      {tests && <RevokeErased slug={slug} />}
    </>
  );
}
