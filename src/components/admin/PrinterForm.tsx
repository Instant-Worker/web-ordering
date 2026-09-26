"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";
import { printsReceipts, type PrinterRole } from "@/lib/printing/roles";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface PrinterFormValues {
  id: string | null;
  name: string;
  role: PrinterRole;
  driver: string;
  connection: string;
  address: string | null;
  paperWidthMm: 58 | 80;
  copies: number;
  isActive: boolean;
  opensDrawer: boolean;
  acceptUnconfirmed: boolean;
  deviceId: string | null;
}

interface PrinterFormProps {
  action: Action;
  storeId: string;
  printer: PrinterFormValues | null;
  drivers: {
    value: string;
    label: string;
    connections: { value: string; label: string }[];
  }[];
  devices: { id: string; name: string; disabled: boolean }[];
  canWrite: boolean;
}

const ROLES = [
  { value: "receipt", label: "Struk kasir" },
  { value: "kitchen", label: "Dapur" },
  { value: "receipt_kitchen", label: "Struk + dapur" },
  { value: "label", label: "Label" },
] as const satisfies readonly { value: PrinterRole; label: string }[];

const ADDRESS_HINT: Record<string, { label: string; placeholder: string; help: string }> = {
  bluetooth: {
    label: "Alamat Bluetooth",
    placeholder: "00:11:22:AA:BB:CC",
    help: "Tertera di cetakan tes printer atau di pengaturan Bluetooth tablet.",
  },
  lan: {
    label: "Alamat IP",
    placeholder: "192.168.1.50:9100",
    help: "Port bawaan 9100. Atur IP tetap di router agar alamat tidak berubah.",
  },
  usb: {
    label: "Nama USB (opsional)",
    placeholder: "Kosongkan untuk printer USB pertama",
    help: "Isi hanya jika ada lebih dari satu printer USB di tablet.",
  },
};

const EMPTY: PrinterFormValues = {
  id: null,
  name: "",
  role: "receipt",
  driver: "escpos",
  connection: "bluetooth",
  address: null,
  paperWidthMm: 58,
  copies: 1,
  isActive: true,
  opensDrawer: false,
  acceptUnconfirmed: true,
  deviceId: null,
};

/**
 * Add or edit one printer. The connection list follows the chosen brand, and the address and device fields
 * follow the connection, so staff only see what that printer needs. The server checks the same rules.
 */
export function PrinterForm({ action, storeId, printer, drivers, devices, canWrite }: PrinterFormProps) {
  const start = printer ?? EMPTY;
  const [driver, setDriver] = useState(start.driver);
  const [connection, setConnection] = useState(start.connection);
  const [role, setRole] = useState(start.role);
  const connections = drivers.find((d) => d.value === driver)?.connections ?? [];
  const hint = ADDRESS_HINT[connection];
  const deviceRequired = connection !== "lan";
  const key = start.id ?? "baru";

  return (
    <ActionForm
      action={action}
      className="admin-form studio-printer-form"
      resetOnSave={!printer}
      aria-label={printer ? `Printer ${printer.name}` : "Printer baru"}
    >
      <input type="hidden" name="storeId" value={storeId} />
      {printer && <input type="hidden" name="printerId" value={printer.id ?? ""} />}
      <div className="studio-form-grid">
        <label>
          Nama printer
          <input name="name" defaultValue={start.name} maxLength={60} required placeholder="Printer kasir" disabled={!canWrite} />
        </label>
        <fieldset className="studio-printer-roles">
          <legend>Fungsi</legend>
          <div className="studio-segments">
            {ROLES.map((r) => (
              <label key={r.value}>
                <input
                  type="radio"
                  name="role"
                  value={r.value}
                  checked={role === r.value}
                  onChange={() => setRole(r.value)}
                  disabled={!canWrite}
                />
                <span>{r.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label>
          Merek atau jenis
          <select
            name="driver"
            value={driver}
            onChange={(event) => {
              const next = event.target.value;
              setDriver(next);
              const allowed = drivers.find((d) => d.value === next)?.connections ?? [];
              if (!allowed.some((c) => c.value === connection)) setConnection(allowed[0]?.value ?? "");
            }}
            disabled={!canWrite}
          >
            {drivers.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Sambungan
          <select
            name="connection"
            value={connection}
            onChange={(event) => setConnection(event.target.value)}
            disabled={!canWrite || connections.length < 2}
          >
            {connections.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          {connections.length < 2 && <input type="hidden" name="connection" value={connection} />}
        </label>
        {hint && (
          <label key={`${key}-${connection}`} className="studio-reveal">
            {hint.label}
            <input
              name="address"
              defaultValue={start.connection === connection ? (start.address ?? "") : ""}
              placeholder={hint.placeholder}
              maxLength={100}
              required={connection !== "usb"}
              autoCapitalize="characters"
              spellCheck={false}
              disabled={!canWrite}
            />
            <small>{hint.help}</small>
          </label>
        )}
        <label>
          {deviceRequired ? "Dipakai lewat perangkat" : "Perangkat (opsional)"}
          <select name="deviceId" defaultValue={start.deviceId ?? ""} required={deviceRequired} disabled={!canWrite}>
            <option value="">{deviceRequired ? "Pilih perangkat kasir" : "Perangkat mana saja di toko"}</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id} disabled={d.disabled}>
                {d.name}
                {d.disabled ? " (nonaktif)" : ""}
              </option>
            ))}
          </select>
          <small>
            {deviceRequired
              ? "Printer ini tersambung langsung ke satu tablet atau mesin kasir."
              : "Printer jaringan bisa dipakai semua perangkat di toko ini."}
          </small>
        </label>
        <fieldset>
          <legend>Lebar kertas</legend>
          <div className="studio-segments">
            {[58, 80].map((w) => (
              <label key={w}>
                <input type="radio" name="paperWidthMm" value={w} defaultChecked={start.paperWidthMm === w} disabled={!canWrite} />
                <span>{w} mm</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label>
          Jumlah salinan
          <input name="copies" type="number" min={1} max={5} defaultValue={start.copies} required disabled={!canWrite} />
        </label>
      </div>
      <div className="studio-printer-switches">
        <label className="studio-switch">
          <input type="checkbox" name="isActive" defaultChecked={start.isActive} disabled={!canWrite} />
          <span className="studio-switch-track" aria-hidden="true" />
          Printer aktif
        </label>
        {printsReceipts(role) && (
          <label className="studio-switch studio-reveal">
            <input type="checkbox" name="opensDrawer" defaultChecked={start.opensDrawer} disabled={!canWrite} />
            <span className="studio-switch-track" aria-hidden="true" />
            Laci kas terbuka saat struk tunai dicetak
          </label>
        )}
        {driver === "escpos" && (
          <label className="studio-switch studio-reveal">
            <input
              type="checkbox"
              name="acceptUnconfirmed"
              defaultChecked={start.acceptUnconfirmed}
              disabled={!canWrite}
              aria-describedby={`${key}-unconfirmed-help`}
            />
            <span className="studio-switch-track" aria-hidden="true" />
            <span>
              Anggap tercetak begitu terkirim
              <small id={`${key}-unconfirmed-help`} className="studio-switch-help">
                Kebanyakan printer ESC/POS tidak bisa memberi tahu bahwa kertas sudah keluar. Kalau dimatikan, kasir harus
                memastikan setiap cetakan.
              </small>
            </span>
          </label>
        )}
      </div>
      {canWrite && (
        <div className="studio-form-actions">
          <SubmitButton>{printer ? "Simpan printer" : "Tambah printer"}</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}
