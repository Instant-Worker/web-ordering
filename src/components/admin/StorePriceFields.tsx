"use client";

import { useState } from "react";
import { FreePriceConfirm } from "./FreePriceConfirm";
import { FREE_CONFIRM_LABEL, needsFreeConfirmation, storeFreeConfirmField, typedPriceIsZero } from "@/lib/menu/free-price";

export interface StorePriceFieldRow {
  channel: string;
  label: string;
  price: number | null;
  isAvailable: boolean;
}

/**
 * One store's price and availability in the item editor (#188). By default one price and one
 * "Tersedia" apply to all the store's channels; "Atur per cara pesan" opens a row per channel. A store
 * whose channels already differ opens per channel, so nothing saved is flattened by accident.
 */
export function StorePriceFields({
  storeId,
  storeName,
  basePrice,
  showPrice,
  rows,
  canPrice,
  canAvailability,
}: {
  storeId: string;
  storeName: string;
  basePrice: number;
  showPrice: boolean;
  rows: StorePriceFieldRow[];
  canPrice: boolean;
  canAvailability: boolean;
}) {
  const same = rows.every((row) => row.price === rows[0].price && row.isAvailable === rows[0].isAvailable);
  const [perChannel, setPerChannel] = useState(!same);
  const priceText = (price: number | null) => (price === null ? "" : String(price));
  // Controlled, so switching between one row and per-channel rows carries what was typed.
  const [values, setValues] = useState(() => rows.map((row) => ({ price: priceText(row.price), isAvailable: row.isAvailable })));
  const setRow = (index: number | "all", change: Partial<{ price: string; isAvailable: boolean }>) =>
    setValues((current) => current.map((value, i) => (index === "all" || i === index ? { ...value, ...change } : value)));
  const first = values[0];
  // "Gratis?" while a price typed here reads Rp0 where the item was not free before (#433). Set per
  // channel, each row asks for itself; with one price for all channels the store's one tick covers them.
  const asksFree = (i: number) =>
    showPrice &&
    typedPriceIsZero(values[i].price) &&
    needsFreeConfirmation({ price: 0, canPrice, confirmed: false, previousPrice: rows[i].price ?? basePrice });

  const availability = (index: number | "all", name: string, label: string) => {
    const isAvailable = index === "all" ? first.isAvailable : values[index].isAvailable;
    return canAvailability ? (
      <label className="admin-check">
        <input type="checkbox" name={name} checked={isAvailable} onChange={(event) => setRow(index, { isAvailable: event.target.checked })} aria-label={label} />{" "}
        Tersedia
      </label>
    ) : (
      <>
        {isAvailable && <input type="hidden" name={name} value="on" />}
        <span className="admin-muted">{isAvailable ? "Tersedia" : "Habis"}</span>
      </>
    );
  };

  const price = (index: number | "all", name: string, label: string) => {
    const value = index === "all" ? first.price : values[index].price;
    return showPrice ? (
      <input
        name={name}
        inputMode="numeric"
        value={value}
        onChange={(event) => setRow(index, { price: event.target.value })}
        placeholder={String(basePrice)}
        readOnly={!canPrice}
        aria-label={label}
      />
    ) : (
      <input type="hidden" name={name} value={value} />
    );
  };

  return (
    <fieldset className="admin-store-prices">
      <legend>{storeName}</legend>
      {rows.map((row) => (
        <input key={row.channel} type="hidden" name="row" value={`${storeId}:${row.channel}`} />
      ))}
      <input type="hidden" name={`mode:${storeId}`} value={perChannel ? "channel" : "all"} />
      {perChannel ? (
        <>
          {!same && <p className="admin-muted">Harga atau ketersediaan di cabang ini berbeda per cara pesan.</p>}
          {rows.map((row, index) => {
            const key = `${storeId}:${row.channel}`;
            return (
              <div key={key} className="admin-store-price-row">
                <span className="admin-store-channel">{row.label}</span>
                {price(index, `price:${key}`, `Harga ${row.label} di ${storeName}`)}
                {availability(index, `available:${key}`, `Tersedia untuk ${row.label} di ${storeName}`)}
                {asksFree(index) && (
                  <FreePriceConfirm name={storeFreeConfirmField(storeId, row.channel)} label={`${FREE_CONFIRM_LABEL} untuk ${row.label}`} />
                )}
              </div>
            );
          })}
        </>
      ) : (
        <div className="admin-store-price-row">
          <span className="admin-store-channel">{rows.length > 1 ? `Semua cara pesan (${rows.length})` : rows[0].label}</span>
          {price("all", `price:${storeId}`, `Harga di ${storeName}`)}
          {availability("all", `available:${storeId}`, `Tersedia di ${storeName}`)}
        </div>
      )}
      {!perChannel && rows.some((_, i) => asksFree(i)) && <FreePriceConfirm name={storeFreeConfirmField(storeId)} />}
      {rows.length > 1 && (canPrice || canAvailability) && (
        <button type="button" className="admin-link-button" onClick={() => {
            // Back to one row: every channel takes the first channel's values, as the one row shows them.
            if (perChannel) setRow("all", { price: first.price, isAvailable: first.isAvailable });
            setPerChannel(!perChannel);
          }}>
          {perChannel ? "Samakan untuk semua cara pesan" : "Atur per cara pesan"}
        </button>
      )}
    </fieldset>
  );
}
