"use client";

import { Check } from "lucide-react";
import { useActionState, useState } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import type { BusinessType, GuestChannel, StoreBand } from "@/server/onboarding/profile";
import type { ProfileState } from "./actions";

const TYPES: { value: BusinessType; label: string }[] = [
  { value: "cafe", label: "Kafe & kopi" },
  { value: "restaurant", label: "Restoran" },
  { value: "bakery", label: "Bakery" },
  { value: "drinks", label: "Minuman" },
  { value: "warung", label: "Warung" },
  { value: "other", label: "Lainnya" },
];

const BANDS: { value: StoreBand; label: string }[] = [
  { value: "1", label: "1" },
  { value: "2-5", label: "2 sampai 5" },
  { value: "6-20", label: "6 sampai 20" },
  { value: "21+", label: "Lebih dari 20" },
];

const CHANNELS: { value: GuestChannel; label: string; hint: string }[] = [
  { value: "table_qr", label: "Scan QR di meja", hint: "Tamu pesan dari HP di meja" },
  { value: "takeaway", label: "Bawa pulang", hint: "Pesan lewat link, ambil di kasir" },
  { value: "counter_only", label: "Pesan di kasir saja", hint: "Kasir yang memasukkan pesanan" },
];

export interface BusinessFormValues {
  businessType: BusinessType | null;
  storeBand: StoreBand | null;
  guestChannels: GuestChannel[];
  noTakeaway: boolean;
  firstStoreName: string;
}

export function BusinessForm({ action, initial }: { action: (state: ProfileState, formData: FormData) => Promise<ProfileState>; initial: BusinessFormValues }) {
  const [state, submit, pending] = useActionState(action, {});
  const [band, setBand] = useState<StoreBand | null>(initial.storeBand);
  const [channels, setChannels] = useState<GuestChannel[]>(initial.guestChannels);
  const [noTakeaway, setNoTakeaway] = useState(initial.noTakeaway);

  // "Kasir saja" excludes guest ordering, so picking it clears the others and the other way round.
  // "Bawa pulang" and "tidak melayani bawa pulang" exclude each other too.
  const toggle = (value: GuestChannel, on: boolean) => {
    if (on && value === "takeaway") setNoTakeaway(false);
    setChannels((current) => {
      if (!on) return current.filter((c) => c !== value);
      if (value === "counter_only") return ["counter_only"];
      return [...current.filter((c) => c !== "counter_only"), value];
    });
  };
  const toggleNoTakeaway = (on: boolean) => {
    setNoTakeaway(on);
    if (on) setChannels((current) => current.filter((c) => c !== "takeaway"));
  };

  return (
    <form action={submit} className="onb-form" noValidate>
      <fieldset className="onb-q">
        <legend>Jualan apa?</legend>
        <div className="onb-chips">
          {TYPES.map((t) => (
            <label key={t.value} className="onb-chip">
              <input type="radio" name="businessType" value={t.value} defaultChecked={initial.businessType === t.value} required />
              <span>{t.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="onb-q">
        <legend>Berapa cabang?</legend>
        <div className="onb-chips">
          {BANDS.map((b) => (
            <label key={b.value} className="onb-chip">
              <input type="radio" name="storeBand" value={b.value} checked={band === b.value} onChange={() => setBand(b.value)} required />
              <span>{b.label}</span>
            </label>
          ))}
        </div>
        {/* Said only to an owner it is true for (review 5566300215 of #206); the live region stays mounted. */}
        <p className="onb-note" aria-live="polite">
          {band === "6-20" || band === "21+" ? "Lebih dari 5 cabang: editor menu dibuka dalam mode tabel. Bisa diganti kapan saja." : null}
        </p>
      </fieldset>

      <div className="onb-q">
        <label htmlFor="firstStoreName" className="onb-label">
          Nama cabang pertama
        </label>
        <input
          id="firstStoreName"
          name="firstStoreName"
          className="onb-input"
          required
          maxLength={120}
          autoComplete="off"
          placeholder="mis. Bogor Pajajaran"
          defaultValue={initial.firstStoreName}
          aria-describedby="firstStoreName-hint"
        />
        <p id="firstStoreName-hint" className="onb-note">
          Nama yang dilihat tamu dan kasir, biasanya lokasi outlet.
        </p>
      </div>

      <fieldset className="onb-q">
        <legend>Tamu memesan dengan cara apa?</legend>
        {CHANNELS.map((c) => {
          const checked = channels.includes(c.value);
          return (
            <label key={c.value} className="onb-opt" data-checked={checked || undefined}>
              <input type="checkbox" name="guestChannels" value={c.value} checked={checked} onChange={(e) => toggle(c.value, e.target.checked)} />
              <span className="onb-box" aria-hidden="true">
                {checked && <Check size={14} strokeWidth={3} />}
              </span>
              <span>
                <span className="onb-opt-title">{c.label}</span>
                <span className="onb-opt-hint">{c.hint}</span>
              </span>
            </label>
          );
        })}
        {/* The answer sets what guests order; the cashier keeps both channels (channelStateFor, PM decision on #355). */}
        <p className="onb-note" aria-live="polite">
          {channels.length === 1 && channels[0] !== "counter_only" ? "Yang tidak dipilih hanya disembunyikan dari tamu. Kasir tetap bisa mencatatnya." : null}
        </p>
        <label className="onb-opt" data-checked={noTakeaway || undefined}>
          <input type="checkbox" name="noTakeaway" checked={noTakeaway} onChange={(e) => toggleNoTakeaway(e.target.checked)} />
          <span className="onb-box" aria-hidden="true">
            {noTakeaway && <Check size={14} strokeWidth={3} />}
          </span>
          <span>
            <span className="onb-opt-title">Toko ini tidak melayani bawa pulang sama sekali</span>
            <span className="onb-opt-hint">Bawa pulang dimatikan, juga di kasir</span>
          </span>
        </label>
      </fieldset>

      <div className="onb-foot">
        {state.error && (
          <p className="admin-error" role="alert">
            {state.error}
          </p>
        )}
        <button type="submit" className="onb-btn" disabled={pending}>
          {pending ? (
            <>
              <ServingSpinner />
              Menyimpan…
            </>
          ) : (
            "Lanjut"
          )}
        </button>
      </div>
    </form>
  );
}
