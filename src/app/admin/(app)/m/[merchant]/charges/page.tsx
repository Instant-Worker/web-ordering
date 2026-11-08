import { ArrowDown, ArrowUp, Calculator, Plus, Receipt, Store } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { formatIdr } from "@/lib/ordering/cart";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getTotalRounding, listChargeRules, type ChargeRule } from "@/server/charges/rules";
import { computeOrderTotals, selectChargeRules, type TotalRounding } from "@/server/pricing/order-pricing";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import {
  createChargeAction,
  deleteChargeAction,
  moveChargeAction,
  saveRoundingAction,
  saveStoreChargeAction,
  updateChargeAction,
} from "./actions";

export const metadata = { title: "Pajak & biaya · Servana Studio" };

const TYPE_NAMES: Record<string, string> = { tax: "Pajak", service: "Biaya layanan", packaging: "Kemasan", custom: "Lainnya" };
const BASE_NAMES: Record<string, { label: string; help: string }> = {
  subtotal: { label: "Subtotal", help: "Harga item sebelum diskon" },
  after_discount: { label: "Setelah diskon", help: "Subtotal dikurangi diskon" },
  running_total: { label: "Total berjalan", help: "Setelah diskon ditambah biaya di atasnya (praktik umum untuk PB1)" },
};
const ROUNDING_NAMES: Record<string, string> = { round: "Terdekat", floor: "Ke bawah", ceil: "Ke atas" };
const TOTAL_ROUNDING: [string, string][] = [
  ["none", "Tanpa pembulatan"],
  ["nearest_100", "Ke Rp100 terdekat"],
  ["down_100", "Ke bawah Rp100"],
  ["up_100", "Ke atas Rp100"],
];

function amountText(rule: Pick<ChargeRule, "rate" | "fixedAmount">): string {
  return rule.rate !== null ? `${rule.rate.replace(".", ",")}%` : formatIdr(rule.fixedAmount ?? 0);
}

function channelText(channels: string[] | null): string {
  if (!channels) return "Semua cara pesan";
  return channels.map((c) => (c === "dine_in" ? "Makan di tempat" : "Bawa pulang")).join(", ");
}

const SAMPLE_SUBTOTAL = 100_000;

/** A Rp100.000 order on one channel, priced by the same code checkout and Counter use. */
function Sample({ rules, storeId, channel, rounding }: { rules: ChargeRule[]; storeId: string; channel: "dine_in" | "takeaway"; rounding: TotalRounding }) {
  const totals = computeOrderTotals({
    lines: [{ lineTotal: SAMPLE_SUBTOTAL, taxCategoryId: null }],
    discount: 0,
    rounding,
    rules: selectChargeRules(rules, storeId, channel).map((rule) => ({
      ruleId: rule.id,
      type: rule.type,
      code: rule.code,
      name: rule.name,
      sequence: rule.sequence,
      base: rule.base,
      rate: rule.rate,
      fixedAmount: rule.fixedAmount,
      isInclusive: rule.isInclusive,
      exemptTaxCategoryIds: null,
      rounding: rule.rounding,
    })),
  });
  return (
    <figure className="studio-receipt">
      <figcaption>{channel === "dine_in" ? "Makan di tempat" : "Bawa pulang"}</figcaption>
      <dl>
        <div>
          <dt>Subtotal</dt>
          <dd>{formatIdr(totals.subtotal)}</dd>
        </div>
        {totals.charges.map((charge) => (
          <div key={charge.code} data-inclusive={charge.isInclusive}>
            <dt>
              {charge.name}
              {charge.isInclusive ? " (termasuk)" : ""}
            </dt>
            <dd>{formatIdr(charge.amount)}</dd>
          </div>
        ))}
        {totals.roundingAmount !== 0 && (
          <div>
            <dt>{totals.roundingAmount < 0 ? "Pembulatan ke bawah" : "Pembulatan ke atas"}</dt>
            <dd>{totals.roundingAmount < 0 ? `−${formatIdr(-totals.roundingAmount)}` : `+${formatIdr(totals.roundingAmount)}`}</dd>
          </div>
        )}
        <div data-total="true">
          <dt>Total</dt>
          <dd>{formatIdr(totals.grandTotal)}</dd>
        </div>
      </dl>
    </figure>
  );
}

