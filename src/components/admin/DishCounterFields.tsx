"use client";

import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { AA_TEXT } from "@/lib/brand/palette";
import { buttonColors, formatRatio } from "@/lib/counter/button-color";
import { formatIdr } from "@/lib/ordering/cart";

/*
 * How a dish appears on Servana Counter: an open price the cashier types within a range, and the
 * button colour, with a preview tile that uses the text colour Counter will pick. The server applies
 * the same contrast rule (src/server/menu/validation.ts) and refuses what the preview warns about.
 */

const digits = (text: string) => (/^\s*(rp\.?\s*)?[\d.]+\s*$/i.test(text) ? Number(text.replace(/\D/g, "")) : null);

export function DishCounterFields({
  dishName,
  basePrice,
  openPrice,
  counterColor,
  canPrice,
  disabled,
}: {
  dishName: string;
  basePrice: number;
  openPrice: { min: number; max: number } | null;
  counterColor: string | null;
  canPrice: boolean;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(openPrice !== null);
  const [min, setMin] = useState(openPrice ? String(openPrice.min) : "");
  const [max, setMax] = useState(openPrice ? String(openPrice.max) : "");
  const [color, setColor] = useState(counterColor ?? "");
  const colors = color.trim() ? buttonColors(color) : null;
  const badColor = color.trim() !== "" && colors === null;
  const [lo, hi] = [digits(min), digits(max)];
  const previewPrice = !open
    ? formatIdr(basePrice)
    : lo !== null && hi !== null
      ? `${formatIdr(lo)}–${formatIdr(hi)}`
      : "Harga diisi kasir";

  return (
    <>
      <label className="studio-switch admin-span">
        <input type="checkbox" name="isOpenPrice" checked={open} onChange={(e) => setOpen(e.target.checked)} disabled={disabled || !canPrice} />
        <span className="studio-switch-track" aria-hidden="true" />
        <span>
          Harga terbuka
          <span className="studio-switch-help">
            Kasir mengisi harga {dishName} saat menambahkannya, di antara harga terendah dan tertinggi. Hanya dijual di Servana
            Counter: tidak tampil dan tidak bisa dipesan di Servana Order.
          </span>
        </span>
      </label>
      {/* A disabled checkbox is not sent; without the price permission the saved state goes back unchanged. */}
      {!canPrice && open ? <input type="hidden" name="isOpenPrice" value="on" /> : null}
      {open ? (
        <>
          <label htmlFor="open-price-min">Harga terendah (Rp)</label>
          <input
            id="open-price-min"
            name="openPriceMin"
            inputMode="numeric"
            value={min}
            onChange={(e) => setMin(e.target.value)}
            readOnly={!canPrice}
            disabled={disabled}
            required
          />
          <label htmlFor="open-price-max">Harga tertinggi (Rp)</label>
          <input
            id="open-price-max"
            name="openPriceMax"
            inputMode="numeric"
            value={max}
            onChange={(e) => setMax(e.target.value)}
            readOnly={!canPrice}
            disabled={disabled}
            required
          />
          <p className="admin-muted admin-span">Harga jual {formatIdr(basePrice)} tidak dipakai di kasir selama harga terbuka menyala.</p>
        </>
      ) : null}

      <fieldset className="admin-span studio-counter-color" disabled={disabled}>
        <legend>Warna tombol di kasir</legend>
        <div className="studio-counter-color-row">
          <div className="studio-color-field">
            <span className="studio-color-swatch" style={{ background: colors?.background ?? "#ffffff" }}>
              <input
                type="color"
                value={colors?.background ?? "#ffffff"}
                onChange={(e) => setColor(e.target.value)}
                aria-label="Warna tombol, pemilih warna"
              />
            </span>
            <label>
              <strong>Kode warna</strong>
              <small>Kosongkan untuk tombol putih bawaan.</small>
              <input
                name="counterColor"
                value={color}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                placeholder="#b44e2b"
                onChange={(e) => setColor(e.target.value)}
                aria-invalid={badColor || (colors !== null && !colors.readable)}
                aria-describedby="counter-color-status"
              />
            </label>
          </div>
          <div
            className="studio-counter-tile"
            style={colors ? { background: colors.background, color: colors.ink } : undefined}
            aria-hidden="true"
          >
            <span className="studio-counter-tile-initial">{dishName.slice(0, 1)}</span>
            <strong>{dishName}</strong>
            <span>{previewPrice}</span>
          </div>
        </div>
        {color.trim() ? (
          <button type="button" className="admin-button admin-button-quiet" onClick={() => setColor("")}>
            Pakai warna bawaan
          </button>
        ) : null}
        <p id="counter-color-status" className="studio-notice" data-tone={badColor || (colors && !colors.readable) ? "warning" : undefined} role="status">
          {badColor ? (
            <>
              <AlertTriangle size={16} aria-hidden="true" />
              <span>Tulis kode warna seperti #b44e2b.</span>
            </>
          ) : colors && !colors.readable ? (
            <>
              <AlertTriangle size={16} aria-hidden="true" />
              <span>
                Tulisan di atas warna ini sulit dibaca: kontras terbaik {formatRatio(colors.ratio)}, minimal {formatRatio(AA_TEXT)}. Warna ini
                tidak bisa disimpan; pilih yang lebih terang atau lebih gelap.
              </span>
            </>
          ) : colors ? (
            <span>
              Tulisan {colors.ink === "#ffffff" ? "putih" : "gelap"} dipilih otomatis, kontras {formatRatio(colors.ratio)}.
            </span>
          ) : (
            <span>Tombol memakai warna bawaan Servana Counter.</span>
          )}
        </p>
      </fieldset>
    </>
  );
}
