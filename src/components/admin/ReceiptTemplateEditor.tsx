"use client";

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CreditCard,
  GripVertical,
  Hash,
  ImageIcon,
  ListOrdered,
  Minus,
  Plus,
  QrCode,
  Receipt,
  RotateCcw,
  Sigma,
  Trash2,
  Type,
  Columns2,
} from "lucide-react";
import { ReceiptPaper } from "@/components/printing/ReceiptPaper";
import type { ReceiptDocument } from "@/lib/printing/documents";
import { layoutDocument } from "@/lib/printing/layout";
import { rasterDataUrl, type Raster } from "@/lib/printing/raster";
import {
  DEFAULT_RECEIPT_TEMPLATE,
  REQUIRED_BLOCKS,
  TEMPLATE_LIMITS,
  TEMPLATE_VARIABLES,
  TemplateError,
  newBlockId,
  parseTemplate,
  type ResolvedTemplateBlock,
  type TemplateBlock,
  type TemplateBlockType,
} from "@/lib/printing/template";
import { motionDuration, motionEasing, prefersReducedMotion } from "@/lib/motion";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type SaveAction = (state: ActionState, formData: FormData) => Promise<ActionState>;
export type UploadResult = { id: string; raster: Raster } | { error: string };
type UploadAction = (formData: FormData) => Promise<UploadResult>;

const TYPE_META: Record<TemplateBlockType, { label: string; icon: typeof Type }> = {
  text: { label: "Teks", icon: Type },
  row: { label: "Dua kolom", icon: Columns2 },
  image: { label: "Gambar", icon: ImageIcon },
  divider: { label: "Pemisah", icon: Minus },
  items: { label: "Daftar pesanan", icon: ListOrdered },
  totals: { label: "Total", icon: Sigma },
  payments: { label: "Pembayaran", icon: CreditCard },
  marker: { label: "Penanda utama", icon: Hash },
  qr: { label: "Kode QR", icon: QrCode },
};

const SIZE_LABELS = { small: "Kecil", normal: "Normal", tall: "Tinggi", large: "Besar" } as const;
const ALIGN_LABELS = { left: "Kiri", center: "Tengah", right: "Kanan" } as const;
const WIDTH_LABELS = { small: "Kecil", medium: "Sedang", full: "Penuh" } as const;
const DIVIDER_LABELS = { dash: "Garis - - -", double: "Garis = = =", blank: "Baris kosong" } as const;

const MARK_LABELS = { table: "Meja", buzzer: "Buzzer", queue: "Antrean" } as const;

const VARIABLE_NAMES = new Map(TEMPLATE_VARIABLES.map((v) => [v.key, v.label.split(" (")[0]]));

/** Text as staff read it: {{order_no}} shows as [Nomor pesanan]. */
function readable(text: string): string {
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (token, key: string) => (VARIABLE_NAMES.has(key) ? `[${VARIABLE_NAMES.get(key)}]` : token));
}

function summary(block: TemplateBlock): string {
  switch (block.type) {
    case "text":
      return readable(block.text.split("\n").join(" · ")) || "Teks kosong";
    case "row":
      return `${readable(block.left) || "…"}  |  ${readable(block.right) || "…"}`;
    case "image":
      return block.source === "brand" ? "Logo struk dari Brand" : "Foto sendiri";
    case "divider":
      return DIVIDER_LABELS[block.style];
    case "items":
      return "Nama, jumlah dan harga tiap item";
    case "totals":
      return "Subtotal, diskon, pajak dan total";
    case "payments":
      return "Metode bayar, uang diterima dan kembalian";
    case "marker":
      return `Tercetak besar: ${MARK_LABELS[block.mark]}`;
    case "qr":
      return readable(block.data) || "Isi QR kosong";
  }
}

function newBlock(type: TemplateBlockType): TemplateBlock {
  const id = newBlockId(type);
  switch (type) {
    case "text":
      return { id, type, text: "", align: "center", size: "normal", bold: false };
    case "row":
      return { id, type, left: "", right: "", size: "normal", bold: false };
    case "image":
      return { id, type, source: "brand", imageId: null, width: "full" };
    case "divider":
      return { id, type, style: "dash" };
    case "items":
      return { id, type, size: "normal", showOptions: true, showNotes: true };
    case "totals":
      return { id, type, totalSize: "tall" };
    case "payments":
      return { id, type };
    case "marker":
      return { id, type, mark: "queue" };
    case "qr":
      return { id, type, data: "", size: "medium" };
  }
}