/** The fields of a rule, for adding one or editing a merchant rule. */
function RuleFields({ rule }: { rule?: ChargeRule }) {
  const kind = rule?.fixedAmount !== null && rule?.fixedAmount !== undefined ? "fixed" : "rate";
  return (
    <>
      <label>
        Nama di struk
        <input name="name" required maxLength={60} defaultValue={rule?.name} placeholder="PB1" />
      </label>
      {!rule && (
        <label>
          Kode
          <input name="code" required maxLength={24} pattern="[a-z0-9_]{1,24}" placeholder="pb1" />
          <small className="admin-muted">Huruf kecil tanpa spasi. Tidak bisa diubah nanti.</small>
        </label>
      )}
      <label>
        Jenis
        <select name="type" defaultValue={rule?.type ?? "tax"}>
          {Object.entries(TYPE_NAMES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="studio-amount">
        <legend>Besar biaya</legend>
        <div className="studio-segments">
          <label>
            <input type="radio" name="amountKind" value="rate" defaultChecked={kind === "rate"} />
            <span>Persen</span>
          </label>
          <label>
            <input type="radio" name="amountKind" value="fixed" defaultChecked={kind === "fixed"} />
            <span>Nominal</span>
          </label>
        </div>
        <input
          name="amount"
          aria-label="Besar biaya"
          inputMode="decimal"
          required
          defaultValue={rule ? (rule.rate ?? String(rule.fixedAmount ?? "")).replace(".", ",") : ""}
          placeholder="10"
        />
      </fieldset>
      <label>
        Dihitung dari
        <select name="base" defaultValue={rule?.base ?? "after_discount"}>
          {Object.entries(BASE_NAMES).map(([value, { label, help }]) => (
            <option key={value} value={value}>
              {label}: {help}
            </option>
          ))}
        </select>
        <small className="admin-muted">Untuk PB1, pilih Total berjalan dan taruh aturannya di bawah biaya layanan. Konfirmasi ke konsultan pajak atau Pemda Anda.</small>
      </label>
      <label>
        Pembulatan biaya
        <select name="rounding" defaultValue={rule?.rounding ?? "round"}>
          {Object.entries(ROUNDING_NAMES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>Berlaku untuk</legend>
        {[
          ["dine_in", "Makan di tempat"],
          ["takeaway", "Bawa pulang"],
        ].map(([value, label]) => (
          <label key={value} className="studio-check-chip">
            <input type="checkbox" name="channels" value={value} defaultChecked={!rule?.channels || rule.channels.includes(value as never)} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <label className="studio-switch">
        <input type="checkbox" name="isInclusive" defaultChecked={rule?.isInclusive} />
        <span className="studio-switch-track" aria-hidden="true" />
        Sudah termasuk dalam harga menu (khusus pajak)
      </label>
      {rule && (
        <label className="studio-switch">
          <input type="checkbox" name="isActive" defaultChecked={rule.isActive} />
          <span className="studio-switch-track" aria-hidden="true" />
          Aktif
        </label>
      )}
    </>
  );
}

export default async function ChargesPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "charge.config")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur pajak dan biaya {access.merchantName}.</p>;
  }
  const db = getDb();
  const [rules, rounding, stores, restricted] = await Promise.all([
    listChargeRules(db, access.merchantId),
    getTotalRounding(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  const canEditAll = !restricted;
  const merchantRules = rules.filter((r) => r.storeId === null);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Pajak & biaya</p>
        <h1>Pajak, biaya layanan dan biaya lain</h1>
        <p>Biaya dihitung dari atas ke bawah, lalu total dibulatkan. Urutan ini yang dipakai checkout tamu dan kasir.</p>
      </header>

      <section className="studio-section" aria-labelledby="judul-urutan">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Calculator size={20} /></span>
          <div>
            <h2 id="judul-urutan">Urutan hitung</h2>
            <p>Contoh pesanan Rp100.000 dengan pengaturan semua toko. Setiap biaya memakai dasar hitungnya sendiri; total berjalan sudah memuat biaya di atasnya.</p>
          </div>
        </header>
        <div className="studio-receipts" aria-label="Contoh pesanan Rp100.000">
          <Sample rules={rules} storeId="" channel="dine_in" rounding={rounding.merchant} />
          <Sample rules={rules} storeId="" channel="takeaway" rounding={rounding.merchant} />
        </div>
        <ol className="studio-flow" aria-label="Urutan hitung">
          <li><span>Subtotal</span></li>
          <li><span>Diskon</span></li>
          {merchantRules.map((rule) => (
            <li key={rule.id} data-inactive={!rule.isActive}>
              <span>
                {rule.name} <strong>{amountText(rule)}</strong>
              </span>
            </li>
          ))}
          <li><span>Pembulatan</span></li>
          <li data-final="true"><span>Total</span></li>
        </ol>
      </section>

      <section className="studio-section" aria-labelledby="judul-biaya">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Receipt size={20} /></span>
          <div>
            <h2 id="judul-biaya">Biaya untuk semua toko</h2>
            <p>Contoh: PB1 10% dari setelah diskon, biaya layanan 5% dari subtotal, kantong Rp2.000 untuk bawa pulang.</p>
            {!canEditAll && (
              <p className="admin-muted">
                Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah biaya untuk semua toko. Ubah biaya toko Anda di bagian Beda per toko.
              </p>
            )}
          </div>
        </header>
        {merchantRules.length === 0 ? (
          <p className="studio-empty">Belum ada pajak atau biaya. Harga menu adalah harga akhir.</p>
        ) : (
          <ol className="studio-list studio-rules">
            {merchantRules.map((rule, index) => (
              <li key={rule.id} data-inactive={!rule.isActive}>
                <div className="studio-rule-summary">
                  <span className="studio-rule-step" aria-hidden="true">{index + 1}</span>
                  <div>
                    <strong>{rule.name}</strong> <span className="studio-chip" data-tone="primary">{amountText(rule)}</span>{" "}
                    <span className="studio-chip">{TYPE_NAMES[rule.type]}</span>
                    {rule.isInclusive && <span className="studio-chip" data-tone="accent">Termasuk harga</span>}
                    {!rule.isActive && <span className="studio-chip" data-tone="warning">Nonaktif</span>}
                    <p className="admin-muted">
                      Dari {BASE_NAMES[rule.base].label.toLowerCase()} · {channelText(rule.channels)} · dibulatkan {ROUNDING_NAMES[rule.rounding].toLowerCase()} · kode {rule.code}
                    </p>
                  </div>
                  {canEditAll && (
                    <span className="studio-order-buttons">
                      <ActionForm action={moveChargeAction.bind(null, slug)} announceSaved={false} className="studio-inline-form">
                        <input type="hidden" name="ruleId" value={rule.id} />
                        <SubmitButton variant="quiet" name="direction" value="up" aria-label={`Hitung ${rule.name} lebih awal`}>
                          <ArrowUp size={16} aria-hidden="true" />
                        </SubmitButton>
                        <SubmitButton variant="quiet" name="direction" value="down" aria-label={`Hitung ${rule.name} lebih akhir`}>
                          <ArrowDown size={16} aria-hidden="true" />
                        </SubmitButton>
                      </ActionForm>
                    </span>
                  )}
                </div>
                {canEditAll && (
                  <details className="studio-rule-edit">
                    <summary>Ubah</summary>
                    <ActionForm action={updateChargeAction.bind(null, slug)} className="admin-form studio-form-grid" aria-label={`Ubah ${rule.name}`}>
                      <input type="hidden" name="ruleId" value={rule.id} />
                      <RuleFields rule={rule} />
                      <div className="studio-form-actions">
                        <SubmitButton>Simpan {rule.name}</SubmitButton>
                      </div>
                    </ActionForm>
                    <ActionForm
                      action={deleteChargeAction.bind(null, slug)}
                      confirm={`Hapus ${rule.name} dari semua toko?`}
                      className="studio-inline-form"
                      announceSaved={false}
                    >
                      <input type="hidden" name="ruleId" value={rule.id} />
                      <SubmitButton variant="danger">Hapus {rule.name}</SubmitButton>
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ol>
        )}
        {canEditAll && (
          <details className="studio-add">
            <summary>
              <Plus size={16} aria-hidden="true" /> Tambah biaya
            </summary>
            <ActionForm action={createChargeAction.bind(null, slug)} className="admin-form studio-form-grid" resetOnSave aria-label="Tambah biaya">
              <RuleFields />
              <div className="studio-form-actions">
                <SubmitButton>Tambah biaya</SubmitButton>
              </div>
            </ActionForm>
          </details>
        )}
      </section>

      <section className="studio-section" aria-labelledby="judul-bulat">
        <header>
          <span className="studio-icon-tile" aria-hidden="true"><Calculator size={20} /></span>
          <div>
            <h2 id="judul-bulat">Pembulatan total</h2>
            <p>Dipakai setelah semua biaya, supaya total mudah dibayar tunai.</p>
          </div>
        </header>
        <ActionForm action={saveRoundingAction.bind(null, slug)} className="admin-form studio-inline-form" aria-label="Pembulatan semua toko">
          <div className="studio-segments" role="radiogroup" aria-label="Pembulatan semua toko">
            {TOTAL_ROUNDING.map(([value, label]) => (
              <label key={value}>
                <input type="radio" name="mode" value={value} defaultChecked={rounding.merchant === value} disabled={!canEditAll} />
                <span>{label}</span>
              </label>
            ))}
          </div>
          {canEditAll && <SubmitButton variant="quiet">Simpan</SubmitButton>}
        </ActionForm>
      </section>

      {merchantRules.length > 0 && (
        <section className="studio-section" aria-labelledby="judul-toko">
          <header>
            <span className="studio-icon-tile" aria-hidden="true"><Store size={20} /></span>
            <div>
              <h2 id="judul-toko">Beda per toko</h2>
              <p>Misalnya PB1 11% di kota lain, atau biaya layanan dimatikan di satu toko.</p>
            </div>
          </header>
          <div className="studio-pay-stores">
            {stores
              .filter((s) => s.isActive)
              .map((store) => {
                const own = new Map(rules.filter((r) => r.storeId === store.id).map((r) => [r.code, r]));
                const storeRounding = rounding.stores.get(store.id);
                return (
                  <details key={store.id} className="studio-pay-store-card studio-store-charges">
                    <summary>
                      <strong>{store.name}</strong>
                      <span className="admin-muted">
                        {own.size || storeRounding ? `${own.size + (storeRounding ? 1 : 0)} berbeda` : "Ikut semua toko"}
                      </span>
                    </summary>
                    {merchantRules.map((rule) => {
                      const override = own.get(rule.code);
                      const shown = override ?? rule;
                      return (
                        <ActionForm
                          key={rule.code}
                          action={saveStoreChargeAction.bind(null, slug)}
                          className="admin-form studio-store-charge"
                          aria-label={`${rule.name} di ${store.name}`}
                        >
                          <input type="hidden" name="storeId" value={store.id} />
                          <input type="hidden" name="code" value={rule.code} />
                          <input type="hidden" name="name" value={rule.name} />
                          <input type="hidden" name="amountKind" value={rule.rate !== null ? "rate" : "fixed"} />
                          <input type="hidden" name="rounding" value={shown.rounding} />
                          {shown.isInclusive && <input type="hidden" name="isInclusive" value="on" />}
                          <div className="studio-store-charge-row" data-overridden={Boolean(override)}>
                            <strong>{rule.name}</strong>
                            <label className="studio-switch">
                              <input type="checkbox" name="isActive" defaultChecked={shown.isActive} />
                              <span className="studio-switch-track" aria-hidden="true" />
                              <span className="admin-visually-hidden">{rule.name} aktif di {store.name}</span>
                            </label>
                            <span className="studio-input-unit">
                              <input
                                name="amount"
                                aria-label={`Besar ${rule.name} di ${store.name}`}
                                inputMode="decimal"
                                defaultValue={(shown.rate ?? String(shown.fixedAmount ?? "")).replace(".", ",")}
                              />
                              <span aria-hidden="true">{rule.rate !== null ? "%" : "Rp"}</span>
                            </span>
                            {/* A store changes the amount, on/off and the ways of ordering (R-STU-7-06, #459). */}
                            <fieldset className="studio-store-charge-channels">
                              <legend className="admin-visually-hidden">{rule.name} di {store.name} berlaku untuk</legend>
                              {[
                                ["dine_in", "Makan di tempat"],
                                ["takeaway", "Bawa pulang"],
                              ].map(([value, label]) => (
                                <label key={value} className="studio-check-chip">
                                  <input
                                    type="checkbox"
                                    name="channels"
                                    value={value}
                                    defaultChecked={!shown.channels || shown.channels.includes(value as never)}
                                  />
                                  <span>{label}</span>
                                </label>
                              ))}
                            </fieldset>
                            <SubmitButton variant="quiet">Simpan</SubmitButton>
                            {override && (
                              <SubmitButton variant="quiet" name="intent" value="reset">
                                Ikut semua toko
                              </SubmitButton>
                            )}
                          </div>
                        </ActionForm>
                      );
                    })}
                    <div className="studio-receipts">
                      <Sample rules={rules} storeId={store.id} channel="dine_in" rounding={storeRounding ?? rounding.merchant} />
                      <Sample rules={rules} storeId={store.id} channel="takeaway" rounding={storeRounding ?? rounding.merchant} />
                    </div>
                    <ActionForm action={saveRoundingAction.bind(null, slug)} className="admin-form studio-inline-form" aria-label={`Pembulatan ${store.name}`}>
                      <input type="hidden" name="storeId" value={store.id} />
                      <label>
                        Pembulatan total
                        <select name="mode" defaultValue={storeRounding ?? "inherit"}>
                          <option value="inherit">Ikut semua toko</option>
                          {TOTAL_ROUNDING.map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <SubmitButton variant="quiet">Simpan</SubmitButton>
                    </ActionForm>
                  </details>
                );
              })}
          </div>
        </section>
      )}
    </>
  );
}
