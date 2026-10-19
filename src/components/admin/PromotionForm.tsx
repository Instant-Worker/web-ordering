"use client";

import { useId, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";
import { formatIdr } from "@/lib/ordering/cart";
import type { PromotionKind, PromotionRule } from "@/server/promotions/engine";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface PromotionFormOptions {
  stores: { id: string; name: string; timezone: string }[];
  categories: { id: string; name: string }[];
  dishes: { id: string; name: string; price: number }[];
}

export interface KindInfo {
  label: string;
  help: string;
  example: string;
}

const DAYS = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"];
const ZONES: Record<string, string> = { "Asia/Jakarta": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT" };

/** Rupiah as staff type it in the form: digits with dots. */
const typed = (value: number | null | undefined) => (value === null || value === undefined ? "" : value.toLocaleString("id-ID"));

/**
 * Creates or edits one promo. Fields follow the chosen kind; a field of another kind is not sent,
 * so what is saved is what the form shows.
 */
export function PromotionForm({
  action,
  rule,
  options,
  kinds,
  submitLabel,
}: {
  action: Action;
  rule?: PromotionRule;
  options: PromotionFormOptions;
  kinds: Record<PromotionKind, KindInfo>;
  submitLabel: string;
}) {
  const [kind, setKind] = useState<PromotionKind>(rule?.kind ?? "bill_discount");
  const [valueMode, setValueMode] = useState<"percent" | "amount">(rule?.valueType === "amount" ? "amount" : "percent");
  const [storeScope, setStoreScope] = useState<"all" | "some">(rule?.storeIds ? "some" : "all");
  const [filter, setFilter] = useState("");
  const id = useId();
  const usesTargets = kind === "dish_discount" || kind === "special_price" || kind === "buy_x_get_y";
  const percentCap = ((kind === "bill_discount" || kind === "dish_discount") && valueMode === "percent") || kind === "buy_x_get_y";
  const zones = [...new Set(options.stores.map((s) => ZONES[s.timezone] ?? s.timezone))];
  const shownDishes = options.dishes.filter((d) => d.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const chosenDishes = new Set(rule?.targetDishIds ?? []);

  return (
    <ActionForm action={action} className="admin-form studio-promo-form" aria-label={submitLabel}>
      <fieldset className="studio-promo-block">
        <legend>Jenis promo</legend>
        <div className="studio-promo-kinds">
          {(Object.keys(kinds) as PromotionKind[]).map((value) => (
            <label key={value} className="studio-choice">
              <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
              <span>
                <strong>{kinds[value].label}</strong>
                <small>{kinds[value].help}</small>
              </span>
            </label>
          ))}
        </div>
        <p className="studio-promo-example">{kinds[kind].example}</p>
      </fieldset>

      <div className="studio-form-grid">
        <label>
          Nama promo
          <input name="name" required maxLength={60} defaultValue={rule?.name} placeholder="Diskon makan siang" />
          <small className="admin-muted">Tamu melihat nama ini di keranjang dan checkout.</small>
        </label>
        <label className="studio-switch">
          <input type="checkbox" name="isActive" defaultChecked={rule?.isActive ?? true} />
          <span className="studio-switch-track" aria-hidden="true" />
          Promo aktif
          <span className="studio-switch-help">Matikan untuk menghentikan promo kapan saja. Pesanan yang sudah masuk tetap dengan potongannya.</span>
        </label>
      </div>

      <fieldset className="studio-promo-block">
        <legend>Potongan</legend>
        <div className="studio-form-grid">
          {(kind === "bill_discount" || kind === "dish_discount") && (
            <>
              <div className="studio-segments" role="radiogroup" aria-label="Bentuk potongan">
                <label>
                  <input type="radio" name="valueMode" value="percent" checked={valueMode === "percent"} onChange={() => setValueMode("percent")} />
                  <span>Persen</span>
                </label>
                <label>
                  <input type="radio" name="valueMode" value="amount" checked={valueMode === "amount"} onChange={() => setValueMode("amount")} />
                  <span>Rupiah</span>
                </label>
              </div>
              {valueMode === "percent" ? (
                <label>
                  Persen potongan
                  <input name="percent" inputMode="numeric" required defaultValue={rule?.valueType === "percent" ? rule.value : ""} placeholder="10" />
                  <small className="admin-muted">Angka bulat 1–100. Dibulatkan ke bawah ke rupiah.</small>
                </label>
              ) : (
                <label>
                  {kind === "dish_discount" ? "Potongan per porsi (Rp)" : "Potongan (Rp)"}
                  <input name="amount" inputMode="numeric" required defaultValue={rule?.valueType === "amount" ? typed(rule.value) : ""} placeholder="5.000" />
                </label>
              )}
            </>
          )}
          {kind === "special_price" && (
            <label>
              Harga promo per porsi (Rp)
              <input name="fixedPrice" inputMode="numeric" required defaultValue={rule?.kind === "special_price" ? typed(rule.value) : ""} placeholder="15.000" />
              <small className="admin-muted">Pilihan kustomisasi tetap ditambahkan dengan harga biasa.</small>
            </label>
          )}
          {kind === "buy_x_get_y" && (
            <>
              <label>
                Beli (porsi)
                <input name="buyQty" inputMode="numeric" required defaultValue={rule?.buyQty ?? 2} />
              </label>
              <label>
                Dapat (porsi)
                <input name="getQty" inputMode="numeric" required defaultValue={rule?.getQty ?? 1} />
              </label>
              <label>
                Diskon untuk yang didapat (%)
                <input name="rewardPercent" inputMode="numeric" required defaultValue={rule?.kind === "buy_x_get_y" ? rule.value : 100} />
                <small className="admin-muted">100 berarti gratis.</small>
              </label>
              <label>
                Item yang didapat
                <select name="rewardDishId" defaultValue={rule?.kind === "buy_x_get_y" ? (rule.rewardDishId ?? "") : ""}>
                  <option value="">Sama dengan yang dibeli (termurah)</option>
                  {options.dishes.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {formatIdr(d.price)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {kind === "free_item" && (
            <>
              <label>
                Item gratis
                <select name="freeDishId" required defaultValue={rule?.kind === "free_item" ? (rule.rewardDishId ?? "") : ""}>
                  <option value="" disabled>
                    Pilih item
                  </option>
                  {options.dishes.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {formatIdr(d.price)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Jumlah gratis (porsi)
                <input name="freeQty" inputMode="numeric" required defaultValue={rule?.kind === "free_item" ? rule.value : 1} />
              </label>
            </>
          )}
          {percentCap && (
            <label>
              Maksimal potongan per pesanan (Rp)
              <input name="maxDiscount" inputMode="numeric" defaultValue={typed(rule?.maxDiscount)} placeholder="Tanpa batas" />
            </label>
          )}
          <label>
            Minimal belanja (Rp)
            <input name="minSpend" inputMode="numeric" defaultValue={rule?.minSpend ? typed(rule.minSpend) : ""} placeholder="Tanpa minimal" />
            <small className="admin-muted">
              {kind === "free_item" ? "Dihitung dari belanja selain item gratis, sebelum diskon." : "Dihitung dari subtotal sebelum diskon."}
            </small>
          </label>
        </div>
      </fieldset>

      {usesTargets && (
        <fieldset className="studio-promo-block">
          <legend>{kind === "buy_x_get_y" ? "Item yang dibeli" : "Berlaku untuk"}</legend>
          <p className="admin-muted">Pilih kategori, item, atau keduanya. Satu porsi hanya dapat satu promo item; yang potongannya paling besar dipakai.</p>
          <div className="studio-promo-picker">
            <div>
              <strong id={`${id}-cat`}>Kategori</strong>
              <ul aria-labelledby={`${id}-cat`}>
                {options.categories.map((c) => (
                  <li key={c.id}>
                    <label className="admin-check">
                      <input type="checkbox" name="categories" value={c.id} defaultChecked={rule?.targetCategoryIds.includes(c.id)} />
                      {c.name}
                    </label>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <label className="studio-promo-filter">
                <span id={`${id}-dish`}>Item</span>
                <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Cari item" aria-label="Cari item" />
              </label>
              <ul aria-labelledby={`${id}-dish`}>
                {options.dishes.map((d) => (
                  // Hidden rather than removed while filtering, so a ticked dish is still sent.
                  <li key={d.id} hidden={!shownDishes.includes(d)}>
                    <label className="admin-check">
                      <input type="checkbox" name="dishes" value={d.id} defaultChecked={chosenDishes.has(d.id)} />
                      {d.name} <span className="admin-muted">{formatIdr(d.price)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </fieldset>
      )}

      <fieldset className="studio-promo-block">
        <legend>Jadwal</legend>
        <p className="admin-muted">Tanggal, hari dan jam mengikuti waktu masing-masing toko{zones.length ? ` (${zones.join(", ")})` : ""}. Kosongkan tanggal untuk tanpa batas.</p>
        <div className="studio-form-grid">
          <label>
            Mulai tanggal
            <input type="date" name="startsOn" defaultValue={rule?.startsOn ?? ""} />
          </label>
          <label>
            Sampai tanggal
            <input type="date" name="endsOn" defaultValue={rule?.endsOn ?? ""} />
            <small className="admin-muted">Termasuk hari terakhir.</small>
          </label>
          <label>
            Jam mulai
            <input type="time" name="timeStart" defaultValue={rule?.timeStart ?? ""} />
          </label>
          <label>
            Jam selesai
            <input type="time" name="timeEnd" defaultValue={rule?.timeEnd ?? ""} />
            <small className="admin-muted">Kosongkan keduanya untuk sepanjang jam buka. Tidak melewati tengah malam.</small>
          </label>
        </div>
        <fieldset className="studio-promo-days">
          <legend>Hari</legend>
          {DAYS.map((day, index) => (
            <label key={day} className="admin-check">
              <input type="checkbox" name="days" value={index + 1} defaultChecked={!rule?.daysOfWeek || rule.daysOfWeek.includes(index + 1)} />
              {day}
            </label>
          ))}
        </fieldset>
      </fieldset>

      <fieldset className="studio-promo-block">
        <legend>Toko dan cara pesan</legend>
        <div className="studio-segments" role="radiogroup" aria-label="Toko">
          <label>
            <input type="radio" name="storeScope" value="all" checked={storeScope === "all"} onChange={() => setStoreScope("all")} />
            <span>Semua toko</span>
          </label>
          <label>
            <input type="radio" name="storeScope" value="some" checked={storeScope === "some"} onChange={() => setStoreScope("some")} />
            <span>Toko tertentu</span>
          </label>
        </div>
        {storeScope === "some" && (
          <div className="studio-promo-days">
            {options.stores.map((s) => (
              <label key={s.id} className="admin-check">
                <input type="checkbox" name="stores" value={s.id} defaultChecked={rule?.storeIds?.includes(s.id)} />
                {s.name}
              </label>
            ))}
          </div>
        )}
        <div className="studio-promo-days">
          {[
            ["dine_in", "Makan di tempat"],
            ["takeaway", "Bawa pulang"],
          ].map(([value, label]) => (
            <label key={value} className="admin-check">
              <input type="checkbox" name="channels" value={value} defaultChecked={!rule?.channels || rule.channels.includes(value)} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="studio-promo-block">
        <legend>Siapa dan berapa kali</legend>
        <div className="studio-form-grid">
          <label>
            Kuota total (pesanan)
            <input name="usageLimit" inputMode="numeric" defaultValue={rule?.usageLimit ?? ""} placeholder="Tanpa batas" />
            <small className="admin-muted">Pesanan yang batal atau kedaluwarsa tidak dihitung.</small>
          </label>
          <label>
            Batas per tamu (pesanan)
            <input name="perCustomerLimit" inputMode="numeric" defaultValue={rule?.perCustomerLimit ?? ""} placeholder="Tanpa batas" />
            <small className="admin-muted">Dihitung dari nomor HP di checkout. Tamu tanpa nomor HP tidak dapat promo ini.</small>
          </label>
          <label className="studio-switch">
            <input type="checkbox" name="memberOnly" defaultChecked={rule?.memberOnly} />
            <span className="studio-switch-track" aria-hidden="true" />
            Khusus member
            <span className="studio-switch-help">Member dikenali dari nomor HP yang diisi tamu di checkout, tanpa kode OTP.</span>
          </label>
        </div>
      </fieldset>

      <div className="studio-form-actions">
        <SubmitButton>{submitLabel}</SubmitButton>
      </div>
    </ActionForm>
  );
}