function Segments<T extends string>({
  name,
  value,
  options,
  onChange,
  disabled,
  legend,
}: {
  name: string;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
  disabled: boolean;
  legend: string;
}) {
  return (
    <fieldset className="receipt-field">
      <legend>{legend}</legend>
      <div className="studio-segments">
        {(Object.keys(options) as T[]).map((key) => (
          <label key={key}>
            <input type="radio" name={name} value={key} checked={value === key} onChange={() => onChange(key)} disabled={disabled} />
            <span>{options[key]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (value: boolean) => void; disabled: boolean }) {
  return (
    <label className="studio-switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
      <span className="studio-switch-track" aria-hidden="true" />
      {label}
    </label>
  );
}

interface Target {
  blockId: string;
  field: "text" | "left" | "right" | "data";
  element: HTMLInputElement | HTMLTextAreaElement;
}

export interface ReceiptTemplateEditorProps {
  initialBlocks: TemplateBlock[];
  version: number;
  custom: boolean;
  canEdit: boolean;
  brandLogo: Raster | null;
  uploads: Record<string, Raster>;
  sample: ReceiptDocument;
  timeZone: string;
  saveAction: SaveAction;
  uploadAction: UploadAction;
}

export function ReceiptTemplateEditor(props: ReceiptTemplateEditorProps) {
  const { canEdit, brandLogo, sample, timeZone } = props;
  const [blocks, setBlocks] = useState<TemplateBlock[]>(props.initialBlocks);
  const [uploads, setUploads] = useState<Record<string, Raster>>(props.uploads);
  const [open, setOpen] = useState<string | null>(null);
  const [paper, setPaper] = useState<58 | 80>(58);
  const [scenario, setScenario] = useState<"takeaway" | "dine_in">("takeaway");
  const [dragging, setDragging] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<{ blockId: string; message: string } | null>(null);
  const [announce, setAnnounce] = useState("");
  const target = useRef<Target | null>(null);
  const items = useRef(new Map<string, HTMLLIElement>());
  const positions = useRef(new Map<string, number>());
  const listRef = useRef<HTMLOListElement>(null);

  const problem = useMemo(() => {
    try {
      parseTemplate(blocks, { requireOrderNo: true });
      return null;
    } catch (error) {
      return error instanceof TemplateError ? error.message : "Template tidak terbaca.";
    }
  }, [blocks]);

  const preview = useMemo(() => {
    const resolved = blocks.flatMap((block): ResolvedTemplateBlock[] => {
      if (block.type !== "image") return [block];
      const raster = block.source === "brand" ? brandLogo : block.imageId ? uploads[block.imageId] : undefined;
      return raster ? [{ ...block, raster }] : [];
    });
    const doc: ReceiptDocument =
      scenario === "dine_in"
        ? { ...sample, channel: "dine_in", tableCode: "12", queueNumber: null, buzzerNumber: 7, template: resolved }
        : { ...sample, template: resolved };
    try {
      return layoutDocument(doc, { paperWidthMm: paper, timeZone });
    } catch {
      return [];
    }
  }, [blocks, uploads, brandLogo, sample, scenario, paper, timeZone]);

  // Rows slide to their new place when the order changes (FLIP), unless the viewer asked for less motion.
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const [id, element] of items.current) next.set(id, element.getBoundingClientRect().top);
    if (!prefersReducedMotion()) {
      for (const [id, top] of next) {
        const before = positions.current.get(id);
        const element = items.current.get(id);
        if (before === undefined || !element || id === dragging || Math.abs(before - top) < 1) continue;
        element.animate([{ transform: `translateY(${before - top}px)` }, { transform: "translateY(0)" }], {
          duration: motionDuration.base,
          easing: motionEasing.standard,
        });
      }
    }
    positions.current = next;
  }, [blocks, dragging]);

  function update(id: string, change: Partial<TemplateBlock>) {
    setBlocks((current) => current.map((b) => (b.id === id ? ({ ...b, ...change } as TemplateBlock) : b)));
  }

  function move(id: string, by: number) {
    const from = blocks.findIndex((b) => b.id === id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= blocks.length) return;
    const next = [...blocks];
    const [block] = next.splice(from, 1);
    next.splice(to, 0, block);
    setBlocks(next);
    setAnnounce(`${TYPE_META[block.type].label} dipindah ke posisi ${to + 1} dari ${next.length}.`);
  }

  function remove(id: string) {
    setBlocks((current) => current.filter((b) => b.id !== id));
    if (open === id) setOpen(null);
  }

  function add(type: TemplateBlockType) {
    const block = newBlock(type);
    setBlocks((current) => {
      const at = open ? current.findIndex((b) => b.id === open) + 1 : current.length;
      const next = [...current];
      next.splice(at > 0 ? at : current.length, 0, block);
      return next;
    });
    setOpen(block.id);
  }

  /** Puts a variable where the cursor was in the last text field used, or at the end of the open block's text. */
  function insertVariable(key: string) {
    const token = `{{${key}}}`;
    const t = target.current;
    const block = t ? blocks.find((b) => b.id === t.blockId) : undefined;
    if (!t || !block || !t.element.isConnected) {
      setAnnounce("Klik dulu kolom teks yang mau diisi variabel.");
      return;
    }
    const value = (block as Record<string, unknown>)[t.field] as string;
    const start = t.element.selectionStart ?? value.length;
    const end = t.element.selectionEnd ?? value.length;
    update(t.blockId, { [t.field]: value.slice(0, start) + token + value.slice(end) } as Partial<TemplateBlock>);
    const element = t.element;
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + token.length, start + token.length);
    });
  }

  function remember(blockId: string, field: Target["field"]) {
    return (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      target.current = { blockId, field, element: event.currentTarget };
    };
  }

  // Dragging by the handle: the row follows the pointer's position among the other rows. Positions are
  // read from layout (offsetTop), not from the screen, so rows still sliding into place do not confuse it.
  function startDrag(id: string, event: ReactPointerEvent<HTMLButtonElement>) {
    if (!canEdit || event.button !== 0) return;
    event.preventDefault();
    setDragging(id);
    const onMove = (e: PointerEvent) => {
      // Near the top or bottom of the window the page scrolls, so a block can travel the whole list.
      const edge = 64;
      if (e.clientY < edge) window.scrollBy(0, -Math.ceil((edge - e.clientY) / 4));
      else if (e.clientY > window.innerHeight - edge) window.scrollBy(0, Math.ceil((e.clientY - window.innerHeight + edge) / 4));
      const list = listRef.current;
      if (!list) return;
      const y = e.clientY - list.getBoundingClientRect().top;
      setBlocks((current) => {
        const from = current.findIndex((b) => b.id === id);
        let to = 0;
        current.forEach((b, i) => {
          if (b.id === id) return;
          const el = items.current.get(b.id);
          if (el && y > el.offsetTop + el.offsetHeight / 2) to = i < from ? i + 1 : i;
        });
        if (to === from) return current;
        const next = [...current];
        const [block] = next.splice(from, 1);
        next.splice(to, 0, block);
        return next;
      });
    };
    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      setDragging(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function handleKeys(id: string, event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      move(id, event.key === "ArrowUp" ? -1 : 1);
    }
  }

  async function upload(blockId: string, file: File, style: "photo" | "logo") {
    setUploading(blockId);
    setUploadError(null);
    const form = new FormData();
    form.set("image", file);
    form.set("style", style);
    try {
      const result = await props.uploadAction(form);
      if ("error" in result) setUploadError({ blockId, message: result.error });
      else {
        setUploads((current) => ({ ...current, [result.id]: result.raster }));
        update(blockId, { source: "upload", imageId: result.id });
      }
    } catch {
      setUploadError({ blockId, message: "Upload gagal. Periksa koneksi lalu coba lagi." });
    } finally {
      setUploading(null);
    }
  }

  const has = (type: TemplateBlockType) => blocks.some((b) => b.type === type);
  const images = blocks.filter((b) => b.type === "image").length;
  const full = blocks.length >= TEMPLATE_LIMITS.blocks;

  function fields(block: TemplateBlock) {
    const disabled = !canEdit;
    switch (block.type) {
      case "text":
        return (
          <>
            <label className="receipt-field">
              Isi teks
              <textarea
                rows={Math.min(Math.max(block.text.split("\n").length, 2), 6)}
                value={block.text}
                maxLength={TEMPLATE_LIMITS.text}
                disabled={disabled}
                placeholder="Contoh: Terima kasih, {{customer_name}}!"
                onChange={(e) => update(block.id, { text: e.target.value })}
                onFocus={remember(block.id, "text")}
                onSelect={remember(block.id, "text")}
              />
              <small>Satu baris per enter. Baris yang semua variabelnya kosong tidak dicetak.</small>
            </label>
            <Segments legend="Ukuran huruf" name={`${block.id}-size`} value={block.size} options={SIZE_LABELS} onChange={(size) => update(block.id, { size })} disabled={disabled} />
            <Segments legend="Posisi" name={`${block.id}-align`} value={block.align} options={ALIGN_LABELS} onChange={(align) => update(block.id, { align })} disabled={disabled} />
            <Toggle label="Tebal" checked={block.bold} onChange={(bold) => update(block.id, { bold })} disabled={disabled} />
          </>
        );
      case "row":
        return (
          <>
            <div className="receipt-row-fields">
              <label className="receipt-field">
                Kiri
                <input value={block.left} maxLength={120} disabled={disabled} onChange={(e) => update(block.id, { left: e.target.value })} onFocus={remember(block.id, "left")} onSelect={remember(block.id, "left")} />
              </label>
              <label className="receipt-field">
                Kanan
                <input value={block.right} maxLength={60} disabled={disabled} onChange={(e) => update(block.id, { right: e.target.value })} onFocus={remember(block.id, "right")} onSelect={remember(block.id, "right")} />
              </label>
            </div>
            <Segments
              legend="Ukuran huruf"
              name={`${block.id}-size`}
              value={block.size === "large" ? "normal" : block.size}
              options={{ small: SIZE_LABELS.small, normal: SIZE_LABELS.normal, tall: SIZE_LABELS.tall }}
              onChange={(size) => update(block.id, { size })}
              disabled={disabled}
            />
            <Toggle label="Tebal" checked={block.bold} onChange={(bold) => update(block.id, { bold })} disabled={disabled} />
          </>
        );
      case "image": {
        const raster = block.source === "brand" ? brandLogo : block.imageId ? uploads[block.imageId] : undefined;
        return (
          <>
            <Segments
              legend="Sumber gambar"
              name={`${block.id}-source`}
              value={block.source}
              options={{ brand: "Logo struk dari Brand", upload: "Foto sendiri" }}
              onChange={(source) => update(block.id, { source, imageId: source === "brand" ? null : block.imageId })}
              disabled={disabled}
            />
            {block.source === "brand" && !brandLogo && (
              <p className="studio-notice" data-tone="warning">
                Brand belum punya logo struk. Upload di halaman Brand, atau pilih Foto sendiri.
              </p>
            )}
            {block.source === "upload" && (
              <div className="receipt-upload">
                {(["logo", "photo"] as const).map((style) => (
                  <label key={style} className="admin-button admin-button-quiet receipt-upload-button" aria-disabled={disabled || uploading === block.id}>
                    {style === "logo" ? "Upload logo (hitam-putih tajam)" : "Upload foto (dengan gradasi)"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      disabled={disabled || uploading === block.id}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) void upload(block.id, file, style);
                      }}
                    />
                  </label>
                ))}
                {uploading === block.id && <p role="status">Mengubah gambar untuk printer…</p>}
                {uploadError?.blockId === block.id && <p className="admin-error">{uploadError.message}</p>}
              </div>
            )}
            {raster && (
              // eslint-disable-next-line @next/next/no-img-element -- a generated bitmap
              <img className="receipt-thumb" src={rasterDataUrl(raster)} alt="Gambar seperti yang dicetak printer" />
            )}
            <Segments legend="Lebar" name={`${block.id}-width`} value={block.width} options={WIDTH_LABELS} onChange={(width) => update(block.id, { width })} disabled={disabled} />
          </>
        );
      }
      case "divider":
        return <Segments legend="Bentuk" name={`${block.id}-style`} value={block.style} options={DIVIDER_LABELS} onChange={(style) => update(block.id, { style })} disabled={disabled} />;
      case "items":
        return (
          <>
            <Segments legend="Ukuran nama item" name={`${block.id}-size`} value={block.size} options={{ normal: "Normal", tall: "Tinggi" }} onChange={(size) => update(block.id, { size })} disabled={disabled} />
            <Toggle label="Tampilkan pilihan tambahan (topping, level, dll.)" checked={block.showOptions} onChange={(showOptions) => update(block.id, { showOptions })} disabled={disabled} />
            <Toggle label="Tampilkan catatan item" checked={block.showNotes} onChange={(showNotes) => update(block.id, { showNotes })} disabled={disabled} />
          </>
        );
      case "totals":
        return (
          <Segments
            legend="Ukuran TOTAL"
            name={`${block.id}-size`}
            value={block.totalSize}
            options={{ normal: "Normal", tall: "Tinggi", large: "Besar" }}
            onChange={(totalSize) => update(block.id, { totalSize })}
            disabled={disabled}
          />
        );
      case "payments":
        return <p className="receipt-hint">Tercetak kalau pesanan sudah dibayar. Sisa tagihan tampil sebagai BELUM DIBAYAR.</p>;
      case "marker":
        return (
          <>
            <Segments legend="Penanda utama" name={`${block.id}-mark`} value={block.mark} options={MARK_LABELS} onChange={(mark) => update(block.id, { mark })} disabled={disabled} />
            <p className="receipt-hint">Tercetak besar di struk. Kalau kosong, dipakai urutan Buzzer, Meja, lalu Antrean. Nomor pesanan tetap tercetak.</p>
          </>
        );
      case "qr":
        return (
          <>
            <label className="receipt-field">
              Tautan atau teks
              <input
                value={block.data}
                maxLength={TEMPLATE_LIMITS.qr}
                disabled={disabled}
                placeholder="https://… atau {{website}}"
                onChange={(e) => update(block.id, { data: e.target.value })}
                onFocus={remember(block.id, "data")}
                onSelect={remember(block.id, "data")}
              />
              <small>Misalnya tautan survei, Instagram, atau menu online.</small>
            </label>
            <Segments legend="Ukuran" name={`${block.id}-size`} value={block.size} options={{ small: "Kecil", medium: "Sedang", large: "Besar" }} onChange={(size) => update(block.id, { size })} disabled={disabled} />
          </>
        );
    }
  }

  const groups = ["Toko", "Pesanan", "Media sosial"] as const;

  return (
    <div className="receipt-editor">
      <div className="receipt-editor-main">
        <section className="studio-section receipt-variables" aria-labelledby="judul-variabel">
          <h2 id="judul-variabel">Variabel</h2>
          <p className="receipt-hint">Seret ke kolom teks, atau klik untuk menaruhnya di posisi kursor. Isinya diambil dari pesanan saat struk dicetak.</p>
          {groups.map((group) => (
            <div key={group} className="receipt-variable-group">
              <h3>{group}</h3>
              <ul>
                {TEMPLATE_VARIABLES.filter((v) => v.group === group).map((v) => (
                  <li key={v.key}>
                    <button
                      type="button"
                      className="receipt-chip"
                      draggable={canEdit}
                      disabled={!canEdit}
                      title={v.label}
                      aria-label={`Sisipkan ${v.label}`}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", `{{${v.key}}}`);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => insertVariable(v.key)}
                    >
                      {v.label.split(" (")[0]}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>

        <section className="studio-section" aria-labelledby="judul-blok">
          <header className="receipt-blocks-head">
            <div>
              <h2 id="judul-blok">Susunan struk</h2>
              <p className="receipt-hint">Seret pegangan untuk mengubah urutan, atau fokus pegangannya lalu tekan panah atas/bawah.</p>
            </div>
          </header>
          <div className="receipt-add" role="group" aria-label="Tambah blok">
            {(["text", "row", "image", "divider", "marker", "qr"] as const).map((type) => {
              const Icon = TYPE_META[type].icon;
              const blocked = full || (type === "image" && images >= TEMPLATE_LIMITS.images);
              return (
                <button key={type} type="button" className="receipt-add-button" onClick={() => add(type)} disabled={!canEdit || blocked}>
                  <Plus size={14} className="receipt-add-plus" aria-hidden="true" />
                  <Icon size={16} aria-hidden="true" />
                  {TYPE_META[type].label}
                </button>
              );
            })}
            {(["items", "totals", "payments"] as const)
              .filter((type) => !has(type))
              .map((type) => {
                const Icon = TYPE_META[type].icon;
                return (
                  <button key={type} type="button" className="receipt-add-button" data-missing onClick={() => add(type)} disabled={!canEdit || full}>
                    <Plus size={14} className="receipt-add-plus" aria-hidden="true" />
                    <Icon size={16} aria-hidden="true" />
                    {TYPE_META[type].label}
                  </button>
                );
              })}
          </div>

          <ol className="receipt-blocks" ref={listRef}>
            {blocks.map((block, index) => {
              const meta = TYPE_META[block.type];
              const Icon = meta.icon;
              const required = REQUIRED_BLOCKS.includes(block.type);
              const expanded = open === block.id;
              return (
                <li
                  key={block.id}
                  ref={(el) => {
                    if (el) items.current.set(block.id, el);
                    else items.current.delete(block.id);
                  }}
                  className="receipt-block"
                  data-dragging={dragging === block.id || undefined}
                  data-open={expanded || undefined}
                >
                  <div className="receipt-block-head">
                    <button
                      type="button"
                      className="receipt-handle"
                      aria-label={`Geser ${meta.label}, posisi ${index + 1} dari ${blocks.length}`}
                      disabled={!canEdit}
                      onPointerDown={(e) => startDrag(block.id, e)}
                      onKeyDown={(e) => handleKeys(block.id, e)}
                    >
                      <GripVertical size={18} aria-hidden="true" />
                    </button>
                    <button type="button" className="receipt-block-title" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : block.id)}>
                      <span className="receipt-block-icon" aria-hidden="true">
                        <Icon size={16} />
                      </span>
                      <span>
                        <strong>{meta.label}</strong>
                        <small>{summary(block)}</small>
                      </span>
                      <ChevronDown size={18} className="receipt-chevron" aria-hidden="true" />
                    </button>
                    <div className="receipt-block-actions">
                      <button type="button" aria-label={`Naikkan ${meta.label}`} onClick={() => move(block.id, -1)} disabled={!canEdit || index === 0}>
                        <ArrowUp size={16} aria-hidden="true" />
                      </button>
                      <button type="button" aria-label={`Turunkan ${meta.label}`} onClick={() => move(block.id, 1)} disabled={!canEdit || index === blocks.length - 1}>
                        <ArrowDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={required ? `${meta.label} wajib ada di struk` : `Hapus ${meta.label}`}
                        title={required ? "Wajib ada di struk" : undefined}
                        onClick={() => remove(block.id)}
                        disabled={!canEdit || required}
                        data-danger
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {expanded && <div className="receipt-block-body">{fields(block)}</div>}
                </li>
              );
            })}
          </ol>
          <p className="sr-only" role="status" aria-live="polite">
            {announce}
          </p>
        </section>
      </div>

      <aside className="receipt-editor-preview" aria-labelledby="judul-pratinjau">
        <div className="receipt-preview-card">
          <header>
            <h2 id="judul-pratinjau">
              <Receipt size={18} aria-hidden="true" /> Pratinjau
            </h2>
            <p className="receipt-hint">Pesanan contoh dari menu Anda. Hasil cetak memakai data pesanan sebenarnya.</p>
          </header>
          <div className="receipt-preview-controls">
            <Segments legend="Kertas" name="paper" value={String(paper) as "58" | "80"} options={{ "58": "58 mm", "80": "80 mm" }} onChange={(v) => setPaper(v === "80" ? 80 : 58)} disabled={false} />
            <Segments
              legend="Contoh pesanan"
              name="scenario"
              value={scenario}
              options={{ takeaway: "Bawa pulang", dine_in: "Makan di meja" }}
              onChange={setScenario}
              disabled={false}
            />
          </div>
          <ReceiptPaper blocks={preview} paperWidthMm={paper} label="Pratinjau struk" />
        </div>

        <ActionForm action={props.saveAction} className="receipt-save" aria-label="Simpan template struk">
          <input type="hidden" name="blocks" value={JSON.stringify(blocks)} />
          <input type="hidden" name="version" value={props.version} />
          {problem && (
            <p className="studio-notice" data-tone="warning" role="alert">
              {problem}
            </p>
          )}
          <div className="receipt-save-actions">
            {canEdit && !problem && <SubmitButton>Simpan struk</SubmitButton>}
            {canEdit && (
              <button
                type="button"
                className="admin-button admin-button-quiet"
                onClick={() => {
                  setBlocks(DEFAULT_RECEIPT_TEMPLATE.map((b) => ({ ...b })));
                  setOpen(null);
                  setAnnounce("Susunan kembali ke template utama. Simpan untuk memakainya.");
                }}
              >
                <RotateCcw size={16} aria-hidden="true" /> Pakai template utama
              </button>
            )}
          </div>
          <p className="receipt-hint">
            {props.custom ? "Berlaku untuk semua toko begitu disimpan." : "Saat ini semua toko memakai template utama Servana."}
          </p>
        </ActionForm>
      </aside>
    </div>
  );
}
