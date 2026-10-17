"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";
import "@/app/admin/cabang.css";

export interface StorePriceRow {
  storeId: string;
  storeName: string;
  channel: string;
  channelLabel: string;
  price: number | null;
  isAvailable: boolean;
}

interface StorePriceRowsProps {
  rows: StorePriceRow[];
  basePrice: number;
  showPrice: boolean;
  canPrice: boolean;
  canAvailability: boolean;
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
}

const text = (price: number | null) => (price === null ? "" : String(price));

/**
 * Per-store price and availability on the dish page (ADR-059). A store whose channels agree shows one
 * price and one "Tersedia" for all of them ("Sama untuk semua cara pesan"); "Atur per cara pesan" opens
 * one row per channel. Either way the form sends one row per channel, as the server action reads it.
 */
export function StorePriceRows({ rows, basePrice, showPrice, canPrice, canAvailability, action }: StorePriceRowsProps) {
  const stores = new Map<string, { name: string; rows: StorePriceRow[] }>();
  for (const row of rows) {
    const store = stores.get(row.storeId) ?? { name: row.storeName, rows: [] };
    store.rows.push(row);
    stores.set(row.storeId, store);
  }
  return (
    <ActionForm action={action} className="admin-form">
      {[...stores.entries()].map(([storeId, store]) => (
        <StoreRows key={storeId} storeId={storeId} name={store.name} rows={store.rows} {...{ basePrice, showPrice, canPrice, canAvailability }} />
      ))}
      {(canPrice || canAvailability) && (
        <div>
          <SubmitButton>Simpan per cabang</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}

function StoreRows({
  storeId,
  name,
  rows,
  basePrice,
  showPrice,
  canPrice,
  canAvailability,
}: { storeId: string; name: string; rows: StorePriceRow[] } & Omit<StorePriceRowsProps, "rows" | "action">) {
  const agree = rows.every((row) => row.price === rows[0].price && row.isAvailable === rows[0].isAvailable);
  const [perChannel, setPerChannel] = useState(!agree);
  const [price, setPrice] = useState(text(rows[0].price));
  const [available, setAvailable] = useState(rows[0].isAvailable);
  const single = rows.length === 1;
  const placeholder = `Harga dasar ${basePrice.toLocaleString("id-ID")}`;

  return (
    <fieldset className="admin-store-prices">
      <legend>{name}</legend>
      {!single && (
        <div className="cabang-price-mode" role="group" aria-label={`Cara mengatur harga di ${name}`}>
          <button type="button" aria-pressed={!perChannel} onClick={() => setPerChannel(false)}>
            Sama untuk semua cara pesan
          </button>
          <button type="button" aria-pressed={perChannel} onClick={() => setPerChannel(true)}>
            Atur per cara pesan
          </button>
        </div>
      )}
      {!perChannel || single ? (
        <div className="admin-store-price-row">
          {rows.map((row) => {
            const key = `${storeId}:${row.channel}`;
            return (
              <span key={key} hidden>
                <input type="hidden" name="row" value={key} />
                <input type="hidden" name={`price:${key}`} value={showPrice && canPrice ? price : text(row.price)} />
                {(canAvailability ? available : row.isAvailable) && <input type="hidden" name={`available:${key}`} value="on" />}
              </span>
            );
          })}
          <span className="admin-store-channel">{single ? rows[0].channelLabel : "Semua cara pesan"}</span>
          {showPrice && (
            <input
              inputMode="numeric"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              placeholder={placeholder}
              readOnly={!canPrice}
              aria-label={`Harga di ${name}`}
            />
          )}
          {canAvailability ? (
            <label className="admin-check">
              <input type="checkbox" checked={available} onChange={(event) => setAvailable(event.target.checked)} /> Tersedia
            </label>
          ) : (
            <span className="admin-muted">{available ? "Tersedia" : "Habis"}</span>
          )}
        </div>
      ) : (
        rows.map((row) => {
          const key = `${storeId}:${row.channel}`;
          return (
            <div key={key} className="admin-store-price-row">
              <input type="hidden" name="row" value={key} />
              <span className="admin-store-channel">{row.channelLabel}</span>
              {showPrice ? (
                <input
                  name={`price:${key}`}
                  inputMode="numeric"
                  defaultValue={agree ? price : text(row.price)}
                  placeholder={placeholder}
                  readOnly={!canPrice}
                  aria-label={`Harga ${row.channelLabel} di ${name}`}
                />
              ) : (
                <input type="hidden" name={`price:${key}`} value={text(row.price)} />
              )}
              {canAvailability ? (
                <label className="admin-check">
                  <input type="checkbox" name={`available:${key}`} defaultChecked={agree ? available : row.isAvailable} /> Tersedia
                </label>
              ) : (
                <>
                  {row.isAvailable && <input type="hidden" name={`available:${key}`} value="on" />}
                  <span className="admin-muted">{row.isAvailable ? "Tersedia" : "Habis"}</span>
                </>
              )}
            </div>
          );
        })
      )}
    </fieldset>
  );
}
