import Link from "next/link";
import { Fragment, type CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { loadMenuIndex, loadStoreNames, ensureMerchantProgram } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { listTiers, type Tier } from "@/server/crm/program";
import { SEGMENT_PRESETS, countSegment, listSegments, sampleSegment, type SegmentRules, type SegmentSummary } from "@/server/crm/segments";
import { deleteSegmentAction, saveSegmentAction } from "../actions";
import { SOURCE_LABELS, formatAgo, formatDateTime, formatIdr, formatNumber } from "../_ui/format";

export const metadata = { title: "Kelompok pelanggan · Servana Studio" };

const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

/** The rules in plain words, for the segment list. */
function describeRules(rules: SegmentRules, tiers: Tier[], stores: Map<string, string>, dishes: Map<string, string>): string[] {
  const out: string[] = [];
  if (rules.orderedWithinDays !== undefined) out.push(`memesan dalam ${rules.orderedWithinDays} hari`);
  if (rules.inactiveForDays !== undefined) out.push(`tidak memesan ${rules.inactiveForDays} hari`);
  if (rules.minOrders !== undefined) out.push(`minimal ${rules.minOrders} pesanan`);
  if (rules.maxOrders !== undefined) out.push(`maksimal ${rules.maxOrders} pesanan`);
  if (rules.minSpent !== undefined) out.push(`belanja ≥ ${formatIdr(rules.minSpent)}`);
  if (rules.minPoints !== undefined) out.push(`poin ≥ ${formatNumber(rules.minPoints)}`);
  if (rules.joinedWithinDays !== undefined) out.push(`bergabung ${rules.joinedWithinDays} hari terakhir`);
  if (rules.birthdayMonth !== undefined) out.push(`ulang tahun ${MONTHS[rules.birthdayMonth - 1]}`);
  if (rules.birthdayThisMonth) out.push("ulang tahun bulan ini");
  if (rules.tierIds?.length) out.push(`level ${rules.tierIds.map((id) => tiers.find((t) => t.id === id)?.name ?? "?").join("/")}`);
  if (rules.storeIds?.length) out.push(`di ${rules.storeIds.map((id) => stores.get(id) ?? "?").join("/")}`);
  if (rules.sources?.length) out.push(`lewat ${rules.sources.map((s) => SOURCE_LABELS[s] ?? s).join("/")}`);
  if (rules.boughtDishIds?.length) out.push(`pernah beli ${rules.boughtDishIds.map((id) => dishes.get(id) ?? "?").join("/")}`);
  if (rules.consentChannel) out.push(`setuju promo ${rules.consentChannel === "whatsapp" ? "WhatsApp" : "email"}`);
  return out.length ? out : ["semua pelanggan aktif"];
}

function SegmentForm({
  slug,
  segment,
  tiers,
  stores,
  dishes,
  disabled,
  stamps,
}: {
  slug: string;
  segment: SegmentSummary | null;
  tiers: Tier[];
  stores: [string, string][];
  dishes: { id: string; name: string }[];
  disabled: boolean;
  /** A stamp card has no points balance and no levels: those rules keep their value, hidden (#601 sweep). */
  stamps: boolean;
}) {
  const r = segment?.rules ?? {};
  const num = (value: number | undefined) => (value === undefined ? "" : value);
  return (
    <ActionForm action={saveSegmentAction.bind(null, slug)} className="admin-form">
      <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0 }} className="crm-grid">
        {segment && <input type="hidden" name="id" value={segment.id} />}
        <div className="crm-fields">
          <label>
            <span>Nama kelompok</span>
            <input name="name" defaultValue={segment?.name ?? ""} maxLength={80} required />
          </label>
          <label>
            <span>Catatan</span>
            <input name="description" defaultValue={segment?.description ?? ""} maxLength={200} />
          </label>
        </div>
        <p className="crm-hint">Isi yang perlu saja. Pelanggan masuk kelompok kalau semua aturan yang diisi terpenuhi.</p>
        <div className="crm-fields">
          <label>
            <span>Pernah memesan dalam (hari)</span>
            <input name="orderedWithinDays" inputMode="numeric" defaultValue={num(r.orderedWithinDays)} />
          </label>
          <label>
            <span>Tidak memesan selama (hari)</span>
            <input name="inactiveForDays" inputMode="numeric" defaultValue={num(r.inactiveForDays)} />
          </label>
          <label>
            <span>Minimal jumlah pesanan</span>
            <input name="minOrders" inputMode="numeric" defaultValue={num(r.minOrders)} />
          </label>
          <label>
            <span>Maksimal jumlah pesanan</span>
            <input name="maxOrders" inputMode="numeric" defaultValue={num(r.maxOrders)} />
          </label>
          <label>
            <span>Minimal total belanja (Rp)</span>
            <input name="minSpent" inputMode="numeric" defaultValue={num(r.minSpent)} />
          </label>
          {stamps ? (
            <input type="hidden" name="minPoints" value={num(r.minPoints)} />
          ) : (
            <label>
              <span>Minimal poin</span>
              <input name="minPoints" inputMode="numeric" defaultValue={num(r.minPoints)} />
            </label>
          )}
          <label>
            <span>Bergabung dalam (hari)</span>
            <input name="joinedWithinDays" inputMode="numeric" defaultValue={num(r.joinedWithinDays)} />
          </label>
          <label>
            <span>Ulang tahun bulan</span>
            <select name="birthdayMonth" defaultValue={r.birthdayMonth ?? ""}>
              <option value="">-</option>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Setuju promo lewat</span>
            <select name="consentChannel" defaultValue={r.consentChannel ?? ""}>
              <option value="">-</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email</option>
            </select>
          </label>
          <label>
            <span>Pernah beli menu</span>
            <select name="boughtDishIds" defaultValue={r.boughtDishIds?.[0] ?? ""}>
              <option value="">-</option>
              {dishes.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {stamps ? (
          r.tierIds?.map((id) => <input key={id} type="hidden" name="tierIds" value={id} />)
        ) : (
          <fieldset className="crm-choices">
            <legend>Level</legend>
            {tiers.map((t) => (
              <label key={t.id}>
                <input type="checkbox" name="tierIds" value={t.id} defaultChecked={r.tierIds?.includes(t.id)} /> {t.name}
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className="crm-choices">
          <legend>Pernah memesan lewat</legend>
          {Object.entries(SOURCE_LABELS).map(([value, label]) => (
            <label key={value}>
              <input type="checkbox" name="sources" value={value} defaultChecked={r.sources?.includes(value)} /> {label}
            </label>
          ))}
        </fieldset>
        {stores.length > 1 && (
          <fieldset className="crm-choices">
            <legend>Pernah memesan di cabang</legend>
            {stores.map(([id, name]) => (
              <label key={id}>
                <input type="checkbox" name="storeIds" value={id} defaultChecked={r.storeIds?.includes(id)} /> {name}
              </label>
            ))}
          </fieldset>
        )}
        {!disabled && <SubmitButton>{segment ? "Simpan dan hitung ulang" : "Buat kelompok"}</SubmitButton>}
      </fieldset>
    </ActionForm>
  );
}

export default async function SegmentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ open?: string }>;
}) {
  const { merchant: slug } = await params;
  const { open } = await searchParams;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const [segments, tiers, menu, storeNames, loyalty] = await Promise.all([
    listSegments(crm, access.merchantId),
    listTiers(crm, access.merchantId),
    loadMenuIndex(getDb(), access.merchantId),
    loadStoreNames(getDb(), access.merchantId),
    ensureMerchantProgram(getDb(), access.merchantId),
  ]);
  const stamps = loyalty.mode === "stamps";
  // Segments are the merchant's; staff limited to some stores see them read-only, counted over
  // their own stores' customers.
  const canWrite = hasPermission(access, "crm.write") && !storeScope;
  const dishNames = new Map(menu.dishes.map((d) => [d.id, d.name]));
  const opened = segments.find((s) => s.id === open);
  const now = new Date();
  const sample = opened ? await sampleSegment(crm, access.merchantId, opened.rules, now, 8, storeScope) : [];
  const scopedCounts = storeScope
    ? new Map(await Promise.all(segments.map(async (s) => [s.id, await countSegment(crm, access.merchantId, s.rules, now, storeScope)] as const)))
    : null;
  const existingNames = new Set(segments.map((s) => s.name));
  const presets = SEGMENT_PRESETS.filter((p) => !existingNames.has(p.name));

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Kelompok pelanggan</h1>
          <p className="admin-muted">Pelanggan yang dikirimi promo. Isinya dihitung ulang setiap disimpan dan setiap promo dikirim.</p>
          {storeScope && (
            <p className="admin-muted">Akun Anda hanya mengelola cabang tertentu. Kelompok pelanggan berlaku untuk semua cabang, jadi hanya bisa dilihat, dan jumlahnya hanya pelanggan cabang Anda.</p>
          )}
        </div>
      </header>

      {canWrite && presets.length > 0 && (
        <section className="crm-card crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          <header>
            <h2>Mulai dari contoh</h2>
          </header>
          <div className="crm-grid crm-kpis">
            {presets.map((preset) => (
              <ActionForm key={preset.key} action={saveSegmentAction.bind(null, slug)} announceSaved={false}>
                <input type="hidden" name="name" value={preset.name} />
                <input type="hidden" name="description" value={preset.description} />
                {Object.entries(preset.rules).map(([key, value]) =>
                  Array.isArray(value) ? (
                    value.map((v) => <input key={`${key}-${v}`} type="hidden" name={key} value={v} />)
                  ) : (
                    <input key={key} type="hidden" name={key} value={String(value)} />
                  ),
                )}
                <div className="crm-card" data-lift style={{ boxShadow: "none", display: "grid", gap: 6 }}>
                  <strong>{preset.name}</strong>
                  <small className="admin-muted">{preset.description}</small>
                  <SubmitButton variant="quiet">Pakai</SubmitButton>
                </div>
              </ActionForm>
            ))}
          </div>
        </section>
      )}

      {canWrite && (
        <details className="crm-details crm-new crm-rise" style={{ "--i": 2, marginBottom: 12 } as CSSProperties}>
          <summary>+ Kelompok sendiri</summary>
          <div className="crm-details-body">
            <SegmentForm slug={slug} segment={null} tiers={tiers} stores={[...storeNames.entries()]} dishes={menu.dishes} disabled={false} stamps={stamps} />
          </div>
        </details>
      )}

      {segments.map((segment, i) => (
        <Fragment key={segment.id}>
        <details className="crm-details crm-rise" open={segment.id === open} style={{ "--i": i + 3 } as CSSProperties}>
          <summary>
            <span className="crm-summary-main">
              <strong>{segment.name}</strong>
              <span className="crm-summary-meta">{describeRules(segment.rules, tiers, storeNames, dishNames).join(" · ")}</span>
            </span>
            <span className="crm-summary-meta">
              <strong style={{ color: "var(--crm-ink)", fontSize: "1.1rem" }}>{formatNumber(scopedCounts?.get(segment.id) ?? segment.memberCount)}</strong>{" "}
              {scopedCounts ? "pelanggan di cabang Anda" : "pelanggan"}
              {!scopedCounts && <span>· dihitung {formatDateTime(segment.refreshedAt)}</span>}
            </span>
          </summary>
          <div className="crm-details-body">
            {segment.id === open && (
              <div style={{ margin: "12px 0" }}>
                <h3 style={{ margin: "0 0 8px" }}>Contoh anggota</h3>
                {sample.length === 0 ? (
                  <p className="admin-muted">Belum ada pelanggan yang cocok.</p>
                ) : (
                  <ul className="crm-timeline">
                    {sample.map((c, j) => (
                      <li key={c.id} style={{ "--i": j } as CSSProperties}>
                        <span className="crm-timeline-dot" />
                        <Link href={`/admin/m/${slug}/crm/customers/${c.id}`}>{c.name ?? "Tanpa nama"}</Link>
                        <span className="admin-muted">
                          {c.orderCount} pesanan · {formatIdr(c.totalSpent)} · {formatAgo(c.lastOrderAt, now)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <SegmentForm slug={slug} segment={segment} tiers={tiers} stores={[...storeNames.entries()]} dishes={menu.dishes} disabled={!canWrite} stamps={stamps} />
            {canWrite && (
              <ActionForm action={deleteSegmentAction.bind(null, slug)} confirm={`Hapus kelompok "${segment.name}"?`} announceSaved={false}>
                <input type="hidden" name="id" value={segment.id} />
                <SubmitButton variant="danger">Hapus kelompok</SubmitButton>
              </ActionForm>
            )}
          </div>
        </details>
        {/* Beside the details, not in its summary (a focusable descendant of the toggle, #628) and not in its closed body. */}
        {segment.id !== open && (
          <p className="crm-segment-sample-link">
            <Link href={`?open=${segment.id}`}>Lihat contoh {segment.name}</Link>
          </p>
        )}
        </Fragment>
      ))}
    </>
  );
}
