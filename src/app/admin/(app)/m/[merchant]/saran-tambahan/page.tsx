import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { loadMenuIndex, type MenuIndex } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { listOfferRules, recommendationPerformance, topPairs, type OfferRule } from "@/server/crm/recommendations";
import { deleteOfferRuleAction, saveOfferRuleAction, toggleOfferRuleAction } from "@/app/admin/(app)/m/[merchant]/crm/actions";
import { CountUp } from "@/app/admin/(app)/m/[merchant]/crm/_ui/CountUp";
import { SOURCE_LABELS, formatIdr, formatNumber, formatPercent } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";

export const metadata = { title: "Saran tambahan · Servana Studio" };

const PERIOD_DAYS = 30;
const periodStart = () => new Date(new Date().getTime() - PERIOD_DAYS * 86_400_000);
const OFFER_TYPES = [
  { value: "cross_sell", label: "Tawarkan menu lain" },
  { value: "add_on", label: "Tambahan kecil" },
  { value: "bundle", label: "Paket hemat" },
  { value: "upsize", label: "Naik ukuran" },
];
const PLACEMENTS = [
  { value: "dish", label: "Halaman menu" },
  { value: "cart", label: "Keranjang" },
  { value: "checkout", label: "Sebelum bayar" },
  { value: "kiosk_upsell", label: "Layar kiosk" },
];
const RECO = [
  { key: "rule", label: "Saran Anda", note: "saran yang Anda buat di bawah" },
  { key: "habit", label: "Kebiasaan pelanggan", note: "menu yang sering dipesan atau dilihat pelanggan itu" },
  { key: "pairing", label: "Sering dibeli bareng", note: "dihitung dari keranjang 180 hari terakhir" },
  { key: "popular", label: "Paling laris", note: "30 hari terakhir di cabang itu" },
] as const;

