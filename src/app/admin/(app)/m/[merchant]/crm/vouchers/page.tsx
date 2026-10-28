import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { ensureMerchantProgram, loadMenuIndex, loadStoreNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { listTiers, type Tier } from "@/server/crm/program";
import { listVoucherPrograms, type VoucherProgram } from "@/server/crm/vouchers";
import { saveVoucherProgramAction } from "../actions";
import { EmptyCard } from "../_ui/EmptyCard";
import { formatDate, formatIdr, formatNumber, formatPercent } from "../_ui/format";

export const metadata = { title: "Voucher · Servana Studio" };

const CHANNELS = [
  { value: "dine_in", label: "Makan di tempat" },
  { value: "takeaway", label: "Bawa pulang" },
  { value: "delivery", label: "Antar" },
];

const dateInput = (date: Date | null) =>
  date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : "";

function describe(p: Pick<VoucherProgram, "discountType" | "value" | "maxDiscount">, dishName?: string) {
  if (p.discountType === "percent") return `Diskon ${p.value}%${p.maxDiscount ? ` s.d. ${formatIdr(p.maxDiscount)}` : ""}`;
  if (p.discountType === "amount") return `Potongan ${formatIdr(p.value)}`;
  return `Gratis ${dishName ?? "menu"}`;
}

function VoucherForm({
  slug,
  program,
  stores,
  dishes,
  tiers,
  disabled,
  stamps,
}: {
  slug: string;
  program: VoucherProgram | null;
  stores: [string, string][];
  dishes: { id: string; name: string }[];
  tiers: Tier[];
  disabled: boolean;
  /** A stamp card has no points to trade and no levels: those fields keep their value, hidden (#601 sweep). */
  stamps: boolean;
}) {
  const p = program;
  return (
    <ActionForm action={saveVoucherProgramAction.bind(null, slug)} className="admin-form" resetOnSave={!p}>
      <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0 }} className="crm-grid">
        {p && <input type="hidden" name="id" value={p.id} />}
        <div className="crm-fields">
          <label>
            <span>Nama</span>
            <input name="name" defaultValue={p?.name ?? ""} maxLength={80} required placeholder="Contoh: Welcome Rp10.000" />
          </label>
          <label>
            <span>Jenis</span>
            <select name="discountType" defaultValue={p?.discountType ?? "amount"}>
              <option value="amount">Potongan rupiah</option>
              <option value="percent">Diskon persen</option>
              <option value="free_dish">Gratis satu menu</option>
            </select>
          </label>
          <label>
            <span>
              Nilai <small>Rp atau %</small>
            </span>
            <input name="value" inputMode="numeric" defaultValue={p && p.discountType !== "free_dish" ? p.value : ""} />
          </label>
          <label>
            <span>
              Maksimal diskon <small>untuk persen</small>
            </span>
            <input name="maxDiscount" inputMode="numeric" defaultValue={p?.maxDiscount ?? ""} />
          </label>
          <label>
            <span>
              Menu gratis <small>untuk gratis menu</small>
            </span>
            <select name="freeDishId" defaultValue={p?.freeDishId ?? ""}>
              <option value="">-</option>
              {dishes.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Minimal belanja (Rp)</span>
            <input name="minSpend" inputMode="numeric" defaultValue={p?.minSpend ?? 0} />
          </label>
          <label>
            <span>Berlaku (hari sejak diberikan)</span>
            <input name="validDays" inputMode="numeric" defaultValue={p?.validDays ?? 30} />
          </label>
          <label>
            <span>Mulai</span>
            <input type="date" name="startsAt" defaultValue={dateInput(p?.startsAt ?? null)} />
          </label>
          <label>
            <span>Berakhir</span>
            <input type="date" name="endsAt" defaultValue={dateInput(p?.endsAt ?? null)} />
          </label>
          <label>
            <span>
              Kode bersama <small>kosongkan untuk voucher pribadi</small>
            </span>
            <input name="sharedCode" defaultValue={p?.sharedCode ?? ""} maxLength={24} placeholder="BUKABARU" style={{ textTransform: "uppercase" }} />
          </label>
          <label>
            <span>
              Kuota total <small>kosong = tanpa batas</small>
            </span>
            <input name="usageLimit" inputMode="numeric" defaultValue={p?.usageLimit ?? ""} />
          </label>
          <label>
            <span>Maks. per pelanggan</span>
            <input name="perCustomerLimit" inputMode="numeric" defaultValue={p?.perCustomerLimit ?? 1} />
          </label>
          {stamps ? (
            <>
              <input type="hidden" name="pointsCost" value={p?.pointsCost ?? ""} />
              <input type="hidden" name="minTierRank" value={p?.minTierRank ?? 0} />
            </>
          ) : (
            <>
              <label>
                <span>
                  Tukar dengan poin <small>kosong = tidak bisa ditukar</small>
                </span>
                <input name="pointsCost" inputMode="numeric" defaultValue={p?.pointsCost ?? ""} />
              </label>
              <label>
                <span>Level minimal</span>
                <select name="minTierRank" defaultValue={p?.minTierRank ?? 0}>
                  {tiers.map((t) => (
                    <option key={t.id} value={t.rank}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
        {stores.length > 1 && (
          <fieldset className="crm-choices">
            <legend>Cabang (kosong = semua cabang)</legend>
            {stores.map(([id, name]) => (
              <label key={id}>
                <input type="checkbox" name="storeIds" value={id} defaultChecked={p?.storeIds?.includes(id)} /> {name}
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className="crm-choices">
          <legend>Cara pesan (kosong = semua)</legend>
          {CHANNELS.map((c) => (
            <label key={c.value}>
              <input type="checkbox" name="channels" value={c.value} defaultChecked={p?.channels?.includes(c.value)} /> {c.label}
            </label>
          ))}
        </fieldset>
        <label className="admin-check">
          <input type="checkbox" name="isActive" defaultChecked={p?.isActive ?? true} /> Aktif
        </label>
        {!disabled && <SubmitButton>{p ? "Simpan voucher" : "Buat voucher"}</SubmitButton>}
      </fieldset>
    </ActionForm>
  );
}

export default async function VouchersPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const [programs, tiers, menu, storeNames, loyalty] = await Promise.all([
    listVoucherPrograms(crm, access.merchantId, storeScope),
    listTiers(crm, access.merchantId),
    loadMenuIndex(getDb(), access.merchantId),
    loadStoreNames(getDb(), access.merchantId),
    ensureMerchantProgram(getDb(), access.merchantId),
  ]);
  const stamps = loyalty.mode === "stamps";
  // Voucher programmes are the merchant's; staff limited to some stores see the ones valid there.
  const canWrite = hasPermission(access, "crm.write") && !storeScope;
  const stores = [...storeNames.entries()];
  const dishName = new Map(menu.dishes.map((d) => [d.id, d.name]));

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Voucher</h1>
          <p className="admin-muted">
            {stamps ? "Voucher pribadi dibagikan lewat kirim promo atau pesan otomatis." : "Voucher pribadi dibagikan lewat kirim promo, pesan otomatis, atau ditukar poin."} Kode bersama
            bisa dipakai siapa saja sampai kuota habis.
          </p>
          {storeScope && (
            <p className="admin-muted">
              Akun Anda hanya mengelola cabang tertentu. Voucher diatur untuk semua cabang, jadi hanya bisa dilihat. Yang tampil hanya voucher yang
              berlaku di cabang Anda, dengan angka pemakaian dari cabang Anda.
            </p>
          )}
        </div>
      </header>

      {canWrite && (
        <details className="crm-details crm-new crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          <summary>+ Voucher baru</summary>
          <div className="crm-details-body">
            <VoucherForm slug={slug} program={null} stores={stores} dishes={menu.dishes} tiers={tiers} disabled={false} stamps={stamps} />
          </div>
        </details>
      )}

      {programs.length === 0 ? (
        <EmptyCard
          title="Belum ada voucher"
          invite={stamps ? "Buat voucher sambutan untuk pelanggan baru." : "Buat voucher sambutan untuk pelanggan baru, atau hadiah yang bisa ditukar poin."}
          canAct={canWrite}
          className="crm-rise"
        />
      ) : (
        programs.map((p, i) => (
          <details key={p.id} className="crm-details crm-rise" style={{ "--i": i + 2 } as CSSProperties}>
            <summary>
              <span className="crm-summary-main">
                <strong>{p.name}</strong>
                <span className="crm-summary-meta">
                  <span>{describe(p, p.freeDishId ? dishName.get(p.freeDishId) : undefined)}</span>
                  {p.sharedCode ? <code>{p.sharedCode}</code> : <span>pribadi</span>}
                  {!stamps && p.pointsCost !== null && <span className="crm-status" data-tone="accent">{formatNumber(p.pointsCost)} poin</span>}
                  {p.endsAt && <span>s.d. {formatDate(p.endsAt)}</span>}
                </span>
              </span>
              <span className="crm-summary-meta">
                <span>
                  {formatNumber(p.used)} dipakai{p.issued ? ` dari ${formatNumber(p.issued)} (${formatPercent(p.used / p.issued)})` : ""}
                  {p.usageLimit ? ` · kuota ${formatNumber(p.usageLimit)}` : ""}
                </span>
                <span>{formatIdr(p.discountTotal)} diskon</span>
                <span className="crm-status" data-tone={p.isActive ? "good" : ""}>
                  {p.isActive ? "Aktif" : "Nonaktif"}
                </span>
              </span>
            </summary>
            <div className="crm-details-body">
              <VoucherForm slug={slug} program={p} stores={stores} dishes={menu.dishes} tiers={tiers} disabled={!canWrite} stamps={stamps} />
            </div>
          </details>
        ))
      )}
    </>
  );
}
