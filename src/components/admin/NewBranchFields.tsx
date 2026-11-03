"use client";

import { useContext, useState } from "react";
import { ActionStateContext, SubmitButton } from "./ActionForm";
import { TABLES_ON_CREATE_MAX, TIMEZONE_NAMES, timezoneFromAddress } from "@/lib/stores/branch";

export interface BranchSource {
  id: string;
  name: string;
  timezone: string;
  dineIn: boolean;
  takeaway: boolean;
}

/**
 * The fields of the one-screen "Cabang baru" form (design cb-2). The zone and the QR line follow what
 * staff type; the server derives the same values again (ADR-059).
 */
/** What "Salin dari cabang X" brings for this account: labels of the groups copied and the ones it may not copy. */
export interface BranchCopyScope {
  copied: string[];
  skipped: { label: string; reason: string }[];
}

export function NewBranchFields({ sources, creationKey, scope }: { sources: BranchSource[]; creationKey: string; scope: BranchCopyScope }) {
  const state = useContext(ActionStateContext);
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? "");
  const [address, setAddress] = useState("");
  const [tables, setTables] = useState("");
  const source = sources.find((s) => s.id === sourceId) ?? null;
  const [dineIn, setDineIn] = useState(source ? source.dineIn : true);
  const [takeaway, setTakeaway] = useState(source ? source.takeaway : true);
  const [noTakeaway, setNoTakeaway] = useState(false);
  const zone = timezoneFromAddress(address, source?.timezone ?? "Asia/Jakarta");
  const count = /^\d{1,3}$/.test(tables.trim()) ? Number(tables.trim()) : 0;
  const error = (name: string) => (state.error && state.field === name ? state.error : null);

  const pick = (id: string) => {
    setSourceId(id);
    const next = sources.find((s) => s.id === id);
    if (next) {
      setDineIn(next.dineIn);
      setTakeaway(next.takeaway);
      if (next.takeaway) setNoTakeaway(false);
    }
  };

  return (
    <>
      <input type="hidden" name="creationKey" value={creationKey} />
      <label className="cabang-field">
        Nama cabang
        <input name="name" required maxLength={120} autoComplete="off" placeholder="mis. Cabang Pajajaran" aria-invalid={error("name") ? true : undefined} />
      </label>
      <label className="cabang-field">
        Alamat
        <input name="address" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Jalan, kota, provinsi" aria-describedby="cabang-zona" />
        <small id="cabang-zona" className="admin-muted">
          Zona waktu diambil dari alamat ({TIMEZONE_NAMES[zone] ?? zone}). Kode cabang dibuat otomatis.
        </small>
      </label>

      <fieldset className="cabang-start">
        <legend>Mulai dari</legend>
        <div className="studio-choice-list">
          {sources.length > 0 && (
            <label className="studio-choice">
              <input type="radio" name="start" value="copy" checked={sourceId !== ""} onChange={() => pick(sources[0].id)} />
              <span>
                <strong>Salin dari {source?.name ?? sources[0].name}</strong>
                <small>
                  {scope.copied.length ? `${scope.copied.join(", ")}.` : "Tidak ada bagian yang bisa disalin dengan akun ini."} Meja, QR dan kasir tidak ikut.
                </small>
                {scope.skipped.length > 0 && (
                  <small className="cabang-skipped">
                    Tidak ikut, karena akun Anda tidak punya izinnya:{" "}
                    {scope.skipped.map((s) => `${s.label.toLowerCase()} (${s.reason.replace(/\.$/, "").toLowerCase()})`).join(", ")}. Bagian ini memakai pengaturan
                    bawaan merchant.
                  </small>
                )}
              </span>
            </label>
          )}
          {sources.length > 1 && sourceId !== "" && (
            <label className="cabang-field cabang-source">
              Cabang sumber
              <select value={sourceId} onChange={(e) => pick(e.target.value)}>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="studio-choice">
            <input type="radio" name="start" value="empty" checked={sourceId === ""} onChange={() => setSourceId("")} />
            <span>
              <strong>Mulai kosong</strong>
              <small>Semua diatur sendiri setelah dibuat.</small>
            </span>
          </label>
        </div>
        <input type="hidden" name="source" value={sourceId} />
        <small className="admin-muted">Menu (item, kategori, pilihan tamu) sudah dipakai bersama semua cabang, jadi tidak perlu disalin.</small>
      </fieldset>

      <fieldset className="cabang-ways">
        <legend>Cara pesan</legend>
        <label className="studio-switch studio-switch-row">
          <input type="checkbox" name="dineIn" checked={dineIn} onChange={(e) => setDineIn(e.target.checked)} />
          <span className="studio-switch-track" aria-hidden="true" />
          Scan QR di meja
        </label>
        <label className="studio-switch studio-switch-row">
          <input
            type="checkbox"
            name="takeaway"
            checked={takeaway}
            onChange={(e) => {
              setTakeaway(e.target.checked);
              if (e.target.checked) setNoTakeaway(false);
            }}
          />
          <span className="studio-switch-track" aria-hidden="true" />
          Bawa pulang
        </label>
        {/* The two ways set what guests order; the cashier keeps both unless the store does no takeaway (#355). */}
        <small className="admin-muted">Yang tidak dipilih hanya disembunyikan dari tamu. Kasir tetap bisa mencatatnya.</small>
        <label className="studio-choice">
          <input
            type="checkbox"
            name="noTakeaway"
            checked={noTakeaway}
            onChange={(e) => {
              setNoTakeaway(e.target.checked);
              if (e.target.checked) setTakeaway(false);
            }}
          />
          <span>Toko ini tidak melayani bawa pulang sama sekali</span>
        </label>
      </fieldset>

      {dineIn && (
        <label className="cabang-field">
          Jumlah meja
          <input
            name="tables"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={3}
            value={tables}
            onChange={(e) => setTables(e.target.value)}
            className="cabang-count"
            aria-describedby="cabang-meja"
          />
          <small id="cabang-meja" className="admin-muted">
            {count > 0 && count <= TABLES_ON_CREATE_MAX
              ? `QR untuk ${count} meja langsung jadi dan siap dicetak.`
              : `Isi 0 sampai ${TABLES_ON_CREATE_MAX}; 0 berarti belum ada meja. Meja bisa ditambah nanti di tab Meja & QR.`}
          </small>
        </label>
      )}

      <div className="cabang-submit">
        <SubmitButton>Buat cabang</SubmitButton>
      </div>
    </>
  );
}
