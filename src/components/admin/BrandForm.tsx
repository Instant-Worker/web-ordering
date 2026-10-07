"use client";

import { useMemo, useState, type CSSProperties } from "react";
import { AlertTriangle, Instagram, MapPin, MessageCircle, Palette, Type } from "lucide-react";
import { AA_TEXT, DISPLAY_FONTS, brandCssVars, brandPalette, contrast, normalizeHex, type DisplayFont } from "@/lib/brand/palette";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface BrandFormValues {
  brandName: string;
  merchantName: string;
  tagline: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  displayFont: DisplayFont;
  guestSalutation: string;
  receiptHeader: string;
  receiptFooter: string;
  instagram: string;
  tiktok: string;
  whatsapp: string;
  websiteUrl: string;
  mapsUrl: string;
  logoUrl: string | null;
  receiptLogoUrl: string | null;
  version: number;
}

const COLOR_FIELDS = [
  { key: "primaryColor", label: "Warna utama", hint: "Tombol, harga, dan tanda pilihan." },
  { key: "secondaryColor", label: "Warna kedua", hint: "Bilah keranjang dan latar gelap." },
  { key: "accentColor", label: "Warna aksen", hint: "Label unggulan dan sorotan kecil." },
] as const;

/** One colour: the native picker plus a hex field, kept in step with each other. */
function ColorField({
  label,
  hint,
  name,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }
  const valid = normalizeHex(text) !== null;
  return (
    <div className="studio-color-field">
      <span className="studio-color-swatch" style={{ background: value }}>
        <input
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-label={`${label}, pemilih warna`}
        />
      </span>
      <label>
        <strong>{label}</strong>
        <small>{hint}</small>
        <input
          name={name}
          value={text}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={!valid}
          disabled={disabled}
          onChange={(event) => {
            setText(event.target.value);
            const hex = normalizeHex(event.target.value);
            if (hex) onChange(hex);
          }}
        />
      </label>
    </div>
  );
}

/**
 * The brand form with a live preview of the guest menu and a receipt. The preview runs the same palette
 * function as the server, so what staff see here is what guests get.
 */
