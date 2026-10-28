import Link from "next/link";
import type { CSSProperties } from "react";
import { customerExportAllowed, requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { canSeeFullContact, fullContactAllowed } from "@/app/admin/(app)/m/[merchant]/crm/_lib/contact";
import { ensureMerchantProgram, loadStoreNames } from "@/server/crm-bridge";
import { loyaltyWords } from "@/server/crm/labels";
import { reportContact } from "@/server/crm/contact";
import { crmDb } from "@/server/crm/db";
import {
  listMemberReport,
  memberFilterParams,
  parseMemberFilters,
  parsePage,
  wantsFullContact,
  type MemberFilters,
  type MemberSort,
} from "@/server/crm/member-report";
import { listTiers } from "@/server/crm/program";
import { storesInScope } from "@/server/crm/scope";
import { getDb } from "@/server/db/client";
import { ExportLink, ReportPager } from "../_ui/ReportParts";
import { avatarColor, formatAgo, formatDate, formatIdr, formatNumber, initials } from "../_ui/format";

export const metadata = { title: "Laporan pelanggan · Servana Studio" };

const PAGE_SIZE = 25;

const SORT_LABELS: Record<MemberSort, string> = {
  last_visit: "Terakhir datang",
  name: "Nama",
  tier: "Level",
  points: "Poin",
  spend: "Total belanja",
  visits: "Kunjungan",
  joined: "Bergabung",
};

export default async function MemberReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  // The programme comes before the report: a stamp card's filters drop levels (Hermes on #604). What does
  // not need it is read alongside, so the report costs no extra round trip (nit on #609).
  // The file is the owner\'s alone (#550); the route refuses everyone else too.
  const [program, storeNames, mayExport] = await Promise.all([
    ensureMerchantProgram(getDb(), access.merchantId),
    loadStoreNames(getDb(), access.merchantId),
    customerExportAllowed(access),
  ]);
  const filters = parseMemberFilters(query, program.mode);
  const page = parsePage(query);
  const mayShowContact = canSeeFullContact(access);
  const fullContact = fullContactAllowed(access, wantsFullContact(query));
  // Levels after the programme, which creates them on a first visit.
  const [tiers, result] = await Promise.all([
    listTiers(crm, access.merchantId),
    listMemberReport(crm, access.merchantId, filters, { scope: storeScope, page, pageSize: PAGE_SIZE }),
  ]);
  // A stamp card's ledger counts stamps and has no levels (#601 sweep).
  const stamps = program.mode === "stamps";
  const words = loyaltyWords(program.mode);
  const sortLabel = (key: MemberSort) => (key === "points" ? words.title : SORT_LABELS[key]);
  const sortKeys = (Object.keys(SORT_LABELS) as MemberSort[]).filter((key) => !(stamps && key === "tier"));
  const stores = [...storesInScope(storeNames.keys(), storeScope)].map((id) => ({ id, name: storeNames.get(id) ?? "" }));

  const crmBase = `/admin/m/${slug}/crm`;
  const base = `${crmBase}/reports`;
  const href = (next: MemberFilters, nextPage = 1) => {
    const p = memberFilterParams(next);
    if (fullContact) p.set("contact", "full");
    if (nextPage > 1) p.set("page", String(nextPage));
    const qs = p.toString();
    return qs ? `${base}?${qs}` : base;
  };
  const exportParams = memberFilterParams(filters);
  exportParams.set("report", "members");
  if (fullContact) exportParams.set("contact", "full");
  const moreOpen = Boolean(filters.joinedFrom || filters.joinedTo || filters.pointsMin !== undefined || filters.pointsMax !== undefined || filters.spendMin !== undefined || filters.spendMax !== undefined);
  const filtered = Boolean(filters.search || filters.tierId || filters.storeId || moreOpen);
  const now = new Date();

  /** A column header that sorts by its column; a second click flips the direction. */
  const sortHeader = (key: MemberSort, className?: string) => {
    const active = filters.sort === key;
    const dir = active ? (filters.dir === "asc" ? "desc" : "asc") : key === "name" ? "asc" : "desc";
    return (
      <th scope="col" className={className} aria-sort={active ? (filters.dir === "asc" ? "ascending" : "descending") : undefined}>
        <Link href={href({ ...filters, sort: key, dir })} className="crm-sort" data-active={active || undefined}>
          {sortLabel(key)}
          <span aria-hidden="true">{active ? (filters.dir === "asc" ? "↑" : "↓") : "↕"}</span>
        </Link>
      </th>
    );
  };

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Laporan pelanggan</h1>
          <p className="admin-muted">
            {formatNumber(result.total)} pelanggan{filtered ? " cocok dengan filter" : ""}. {!mayExport ? (fullContact ? "Kontak ditampilkan lengkap." : "Kontak disamarkan.") : fullContact ? "Kontak ditampilkan lengkap, juga di file CSV." : "Kontak disamarkan; di file CSV nama juga disingkat."}
            {storeScope && ` Hanya pelanggan yang pernah memesan di cabang yang Anda kelola. ${words.title}, belanja, dan kunjungan mereka dihitung dari semua cabang.`}
          </p>
        </div>
        {mayExport && <ExportLink href={`${base}/export?${exportParams.toString()}`} total={result.total} />}
      </header>


      {/* Keyed by the filters: a sort header or pager link re-renders this page without remounting it,
          and the fields would otherwise keep the values they had before. */}
      <form key={href(filters)} className="crm-card crm-report-filters crm-rise" style={{ "--i": 1 } as CSSProperties} action={base} aria-label="Filter laporan pelanggan">
        <div className="crm-toolbar">
          <label className="crm-search">
            Cari
            <input type="search" name="q" defaultValue={filters.search ?? ""} placeholder="Nama, nomor HP, atau email" maxLength={80} />
          </label>
          {!stamps && (
            <label>
              Level
              <select name="tier" defaultValue={filters.tierId ?? ""}>
                <option value="">Semua level</option>
                {tiers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {stores.length > 1 && (
            <label>
              Cabang pertama memesan
              <select name="store" defaultValue={filters.storeId ?? ""}>
                <option value="">Semua cabang</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Urutkan
            <select name="sort" defaultValue={filters.sort}>
              {sortKeys.map((key) => (
                <option key={key} value={key}>
                  {sortLabel(key)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Arah
            <select name="dir" defaultValue={filters.dir}>
              <option value="desc">Terbesar / terbaru dulu</option>
              <option value="asc">Terkecil / terlama dulu</option>
            </select>
          </label>
        </div>

        <details className="crm-details" open={moreOpen}>
          <summary>Filter lainnya: tanggal bergabung, {words.unit}, belanja</summary>
          <div className="crm-details-body crm-range-fields">
            <fieldset>
              <legend>Tanggal bergabung</legend>
              <div className="crm-range">
                <input type="date" name="joined_from" defaultValue={filters.joinedFrom ?? ""} aria-label="Bergabung dari tanggal" />
                <span aria-hidden="true">–</span>
                <input type="date" name="joined_to" defaultValue={filters.joinedTo ?? ""} aria-label="Bergabung sampai tanggal" />
              </div>
            </fieldset>
            <fieldset>
              <legend>Saldo {words.unit}</legend>
              <div className="crm-range">
                <input type="number" name="points_min" min={0} step={1} inputMode="numeric" defaultValue={filters.pointsMin ?? ""} placeholder="Min" aria-label={`${words.title} paling sedikit`} />
                <span aria-hidden="true">–</span>
                <input type="number" name="points_max" min={0} step={1} inputMode="numeric" defaultValue={filters.pointsMax ?? ""} placeholder="Maks" aria-label={`${words.title} paling banyak`} />
              </div>
            </fieldset>
            <fieldset>
              <legend>Total belanja (Rp)</legend>
              <div className="crm-range">
                <input type="number" name="spend_min" min={0} step={1000} inputMode="numeric" defaultValue={filters.spendMin ?? ""} placeholder="Min" aria-label="Total belanja paling sedikit, rupiah" />
                <span aria-hidden="true">–</span>
                <input type="number" name="spend_max" min={0} step={1000} inputMode="numeric" defaultValue={filters.spendMax ?? ""} placeholder="Maks" aria-label="Total belanja paling banyak, rupiah" />
              </div>
            </fieldset>
          </div>
        </details>

        <div className="crm-report-actions">
          <button type="submit" className="admin-button">
            Terapkan
          </button>
          {/* Back to the default view: no filters, default order, contact masked again. */}
          {(filtered || fullContact) && <Link href={base}>Hapus filter</Link>}
          {mayShowContact && (
            <label className="crm-check">
              <input type="checkbox" name="contact" value="full" defaultChecked={fullContact} />
              Tampilkan kontak lengkap
            </label>
          )}
        </div>
      </form>

      <section className="crm-card crm-rise" style={{ "--i": 2, padding: "6px 8px" } as CSSProperties} aria-label="Daftar pelanggan">
        {result.items.length === 0 ? (
          <div className="crm-empty">
            <strong>{filtered ? "Tidak ada pelanggan yang cocok" : "Belum ada pelanggan terdaftar"}</strong>
            <span>{filtered ? "Longgarkan filter, atau hapus filter untuk melihat semua pelanggan." : "Pelanggan muncul di sini setelah pesanan pertama dengan nomor HP atau email."}</span>
          </div>
        ) : (
          <div className="crm-table-scroll">
            <table className="crm-table">
              <thead>
                <tr>
                  {sortHeader("name")}
                  {!stamps && sortHeader("tier", "crm-hide-sm")}
                  {sortHeader("points", "crm-num")}
                  {sortHeader("spend", "crm-num")}
                  {sortHeader("visits", "crm-num crm-hide-sm")}
                  {sortHeader("last_visit", "crm-hide-sm")}
                </tr>
              </thead>
              <tbody>
                {result.items.map((m, i) => (
                  <tr key={m.id} className="crm-rise" style={{ "--i": Math.min(i, 12) } as CSSProperties}>
                    <td>
                      <Link href={`${crmBase}/customers/${m.id}`} className="crm-person">
                        <span className="crm-avatar" style={{ "--avatar": avatarColor(m.id) } as CSSProperties} aria-hidden="true">
                          {initials(m.name)}
                        </span>
                        <span>
                          <strong>{m.name ?? "Tanpa nama"}</strong>
                          <small className="crm-nowrap">{reportContact(m.phone, m.email, fullContact)}</small>
                        </span>
                      </Link>
                    </td>
                    {!stamps && (
                      <td className="crm-hide-sm">
                        {m.tierName && (
                          <span className="crm-chip" style={{ "--chip": m.tierColor ?? undefined } as CSSProperties}>
                            {m.tierName}
                          </span>
                        )}
                      </td>
                    )}
                    <td className="crm-num">
                      <Link href={`${crmBase}/reports/points?member=${m.id}${fullContact ? "&contact=full" : ""}`} aria-label={`${formatNumber(m.pointsBalance)} ${words.unit}, lihat ${words.history.toLowerCase()} ${m.name ?? "pelanggan ini"}`}>
                        {formatNumber(m.pointsBalance)}
                      </Link>
                    </td>
                    <td className="crm-num">{formatIdr(m.totalSpent)}</td>
                    <td className="crm-num crm-hide-sm">{formatNumber(m.visits)}</td>
                    <td className="crm-hide-sm">
                      <span title={formatAgo(m.lastVisitAt, now)}>{formatDate(m.lastVisitAt)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ReportPager page={result.page} total={result.total} pageSize={result.pageSize} link={(p) => href(filters, p)} />
    </>
  );
}
