import { BadgePercent, Plus } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { formatIdr } from "@/lib/ordering/cart";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listPromotions, promotionOptions, type PromotionStatus } from "@/server/promotions/admin";
import { accessibleStoreIds } from "@/server/stores/access";
import { setPromotionActiveAction } from "./actions";
import { CHANNEL_NAMES, KIND_LABELS, STATUS_LABELS, conditionText, scheduleText, valueText } from "./labels";

export const metadata = { title: "Promo · Servana Studio" };

const FILTERS: { value: "all" | Exclude<PromotionStatus, "off" | "no_store">; label: string }[] = [
  { value: "all", label: "Semua" },
  { value: "active", label: "Aktif" },
  { value: "scheduled", label: "Terjadwal" },
  { value: "ended", label: "Selesai" },
];

export default async function PromotionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ status?: string; dibuat?: string }>;
}) {
  const { merchant: slug } = await params;
  const { status: rawStatus, dibuat } = await searchParams;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "promotion.manage")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur promo {access.merchantName}.</p>;
  }
  const db = getDb();
  const [items, options, restricted] = await Promise.all([
    listPromotions(db, access.merchantId, new Date()),
    promotionOptions(db, access.merchantId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  const canEdit = !restricted;
  const filter = FILTERS.find((f) => f.value === rawStatus)?.value ?? "all";
  const shown = filter === "all" ? items : items.filter((item) => item.status === filter);
  const count = (value: (typeof FILTERS)[number]["value"]) => (value === "all" ? items.length : items.filter((i) => i.status === value).length);
  const dishName = (id: string) => options.dishes.find((d) => d.id === id)?.name ?? "dish yang sudah dihapus";
  const storeName = (id: string) => options.stores.find((s) => s.id === id)?.name ?? "toko yang sudah dihapus";
  const categoryName = (id: string) => options.categories.find((c) => c.id === id)?.name ?? "kategori yang sudah dihapus";
  const base = `/admin/m/${slug}/promotions`;

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Promo</p>
        <h1>Promo dan harga khusus</h1>
        <p>
          Promo dipakai otomatis di Servana Order saat syaratnya terpenuhi; tamu tidak perlu memasukkan kode. Satu porsi dapat satu promo dish, lalu
          satu diskon total belanja. Pajak dan service charge mengikuti dasar hitung di Pajak & biaya.
        </p>
        {hasPermission(access, "crm.read") && (
          <p>
            Mau potongan hanya untuk pelanggan tertentu? Pakai <Link href={`/admin/m/${slug}/crm/vouchers`}>Voucher</Link> di Pelanggan.
          </p>
        )}
      </header>

      <section className="studio-section" aria-labelledby="judul-promo">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <BadgePercent size={20} />
          </span>
          <div>
            <h2 id="judul-promo">Daftar promo</h2>
            <p>Aktif berarti hari ini masuk periode promo di minimal satu toko. Hari dan jam promo tetap berlaku.</p>
          </div>
          {canEdit && (
            <Link className="admin-button studio-promo-new" href={`${base}/new`}>
              <Plus size={16} aria-hidden="true" /> Buat promo
            </Link>
          )}
        </header>
        {dibuat && <p className="admin-saved" role="status">Promo dibuat.</p>}
        {!canEdit && <p className="admin-muted">Akun Anda hanya mengelola toko tertentu, jadi promo hanya bisa dilihat.</p>}

        <nav className="studio-chip-row" aria-label="Saring promo">
          {FILTERS.map((f) => (
            <Link
              key={f.value}
              className="studio-chip studio-chip-lg studio-promo-filter-chip"
              href={f.value === "all" ? base : `${base}?status=${f.value}`}
              aria-current={filter === f.value ? "page" : undefined}
              data-tone={filter === f.value ? "primary" : undefined}
            >
              {f.label} <span aria-label={`${count(f.value)} promo`}>{count(f.value)}</span>
            </Link>
          ))}
        </nav>

        {shown.length === 0 ? (
          <p className="studio-empty">
            {items.length === 0 ? "Belum ada promo. Buat yang pertama, misalnya diskon 10% untuk belanja minimal Rp100.000." : "Tidak ada promo di daftar ini."}
          </p>
        ) : (
          <ul className="studio-list studio-promo-list">
            {shown.map(({ rule, status, uses, discounted }) => {
              const targets = [...rule.targetCategoryIds.map(categoryName), ...rule.targetDishIds.map(dishName)];
              const conditions = conditionText(rule);
              return (
                <li key={rule.id} data-inactive={status === "off" || status === "ended" || status === "no_store" || status === "needs_code"}>
                  <div className="studio-promo-row">
                    <div>
                      <p className="studio-promo-title">
                        <strong>{rule.name}</strong>{" "}
                        <span className="studio-chip" data-tone={STATUS_LABELS[status].tone}>
                          {STATUS_LABELS[status].label}
                        </span>
                      </p>
                      <p className="studio-promo-meta">
                        <span className="studio-chip">{KIND_LABELS[rule.kind].label}</span>{" "}
                        <span className="studio-chip" data-tone="primary">
                          {valueText(rule, dishName)}
                        </span>
                      </p>
                      <p className="admin-muted">{scheduleText(rule)}</p>
                      <p className="admin-muted">
                        {rule.storeIds ? rule.storeIds.map(storeName).join(", ") : "Semua toko"} ·{" "}
                        {rule.channels ? rule.channels.map((c) => CHANNEL_NAMES[c] ?? c).join(", ") : "Semua cara pesan"}
                        {targets.length ? ` · ${targets.join(", ")}` : ""}
                      </p>
                      {conditions.length > 0 && <p className="admin-muted">{conditions.join(" · ")}</p>}
                    </div>
                    <dl className="studio-promo-usage">
                      <div>
                        <dt>Dipakai</dt>
                        <dd>
                          {uses.toLocaleString("id-ID")}
                          {rule.usageLimit !== null ? ` / ${rule.usageLimit.toLocaleString("id-ID")}` : ""} pesanan
                        </dd>
                      </div>
                      <div>
                        <dt>Total potongan</dt>
                        <dd>{formatIdr(discounted)}</dd>
                      </div>
                    </dl>
                  </div>
                  {canEdit && (
                    <div className="studio-inline-form studio-promo-actions">
                      <ActionForm action={setPromotionActiveAction.bind(null, slug)} className="studio-inline-form" announceSaved={false}>
                        <input type="hidden" name="promotionId" value={rule.id} />
                        <input type="hidden" name="isActive" value={rule.isActive ? "false" : "true"} />
                        <SubmitButton variant="quiet" aria-label={`${rule.isActive ? "Matikan" : "Aktifkan"} promo ${rule.name}`}>
                          {rule.isActive ? "Matikan promo" : "Aktifkan promo"}
                        </SubmitButton>
                      </ActionForm>
                      <Link className="admin-button admin-button-quiet" href={`${base}/${rule.id}`} aria-label={`Ubah promo ${rule.name}`}>
                        Ubah
                      </Link>
                    </div>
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
