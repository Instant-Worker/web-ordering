"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Star, TrendingUp, X } from "lucide-react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface PickerDish {
  id: string;
  name: string;
  category: string;
  price: string;
}

interface Props {
  action: Action;
  storeId: string;
  dishes: PickerDish[];
  initial: string[];
  /** The store shows the merchant's list; saving gives it its own. */
  inherited: boolean;
  max: number;
  /** Best sellers of the last 30 days, offered as a starting list. */
  bestSellers?: string[];
  disabled?: boolean;
}

/** Picks and orders the dishes Servana Order puts forward first. */
export function FeaturedPicker({ action, storeId, dishes, initial, inherited, max, bestSellers = [], disabled }: Props) {
  const [ids, setIds] = useState(initial);
  const [query, setQuery] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const byId = useMemo(() => new Map(dishes.map((d) => [d.id, d])), [dishes]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return dishes.filter((d) => !ids.includes(d.id) && (!q || d.name.toLowerCase().includes(q) || d.category.toLowerCase().includes(q))).slice(0, 8);
  }, [dishes, ids, query]);
  const move = (index: number, by: -1 | 1) =>
    setIds((current) => {
      const next = [...current];
      const target = index + by;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  const fromSales = bestSellers.filter((id) => byId.has(id)).slice(0, Math.min(max, 6));
  const dirty = ids.join() !== initial.join();

  return (
    <ActionForm action={action} className="admin-form studio-featured" aria-label="Item unggulan">
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="dishIds" value={JSON.stringify(ids)} />
      {ids.length === 0 ? (
        <p className="studio-empty">Belum ada item unggulan. Tamu melihat menu sesuai urutan kategori.</p>
      ) : (
        <ol className="studio-featured-list">
          {ids.map((id, index) => {
            const dish = byId.get(id);
            if (!dish) return null;
            return (
              <li key={id}>
                <span className="studio-rule-step" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="studio-featured-name">
                  <strong>{dish.name}</strong>
                  <small>
                    {dish.category} · {dish.price}
                  </small>
                </span>
                {!disabled && (
                  <span className="studio-order-buttons">
                    <button type="button" className="admin-button admin-button-quiet studio-icon-button" aria-label={`Naikkan ${dish.name}`} disabled={index === 0} onClick={() => move(index, -1)}>
                      <ArrowUp size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="admin-button admin-button-quiet studio-icon-button"
                      aria-label={`Turunkan ${dish.name}`}
                      disabled={index === ids.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="admin-button admin-button-quiet studio-icon-button"
                      aria-label={`Hapus ${dish.name} dari unggulan`}
                      onClick={() => setIds((current) => current.filter((item) => item !== id))}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {!disabled && fromSales.length > 0 && (
        <div className="studio-featured-add">
          {previewing ? (
            <div role="group" aria-label="Menu terlaris 30 hari terakhir">
              <p>
                <strong>Menu terlaris 30 hari terakhir</strong>
              </p>
              <ol>
                {fromSales.map((id) => (
                  <li key={id}>{byId.get(id)?.name}</li>
                ))}
              </ol>
              <small className="admin-muted">Daftar akan diganti setelah «Pakai daftar ini». Perubahan baru tersimpan setelah «Simpan unggulan».</small>
              <div className="studio-form-actions">
                <button
                  type="button"
                  className="admin-button"
                  onClick={() => {
                    setIds(fromSales);
                    setPreviewing(false);
                  }}
                >
                  Pakai daftar ini
                </button>
                <button type="button" className="admin-button admin-button-quiet" onClick={() => setPreviewing(false)}>
                  Batal
                </button>
              </div>
            </div>
          ) : (
            <>
              <button type="button" className="admin-button admin-button-quiet" onClick={() => setPreviewing(true)}>
                <TrendingUp size={16} aria-hidden="true" /> Isi dari yang paling laris
              </button>
              <small className="admin-muted">Memakai penjualan 30 hari terakhir. Urutan dan isinya masih bisa diubah sebelum disimpan.</small>
            </>
          )}
        </div>
      )}
      {!disabled && ids.length < max && (
        <div className="studio-featured-add">
          <label>
            Tambah item unggulan
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari nama item atau kategori" />
          </label>
          <ul className="studio-featured-matches" aria-label="Item yang bisa ditambahkan">
            {matches.map((dish) => (
              <li key={dish.id}>
                <button type="button" onClick={() => setIds((current) => [...current, dish.id])} aria-label={`Jadikan ${dish.name} unggulan`}>
                  <Plus size={14} aria-hidden="true" /> {dish.name} <small>{dish.category}</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!disabled && (
        <div className="studio-form-actions">
          <SubmitButton>
            <Star size={16} aria-hidden="true" /> Simpan unggulan
          </SubmitButton>
          {inherited && !dirty && <span className="admin-muted">Toko ini memakai daftar semua toko.</span>}
          {dirty && <span className="studio-chip" data-tone="warning">Belum disimpan</span>}
          {storeId && !inherited && (
            <SubmitButton variant="quiet" name="intent" value="reset">
              Pakai daftar semua toko
            </SubmitButton>
          )}
          <span className="admin-muted">
            {ids.length}/{max}
          </span>
        </div>
      )}
    </ActionForm>
  );
}
