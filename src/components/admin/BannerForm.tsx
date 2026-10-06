"use client";

import { useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { CalendarRange, ImageUp, Link2, Search, Store, ToggleRight } from "lucide-react";
import { bannerPhase, formatLocalMinute, localMinute, parseLocalDateTime, zoneLabel } from "@/lib/banners/schedule";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface BannerFormValues {
  id: string | null;
  name: string;
  startsAt: string;
  endsAt: string;
  storeScope: "all" | "selected";
  storeIds: string[];
  /** "none", "dish:<id>" or "category:<id>". */
  link: string;
  sortOrder: string;
  isActive: boolean;
  imageUrl: string | null;
}

interface Props {
  action: Action;
  cancelHref: string;
  initial: BannerFormValues;
  stores: { id: string; name: string; timeZone: string; coverUrl: string | null }[];
  categories: { id: string; name: string; dishes: { id: string; name: string }[] }[];
  /** Staff limited to some stores: "every store" is not theirs to choose. */
  restricted: boolean;
  uploads: boolean;
  disabled: boolean;
  preview: { name: string; markUrl: string | null; tagline: string | null; style?: CSSProperties };
}

// The server checks the same rules (src/server/banners/images.ts); this only answers sooner.
const MIN_SIDE = 500;
const MAX_BYTES = 5 * 1024 * 1024;

/** The banner form with a phone preview of the guest menu header as guests will see it. */
export function BannerForm({ action, cancelHref, initial, stores, categories, restricted, uploads, disabled, preview }: Props) {
  const [values, setValues] = useState(initial);
  const set = <K extends keyof BannerFormValues>(key: K, value: BannerFormValues[K]) => setValues((current) => ({ ...current, [key]: value }));
  const [file, setFile] = useState<{ url: string; problem: string | null } | null>(null);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    // Read the clock after hydration so the server and browser render the same first frame.
    const frame = window.requestAnimationFrame(() => setNow(new Date()));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  useEffect(() => () => {
    if (file) URL.revokeObjectURL(file.url);
  }, [file]);

  const targeted = values.storeScope === "all" ? stores : stores.filter((s) => values.storeIds.includes(s.id));
  const zones = [...new Set(targeted.map((s) => s.timeZone))];
  const previewStore = targeted[0] ?? stores[0];
  const imageUrl = file?.url ?? values.imageUrl;
  const chips = categories.filter((c) => c.dishes.length).slice(0, 3);

  const status = (() => {
    if (!values.isActive) return "Nonaktif: tamu tidak melihat banner ini.";
    const startsAt = parseLocalDateTime(values.startsAt);
    const endsAt = values.endsAt ? parseLocalDateTime(values.endsAt) : null;
    if (!startsAt || !now) return "Isi jadwal untuk melihat kapan banner tampil.";
    const phases = (zones.length ? zones : ["Asia/Jakarta"]).map((zone) => bannerPhase({ startsAt, endsAt }, localMinute(now, zone)));
    if (phases.includes("active")) return endsAt ? `Tampil sekarang, sampai ${formatLocalMinute(endsAt)}.` : "Tampil sekarang, tanpa tanggal selesai.";
    if (phases.includes("scheduled")) return `Mulai tampil ${formatLocalMinute(startsAt)}.`;
    return "Jadwalnya sudah lewat, jadi tamu tidak melihat banner ini.";
  })();

  function pickFile(chosen: File | undefined) {
    if (file) URL.revokeObjectURL(file.url);
    if (!chosen) {
      setFile(null);
      return;
    }
    const url = URL.createObjectURL(chosen);
    if (chosen.size > MAX_BYTES) {
      setFile({ url, problem: "Gambar terlalu besar. Maksimal 5 MB." });
      return;
    }
    setFile({ url, problem: null });
    const probe = new Image();
    probe.onload = () => {
      const { naturalWidth: w, naturalHeight: h } = probe;
      if (w < MIN_SIDE || h < MIN_SIDE) {
        setFile({ url, problem: `Gambar ini ${w}×${h} px. Banner minimal ${MIN_SIDE}×${MIN_SIDE} px.` });
      }
    };
    probe.src = url;
  }

  return (
    <div className="studio-brand-layout">
      <ActionForm action={action} className="admin-form studio-brand-form" aria-label={initial.id ? "Ubah banner" : "Buat banner"}>
        {initial.id && <input type="hidden" name="id" value={initial.id} />}
        <fieldset className="studio-brand-group studio-banner-group" disabled={disabled}>
          <legend>
            <ImageUp size={18} aria-hidden="true" /> Banner
          </legend>
          <label>
            Nama banner
            <input name="name" value={values.name} maxLength={80} required placeholder="Contoh: Promo gajian Oktober" onChange={(event) => set("name", event.target.value)} />
            <small className="admin-muted">Dibacakan pembaca layar sebagai keterangan gambar, jadi tulis isi promonya.</small>
          </label>
          <div className="studio-banner-upload">
            <span className="studio-banner-upload-label" id="banner-image-label">
              Gambar
            </span>
            {!uploads && <p className="studio-notice">Upload gambar belum diaktifkan di server ini.</p>}
            <label className="admin-button admin-button-quiet studio-file-button">
              {imageUrl ? "Ganti gambar" : "Pilih gambar"}
              <input
                type="file"
                name="image"
                accept="image/png,image/webp,image/jpeg"
                aria-labelledby="banner-image-label"
                aria-describedby="banner-image-hint"
                required={!initial.imageUrl}
                disabled={!uploads}
                onChange={(event) => pickFile(event.target.files?.[0])}
              />
            </label>
            <small id="banner-image-hint" className="admin-muted">
              PNG, WebP atau JPG, paling besar 5 MB, minimal {MIN_SIDE}×{MIN_SIDE} px. Menu tamu memotongnya jadi 2:1 dari bagian tengah; cek di pratinjau.
            </small>
            {file?.problem && (
              <p className="admin-error" role="alert">
                {file.problem}
              </p>
            )}
            {file && !file.problem && (
              <span className="studio-chip" data-tone="warning">
                Belum diunggah, tersimpan saat banner disimpan
              </span>
            )}
          </div>
        </fieldset>

        <fieldset className="studio-brand-group studio-banner-group" disabled={disabled}>
          <legend>
            <Store size={18} aria-hidden="true" /> Toko
          </legend>
          <div className="studio-segments" role="radiogroup" aria-label="Tampil di toko">
            <label>
              <input type="radio" name="storeScope" value="all" checked={values.storeScope === "all"} disabled={restricted} onChange={() => set("storeScope", "all")} />
              <span>Semua toko</span>
            </label>
            <label>
              <input type="radio" name="storeScope" value="selected" checked={values.storeScope === "selected"} onChange={() => set("storeScope", "selected")} />
              <span>Toko tertentu</span>
            </label>
          </div>
          {restricted && <small className="admin-muted">Akun Anda hanya mengelola toko tertentu, jadi banner hanya bisa dipasang di toko Anda.</small>}
          {values.storeScope === "selected" && (
            <div className="studio-banner-stores">
              {stores.map((store) => (
                <label key={store.id} className="admin-check">
                  <input
                    type="checkbox"
                    name="storeIds"
                    value={store.id}
                    checked={values.storeIds.includes(store.id)}
                    onChange={(event) =>
                      set("storeIds", event.target.checked ? [...values.storeIds, store.id] : values.storeIds.filter((id) => id !== store.id))
                    }
                  />
                  {store.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <fieldset className="studio-brand-group studio-banner-group" disabled={disabled}>
          <legend>
            <CalendarRange size={18} aria-hidden="true" /> Jadwal
          </legend>
          <div className="studio-banner-dates">
            <label>
              Mulai
              <input type="datetime-local" name="startsAt" value={values.startsAt} required onChange={(event) => set("startsAt", event.target.value)} />
            </label>
            <label>
              Selesai
              <input type="datetime-local" name="endsAt" value={values.endsAt} min={values.startsAt || undefined} onChange={(event) => set("endsAt", event.target.value)} />
              <small className="admin-muted">Kosongkan bila tanpa batas.</small>
            </label>
          </div>
          <small className="admin-muted">
            {zones.length > 1
              ? `Toko yang dipilih memakai zona waktu berbeda (${zones.map(zoneLabel).join(", ")}). Jam dibaca di zona tiap toko.`
              : `Jam mengikuti zona waktu toko (${zoneLabel(zones[0] ?? "Asia/Jakarta")}).`}
          </small>
        </fieldset>

        <fieldset className="studio-brand-group studio-banner-group" disabled={disabled}>
          <legend>
            <Link2 size={18} aria-hidden="true" /> Saat diketuk
          </legend>
          <label>
            Buka
            <select name="link" value={values.link} onChange={(event) => set("link", event.target.value)}>
              <option value="none">Tidak membuka apa pun</option>
              <optgroup label="Kategori (menggulir ke kategori)">
                {categories.map((c) => (
                  <option key={c.id} value={`category:${c.id}`}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Dish (membuka detail dish)">
                {categories.flatMap((c) =>
                  c.dishes.map((d) => (
                    <option key={d.id} value={`dish:${d.id}`}>
                      {d.name} · {c.name}
                    </option>
                  )),
                )}
              </optgroup>
            </select>
          </label>
          <label className="studio-banner-order">
            Urutan
            <input type="number" name="sortOrder" min={0} max={999} step={1} inputMode="numeric" value={values.sortOrder} onChange={(event) => set("sortOrder", event.target.value)} />
            <small className="admin-muted">Angka kecil tampil lebih dulu.</small>
          </label>
        </fieldset>

        <fieldset className="studio-brand-group studio-banner-group" disabled={disabled}>
          <legend>
            <ToggleRight size={18} aria-hidden="true" /> Status
          </legend>
          <label className="studio-switch">
            <input type="checkbox" name="isActive" checked={values.isActive} onChange={(event) => set("isActive", event.target.checked)} />
            <span className="studio-switch-track" aria-hidden="true" />
            <span>
              {values.isActive ? "Aktif" : "Nonaktif"}
              <span className="studio-switch-help">
                {values.isActive ? "Tampil ke tamu selama jadwal berjalan." : "Disimpan tapi tidak tampil ke tamu, walau jadwalnya berjalan."}
              </span>
            </span>
          </label>
        </fieldset>

        {!disabled && (
          <div className="studio-banner-savebar">
            <Link href={cancelHref} className="admin-button admin-button-quiet">
              Batal
            </Link>
            <SubmitButton>{initial.id ? "Simpan banner" : "Buat banner"}</SubmitButton>
          </div>
        )}
      </ActionForm>

      <aside className="studio-brand-preview studio-banner-preview" aria-label="Pratinjau" style={preview.style}>
        <p className="studio-eyebrow">Pratinjau di HP tamu</p>
        <div className="studio-phone studio-banner-phone" aria-hidden="true">
          <div className="studio-banner-phone-head">
            {preview.markUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image.
              <img src={preview.markUrl} alt="" />
            ) : (
              <span className="studio-banner-phone-initial">{preview.name.trim().charAt(0).toUpperCase()}</span>
            )}
            <span>
              <strong>{preview.name}</strong>
              {previewStore && <small>{previewStore.name}</small>}
            </span>
          </div>
          <div className="studio-banner-slide" data-empty={!imageUrl}>
            {imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local preview of the chosen file or the stored banner.
              <img key={imageUrl} src={imageUrl} alt="" />
            ) : (
              <span>
                <ImageUp size={22} />
                Gambar banner
              </span>
            )}
          </div>
          <span className="studio-banner-dots">
            <span data-active="true" />
          </span>
          <span className="studio-banner-phone-search">
            <Search size={14} />
            Cari menu
          </span>
          {chips.length > 0 && (
            <div className="studio-phone-chips">
              {chips.map((c, index) => (
                <span key={c.id} data-active={index === 0}>
                  {c.name}
                </span>
              ))}
            </div>
          )}
        </div>
        <p className="studio-banner-preview-status" role="status">
          {status}
        </p>
      </aside>
    </div>
  );
}