function RuleForm({ slug, rule, menu }: { slug: string; rule: OfferRule | null; menu: MenuIndex }) {
  const trigger = rule?.triggerDishId ? `dish:${rule.triggerDishId}` : rule?.triggerCategoryId ? `category:${rule.triggerCategoryId}` : "any";
  const withOptions = new Map<string, MenuIndex["options"]>();
  for (const option of menu.options) withOptions.set(option.dishId, [...(withOptions.get(option.dishId) ?? []), option]);
  const dishName = new Map(menu.dishes.map((d) => [d.id, d.name]));
  return (
    <ActionForm action={saveOfferRuleAction.bind(null, slug)} className="admin-form" resetOnSave={!rule}>
      {rule && <input type="hidden" name="id" value={rule.id} />}
      <div className="crm-fields">
        <label>
          <span>Nama saran</span>
          <input name="name" defaultValue={rule?.name ?? ""} maxLength={80} required placeholder="Contoh: Kopi + croissant" />
        </label>
        <label>
          <span>Jenis</span>
          <select name="offerType" defaultValue={rule?.offerType ?? "cross_sell"}>
            {OFFER_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Muncul saat keranjang berisi</span>
          <select name="trigger" defaultValue={trigger}>
            <option value="any">Apa saja</option>
            <optgroup label="Kategori">
              {menu.categories.map((c) => (
                <option key={c.id} value={`category:${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Menu">
              {menu.dishes.map((d) => (
                <option key={d.id} value={`dish:${d.id}`}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label>
          <span>
            Menu yang ditawarkan <small>bukan untuk upsize</small>
          </span>
          <select name="offerDishId" defaultValue={rule?.offerDishId ?? ""}>
            <option value="">-</option>
            {menu.dishes.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>
            Ukuran/pilihan tujuan <small>untuk upsize</small>
          </span>
          <select name="offerOptionId" defaultValue={rule?.offerOptionId ?? ""}>
            <option value="">-</option>
            {[...withOptions.entries()].map(([dishId, options]) => (
              <optgroup key={dishId} label={dishName.get(dishId) ?? "Menu"}>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.groupName}: {o.name}
                    {o.priceDelta ? ` (+${formatIdr(o.priceDelta)})` : ""}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label>
          <span>Judul yang dilihat tamu</span>
          <input name="headline" defaultValue={rule?.headline ?? ""} maxLength={80} required placeholder="Pas banget sama kopinya" />
        </label>
        <label>
          <span>
            Harga spesial (Rp) <small>opsional</small>
          </span>
          <input name="specialPrice" inputMode="numeric" defaultValue={rule?.specialPrice ?? ""} />
        </label>
        <label>
          <span>Minimal isi keranjang (Rp)</span>
          <input name="minCartTotal" inputMode="numeric" defaultValue={rule?.minCartTotal ?? 0} />
        </label>
        <label>
          <span>
            Prioritas <small>lebih besar tampil lebih dulu</small>
          </span>
          <input name="priority" inputMode="numeric" defaultValue={rule?.priority ?? 0} />
        </label>
      </div>
      <fieldset className="crm-choices">
        <legend>Tampil di</legend>
        {PLACEMENTS.map((p) => (
          <label key={p.value}>
            <input type="checkbox" name="placements" value={p.value} defaultChecked={rule ? rule.placements.includes(p.value as never) : p.value === "cart"} /> {p.label}
          </label>
        ))}
      </fieldset>
      <fieldset className="crm-choices">
        <legend>Untuk pesanan lewat (kosong = semua)</legend>
        {Object.entries(SOURCE_LABELS).map(([value, label]) => (
          <label key={value}>
            <input type="checkbox" name="sources" value={value} defaultChecked={rule?.sources?.includes(value as never)} /> {label}
          </label>
        ))}
      </fieldset>
      <label className="admin-check">
        <input type="checkbox" name="isActive" defaultChecked={rule?.isActive ?? true} /> Aktif
      </label>
      <SubmitButton>{rule ? "Simpan saran" : "Buat saran"}</SubmitButton>
    </ActionForm>
  );
}

export default async function SuggestionsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const since = periodStart();
  const [performance, rules, pairs, menu] = await Promise.all([
    recommendationPerformance(crm, access.merchantId, since, storeScope),
    listOfferRules(crm, access.merchantId, since, storeScope),
    topPairs(crm, access.merchantId, 8),
    loadMenuIndex(getDb(), access.merchantId),
  ]);
  // Offer rules show at every store, so staff limited to some stores only view them; the numbers
  // are from their stores.
  const canWrite = hasPermission(access, "crm.write") && !storeScope;
  const dishName = new Map(menu.dishes.map((d) => [d.id, d.name]));
  const categoryName = new Map(menu.categories.map((c) => [c.id, c.name]));
  const totalRevenue = performance.reduce((s, p) => s + p.revenue, 0);
  // Guest pages do not show suggestions yet, so there is nothing to measure; the numbers come back
  // once a suggestion has been shown to a guest (spec #400 §6, Saran tambahan).
  const shownToGuests = performance.some((p) => p.shown > 0);

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Saran tambahan</h1>
          <p className="admin-muted">Tawarkan menu lain saat tamu memesan, misalnya croissant saat ada kopi di keranjang.</p>
          {storeScope && (
            <p className="admin-muted">Akun Anda hanya mengelola cabang tertentu. Saran berlaku untuk semua cabang, jadi hanya bisa dilihat.</p>
          )}
        </div>
      </header>

      {!shownToGuests && (
        <p className="crm-hint crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          Saran belum tampil ke tamu. Anda sudah bisa menyiapkannya; angka hasilnya muncul di sini setelah saran tampil di halaman tamu.
        </p>
      )}

      {shownToGuests && (
        <>
          <div className="crm-grid crm-kpis">
            {RECO.map((r, i) => {
              const p = performance.find((x) => x.source === r.key)!;
              return (
                <article key={r.key} className="crm-card crm-kpi crm-rise" style={{ "--i": i + 1 } as CSSProperties}>
                  <span className="crm-kpi-label">{r.label}</span>
                  <span className="crm-kpi-value">
                    <CountUp value={p.revenue} format="rupiah" />
                  </span>
                  <span className="crm-kpi-note">
                    {formatNumber(p.shown)} tampil · {formatPercent(p.purchaseRate, 1)} dibeli
                  </span>
                  <span className="crm-kpi-note">{r.note}</span>
                </article>
              );
            })}
          </div>
          <p className="admin-muted crm-rise" style={{ "--i": 5, marginTop: 12 } as CSSProperties}>
            Tambahan omzet {PERIOD_DAYS} hari terakhir dari saran yang dibeli: {formatIdr(totalRevenue)}.
          </p>
        </>
      )}

      <section className="crm-section crm-rise" style={{ "--i": 6 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>Saran Anda</h2>
        </header>
        {canWrite && (
          <details className="crm-details crm-new" style={{ marginBottom: 10 }}>
            <summary>+ Saran baru</summary>
            <div className="crm-details-body">
              <RuleForm slug={slug} rule={null} menu={menu} />
            </div>
          </details>
        )}
        {rules.length === 0 && (
          <div className="crm-card crm-empty">
            <strong>Belum ada saran</strong>
            <span>Contoh: tawarkan croissant saat ada kopi di keranjang, atau naik ke ukuran besar di kiosk.</span>
          </div>
        )}
        {rules.map((rule, i) => {
          const triggerLabel = rule.triggerDishId
            ? dishName.get(rule.triggerDishId)
            : rule.triggerCategoryId
              ? `kategori ${categoryName.get(rule.triggerCategoryId)}`
              : "keranjang apa saja";
          return (
            <details key={rule.id} className="crm-details crm-rise" style={{ "--i": i } as CSSProperties}>
              <summary>
                <span className="crm-summary-main">
                  <strong>{rule.name}</strong>
                  <span className="crm-summary-meta">
                    {triggerLabel} → {dishName.get(rule.offerDishId) ?? "menu"} · “{rule.headline}”
                  </span>
                </span>
                <span className="crm-summary-meta">
                  {shownToGuests && (
                    <span>
                      {formatNumber(rule.stats.shown)} tampil · {formatNumber(rule.stats.purchased)} dibeli · {formatIdr(rule.stats.revenue)}
                    </span>
                  )}
                  <span className="crm-status" data-tone={rule.isActive ? "good" : ""}>
                    {rule.isActive ? "Aktif" : "Mati"}
                  </span>
                </span>
              </summary>
              <div className="crm-details-body">
                {canWrite ? (
                  <>
                    <RuleForm slug={slug} rule={rule} menu={menu} />
                    <div className="crm-toolbar">
                      <ActionForm action={toggleOfferRuleAction.bind(null, slug)} announceSaved={false}>
                        <input type="hidden" name="id" value={rule.id} />
                        <input type="hidden" name="active" value={rule.isActive ? "false" : "true"} />
                        <SubmitButton variant="quiet">{rule.isActive ? "Matikan" : "Nyalakan"}</SubmitButton>
                      </ActionForm>
                      <ActionForm action={deleteOfferRuleAction.bind(null, slug)} confirm={`Hapus saran "${rule.name}"?`} announceSaved={false}>
                        <input type="hidden" name="id" value={rule.id} />
                        <SubmitButton variant="danger">Hapus</SubmitButton>
                      </ActionForm>
                    </div>
                  </>
                ) : (
                  <p className="admin-muted">Anda hanya bisa melihat saran ini.</p>
                )}
              </div>
            </details>
          );
        })}
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 7 } as CSSProperties}>
        <header>
          <h2>Sering dibeli bareng</h2>
          <span className="admin-muted">bahan untuk saran paket{storeScope ? ", dari pesanan semua cabang" : ""}</span>
        </header>
        {pairs.length === 0 ? (
          <p className="admin-muted">Muncul setelah ada cukup pesanan dengan lebih dari satu menu. Dihitung ulang tiap malam.</p>
        ) : (
          <div className="crm-table-scroll" role="region" aria-label="Pasangan menu yang sering dipesan bersama, geser ke samping" tabIndex={0}>
          <table className="crm-table">
            <thead>
              <tr>
                <th scope="col">Pasangan</th>
                <th scope="col" className="crm-num">
                  Dipesan bersama
                </th>
                <th scope="col" className="crm-num">
                  Kemungkinan
                </th>
              </tr>
            </thead>
            <tbody>
              {pairs.map((p, i) => (
                <tr key={`${p.dishId}-${p.relatedDishId}`} className="crm-rise" style={{ "--i": i } as CSSProperties}>
                  <td>
                    {p.dishName} + {p.relatedName}
                  </td>
                  <td className="crm-num">{formatNumber(p.pairCount)}</td>
                  <td className="crm-num">{formatPercent(p.confidence)} · {p.lift.toFixed(1)}x lebih sering</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>
    </>
  );
}