export function BrandForm({
  action,
  initial,
  disabled,
  brandId = null,
}: {
  action: Action;
  initial: BrandFormValues;
  disabled?: boolean;
  /** Null for the main brand, whose name may follow the merchant's; another brand needs its own (ADR-049). */
  brandId?: string | null;
}) {
  const [values, setValues] = useState(initial);
  const set = <K extends keyof BrandFormValues>(key: K, value: BrandFormValues[K]) => setValues((current) => ({ ...current, [key]: value }));
  const palette = useMemo(
    () => brandPalette({ primary: values.primaryColor, secondary: values.secondaryColor, accent: values.accentColor }),
    [values.primaryColor, values.secondaryColor, values.accentColor],
  );
  const previewStyle = {
    ...brandCssVars(palette),
    "--preview-font": `var(${DISPLAY_FONTS[values.displayFont].cssVar})`,
  } as CSSProperties;
  const name = values.brandName.trim() || (brandId ? "" : values.merchantName);
  const salutation = values.guestSalutation.trim();
  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const accentOnWhite = contrast(palette.accent, "#ffffff");

  return (
    <div className="studio-brand-layout">
      <ActionForm action={action} className="admin-form studio-brand-form" aria-label="Brand">
        <input type="hidden" name="version" value={initial.version} />
        <input type="hidden" name="brandId" value={brandId ?? ""} />

        <fieldset className="studio-brand-group">
          <legend>
            <Type size={18} aria-hidden="true" /> Nama dan sapaan
          </legend>
          <label>
            Nama brand
            <input
              name="brandName"
              value={values.brandName}
              maxLength={60}
              placeholder={brandId ? undefined : values.merchantName}
              required={brandId !== null}
              onChange={(event) => set("brandName", event.target.value)}
              disabled={disabled}
            />
            <small>
              {brandId ? "Nama ini yang dilihat tamu saat memilih brand." : `Kosongkan untuk memakai nama merchant, ${values.merchantName}.`}
            </small>
          </label>
          <label>
            Tagline
            <input
              name="tagline"
              value={values.tagline}
              maxLength={120}
              placeholder="Contoh: Kopi dan pasta sejak 2015"
              onChange={(event) => set("tagline", event.target.value)}
              disabled={disabled}
            />
          </label>
          <label>
            Sapaan ke tamu
            <input
              name="guestSalutation"
              value={values.guestSalutation}
              maxLength={20}
              placeholder="Contoh: Kak"
              onChange={(event) => set("guestSalutation", event.target.value)}
              disabled={disabled}
            />
            <small>Dipakai di pesan seperti &ldquo;Pesanan Kak Rina sedang dibuat&rdquo;.</small>
          </label>
        </fieldset>

        <fieldset className="studio-brand-group">
          <legend>
            <Palette size={18} aria-hidden="true" /> Warna
          </legend>
          <div className="studio-color-grid">
            {COLOR_FIELDS.map((f) => (
              <ColorField
                key={f.key}
                name={f.key}
                label={f.label}
                hint={f.hint}
                value={values[f.key]}
                onChange={(value) => set(f.key, value)}
                disabled={disabled}
              />
            ))}
          </div>
          {palette.primaryAdjusted && (
            <p className="studio-notice studio-fade" data-tone="warning" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>
                Warna utama terlalu terang untuk teks putih dan teks kecil. Tombol dan teks memakai versi lebih gelap{" "}
                <span className="studio-inline-swatch" style={{ background: palette.primaryText }} aria-hidden="true" />
                <code>{palette.primaryText}</code> supaya tetap terbaca; latar besar tetap memakai warna asli.
              </span>
            </p>
          )}
          {accentOnWhite < 3 && (
            <p className="studio-notice studio-fade" data-tone="warning" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>Warna aksen sulit terlihat di latar putih. Label aksen memakai teks {palette.onAccent === "#ffffff" ? "putih" : "gelap"} di atasnya.</span>
            </p>
          )}
        </fieldset>

        <fieldset className="studio-brand-group">
          <legend>Font judul</legend>
          <div className="studio-font-choices" role="radiogroup" aria-label="Font judul">
            {(Object.keys(DISPLAY_FONTS) as DisplayFont[]).map((font) => (
              <label key={font} className="studio-font-choice">
                <input
                  type="radio"
                  name="displayFont"
                  value={font}
                  checked={values.displayFont === font}
                  onChange={() => set("displayFont", font)}
                  disabled={disabled}
                />
                <span style={{ "--choice-font": `var(${DISPLAY_FONTS[font].cssVar})` } as CSSProperties}>
                  <strong>{name}</strong>
                  <small>
                    {DISPLAY_FONTS[font].label} · {DISPLAY_FONTS[font].sample}
                  </small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="studio-brand-group">
          <legend>
            <MessageCircle size={18} aria-hidden="true" /> Kontak dan media sosial
          </legend>
          <div className="studio-brand-two">
            <label>
              Instagram
              <input name="instagram" value={values.instagram} placeholder="@nostrocafe" onChange={(e) => set("instagram", e.target.value)} disabled={disabled} />
            </label>
            <label>
              TikTok
              <input name="tiktok" value={values.tiktok} placeholder="@nostrocafe" onChange={(e) => set("tiktok", e.target.value)} disabled={disabled} />
            </label>
            <label>
              WhatsApp
              <input
                name="whatsapp"
                inputMode="tel"
                value={values.whatsapp}
                placeholder="0812 3456 7890"
                onChange={(e) => set("whatsapp", e.target.value)}
                disabled={disabled}
              />
            </label>
            <label>
              Situs web
              <input name="websiteUrl" inputMode="url" value={values.websiteUrl} placeholder="nostrocafe.id" onChange={(e) => set("websiteUrl", e.target.value)} disabled={disabled} />
            </label>
          </div>
          <label>
            Link Google Maps
            <input name="mapsUrl" inputMode="url" value={values.mapsUrl} placeholder="https://maps.app.goo.gl/…" onChange={(e) => set("mapsUrl", e.target.value)} disabled={disabled} />
            <small>Setelah pesanan selesai, tamu diajak memberi ulasan lewat link ini.</small>
          </label>
        </fieldset>

        <fieldset className="studio-brand-group">
          <legend>Kepala struk</legend>
          <label>
            Teks di bawah logo struk
            <textarea
              name="receiptHeader"
              value={values.receiptHeader}
              maxLength={200}
              rows={3}
              placeholder={"Contoh:\nNPWP 01.234.567.8-901.000"}
              onChange={(e) => set("receiptHeader", e.target.value)}
              disabled={disabled}
            />
            <small>Alamat dan telepon toko tercetak otomatis. Catatan di bawah struk diatur per toko di Pengaturan.</small>
          </label>
        </fieldset>

        {!disabled && (
          <div className="studio-save-bar" data-dirty={dirty}>
            <span>{dirty ? "Ada perubahan yang belum disimpan" : "Semua tersimpan"}</span>
            <SubmitButton>Simpan brand</SubmitButton>
          </div>
        )}
      </ActionForm>

      <aside className="studio-brand-preview" aria-label="Pratinjau" style={previewStyle}>
        <p className="studio-eyebrow">Pratinjau langsung</p>
        <div className="studio-phone" aria-hidden="true">
          <div className="studio-phone-head">
            {initial.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={initial.logoUrl} alt="" />
            ) : (
              <strong>{name}</strong>
            )}
            {values.tagline.trim() && <small>{values.tagline.trim()}</small>}
          </div>
          <p className="studio-phone-greeting">{salutation ? `Halo ${salutation}, mau pesan apa hari ini?` : "Mau pesan apa hari ini?"}</p>
          <div className="studio-phone-chips">
            <span data-active="true">Unggulan</span>
            <span>Pasta</span>
            <span>Kopi</span>
          </div>
          <div className="studio-phone-card">
            <span className="studio-phone-photo" />
            <div>
              <span className="studio-phone-badge">Unggulan</span>
              <strong>Fettucini Carbonara</strong>
              <span className="studio-phone-price">Rp45.000</span>
            </div>
          </div>
          <span className="studio-phone-button">Tambah ke keranjang</span>
          <span className="studio-phone-cart">
            <span>1 item</span>
            <span>Lihat keranjang · Rp45.000</span>
          </span>
        </div>

        <div className="studio-receipt" aria-hidden="true">
          {initial.receiptLogoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={initial.receiptLogoUrl} alt="" />
          ) : (
            <strong>{name}</strong>
          )}
          {values.receiptHeader.trim() && <pre>{values.receiptHeader.trim()}</pre>}
          <span>Jl. contoh no. 1 · 021 555 0101</span>
          <hr />
          <span className="studio-receipt-line">
            <span>1 Fettucini Carbonara</span>
            <span>45.000</span>
          </span>
          <span className="studio-receipt-line">
            <strong>Total</strong>
            <strong>45.000</strong>
          </span>
          <hr />
          {initial.receiptFooter && <pre>{initial.receiptFooter}</pre>}
          {values.instagram.trim() && (
            <span>
              <Instagram size={12} /> {values.instagram.trim().replace(/^@?/, "@")}
            </span>
          )}
          {values.mapsUrl.trim() && (
            <span>
              <MapPin size={12} /> Ulas kami di Google Maps
            </span>
          )}
        </div>
        <p className="admin-muted studio-contrast-meta">
          Kontras teks utama {contrast(palette.primaryText, "#ffffff").toFixed(1)}:1 (minimal {AA_TEXT}:1)
        </p>
      </aside>
    </div>
  );
}
