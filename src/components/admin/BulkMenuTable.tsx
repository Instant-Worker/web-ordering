"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { applyBulkAction, buildBulkOpsAction, discardAiSuggestionAction, previewBulkAction, type BarRequest } from "@/app/admin/(app)/m/[merchant]/menu/bulk/actions";
import { BULK_COLUMN_HELP, BULK_OFFLINE_NOTICE, BULK_RULES_HELP } from "@/lib/menu/bulk-help";
import { confirmOps, countEdited, editsToOps, opsToEdits, parsePercent, parsePriceText, storeKey, tidy, type Edits, type Names, type RowEdit } from "@/lib/menu/bulk-edits";
import { formatIdr } from "@/lib/ordering/cart";
import { previewPriceRule, type PriceRule } from "@/lib/menu/price-rule";
import type { BulkRowOp } from "@/server/menu/bulk/ops";
import type { ApplyResult } from "@/server/menu/bulk/service";
import type { MenuTable, MenuTableRow } from "@/server/menu/bulk/table";
import type { AiSuggestion } from "@/server/menu/bulk/suggestions";
import type { BulkBatchEntry } from "@/server/menu/bulk/undo";
import { BulkHistory } from "./BulkHistory";
import { BulkPaste } from "./BulkPaste";
import { BulkReview, type ReviewState } from "./BulkReview";

/**
 * The menu as a table or as cards (ORD2-09, board «ROB U1»). Everything typed stays here, in the browser, until
 * «Tinjau perubahan»; the server then shows the diff and only «Terapkan» saves. A cell that differs from what is saved
 * has a yellow frame and the words «tadinya …». Every cell is reachable by keyboard (arrows, Tab, Enter, Esc) and a
 * change is announced to a screen reader.
 */

type Panel = null | "price" | "soldout" | "move" | "copy";
interface Source {
  source: "table" | "paste" | "csv" | "ai";
  ops: BulkRowOp[];
  suggestionId?: string;
  key: string;
}

export function BulkMenuTable({
  slug,
  table,
  batches,
  suggestions,
  canUndo,
}: {
  slug: string;
  table: MenuTable;
  batches: BulkBatchEntry[];
  suggestions: AiSuggestion[];
  canUndo: boolean;
}) {
  const router = useRouter();
  const [edits, setEdits] = useState<Edits>({});
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [storeId, setStoreId] = useState(table.stores[0]?.storeId ?? "");
  const [view, setView] = useState<"tabel" | "kartu">("tabel");
  const [narrow, setNarrow] = useState(false);
  const [online, setOnline] = useState(true);
  const [panel, setPanel] = useState<Panel>(null);
  const [showPaste, setShowPaste] = useState(false);
  const [help, setHelp] = useState(false);
  const [tourSeen, setTourSeen] = useState(true);
  const [announcement, setAnnouncement] = useState("");
  const [review, setReview] = useState<(ReviewState & Source) | null>(null);
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const topRef = useRef<HTMLDivElement>(null);

  const rowsById = useMemo(() => new Map(table.rows.map((r) => [r.id, r])), [table.rows]);
  const names: Names = useMemo(
    () => ({ categories: new Map(table.categories.map((c) => [c.id, c.name])), stores: new Map(table.stores.map((s) => [s.storeId, s.name])) }),
    [table.categories, table.stores],
  );
  const store = table.stores.find((s) => s.storeId === storeId);
  const edited = countEdited(edits);
  const canEditAny = Object.values(table.editable).some(Boolean);
  const readOnlyHere = view === "tabel" && narrow;
  const can = (column: keyof MenuTable["editable"]) => table.editable[column] && !readOnlyHere;

  useEffect(() => {
    const media = window.matchMedia("(max-width: 720px)");
    const sync = () => {
      setNarrow(media.matches);
      if (media.matches) setView("kartu");
    };
    sync();
    media.addEventListener("change", sync);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    (navigator.onLine ? on : off)();
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const readTour = () => {
      try {
        setTourSeen(localStorage.getItem("bulk-tour-seen") === "1");
      } catch {
        setTourSeen(false);
      }
    };
    readTour();
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  // Leaving with unsaved edits asks first (the browser's own question).
  useEffect(() => {
    if (!edited) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [edited]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return table.rows.filter((r) => (!q || r.name.toLowerCase().includes(q) || (r.sku ?? "").toLowerCase().includes(q)) && (!categoryFilter || r.categoryIds.includes(categoryFilter)) && (!onlyChanged || edits[r.id]));
  }, [table.rows, query, categoryFilter, onlyChanged, edits]);

  // ---- edits
  const change = (row: MenuTableRow, patch: Partial<RowEdit>, said?: string) => {
    setEdits((current) => tidy({ ...current, [row.id]: { ...current[row.id], ...patch } }, rowsById));
    if (said) setAnnouncement(said);
  };
  const changeCell = (row: MenuTableRow, key: string, patch: { price?: number | null; isAvailable?: boolean }, said?: string) =>
    change(row, { stores: { ...edits[row.id]?.stores, [key]: { ...edits[row.id]?.stores?.[key], ...patch } } }, said);

  const toggleSelected = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allVisibleSelected = visible.length > 0 && visible.every((r) => selected.has(r.id));

  const discardAll = () => {
    if (!window.confirm(`Buang ${edited} item yang diubah? Perubahan di layar hilang.`)) return;
    setEdits({});
    setAnnouncement("Semua perubahan di layar dibuang.");
  };

  // ---- review
  const startReview = (source: Source["source"], ops: BulkRowOp[], suggestionId?: string, prior?: ReviewState["preview"]) => {
    setReviewError(null);
    setResult(null);
    setConfirmed(new Set());
    const key = crypto.randomUUID();
    if (prior) {
      setReview({ source, ops, suggestionId, key, preview: prior });
      return;
    }
    start(async () => {
      const answer = await previewBulkAction(slug, source, ops);
      if (!answer.ok) return setNotice(answer.error);
      setReview({ source, ops, suggestionId, key, preview: answer.data });
      topRef.current?.scrollIntoView?.({ block: "start" });
    });
  };

  const reviewTable = () => {
    const ops = editsToOps(edits, table.rows);
    if (ops.length === 0) return setNotice("Belum ada yang diubah.");
    setNotice(null);
    startReview("table", ops);
  };

  const confirmRow = (dishId: string) => {
    if (!review) return;
    const next = new Set(confirmed);
    if (next.has(dishId)) next.delete(dishId);
    else next.add(dishId);
    setConfirmed(next);
    start(async () => {
      const answer = await previewBulkAction(slug, review.source, confirmOps(review.ops, next));
      if (answer.ok) setReview({ ...review, preview: answer.data });
      else setReviewError(answer.error);
    });
  };

  const apply = () => {
    if (!review) return;
    setReviewError(null);
    const ops = confirmOps(review.ops, confirmed);
    const expected = review.preview.rows.map((r) => ({ rowRef: r.rowRef, changes: r.changes.map((c) => ({ field: c.field, storeId: c.storeId, channel: c.channel, before: c.before })) }));
    start(async () => {
      const answer = await applyBulkAction(slug, { source: review.source, ops, expected, previewHash: review.preview.hash, idempotencyKey: review.key, suggestionId: review.suggestionId });
      if (!answer.ok) return setReviewError(answer.error);
      setResult(answer.data);
      const moved = new Set(answer.data.conflicts.map((c) => c.rowRef));
      const done = new Set(review.preview.rows.filter((r) => r.status === "ready" && !moved.has(r.rowRef) && r.dishId).map((r) => r.dishId!));
      setEdits((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !done.has(id))));
      setSelected(new Set());
      setAnnouncement(`${answer.data.applied} item disimpan.`);
      router.refresh();
    });
  };

  const closeReview = () => {
    setReview(null);
    setResult(null);
    setReviewError(null);
  };

  const discardSuggestion = () => {
    if (!review?.suggestionId) return;
    start(async () => {
      const answer = await discardAiSuggestionAction(slug, review.suggestionId!);
      if (!answer.ok) return setReviewError(answer.error);
      closeReview();
      router.refresh();
    });
  };

  // ---- bulk bar
  const runBar = (request: BarRequest) =>
    start(async () => {
      const answer = await buildBulkOpsAction(slug, request);
      if (!answer.ok) return setNotice(answer.error);
      setEdits((current) => tidy(opsToEdits(answer.data.ops, current), rowsById));
      const skipped = answer.data.skipped.map((s) => s.message);
      setNotice(`${answer.data.ops.length} item diubah di layar.${skipped.length ? ` ${skipped.length} dilewati: ${skipped.slice(0, 3).join(" ")}` : ""} Belum tersimpan; tekan Tinjau perubahan.`);
      setAnnouncement(`${answer.data.ops.length} item diubah di layar, belum tersimpan.`);
      setPanel(null);
    });

  // ---- keyboard: arrows move between cells, Enter goes down, Escape puts the cell back
  const onGridKey = (e: KeyboardEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    const r = el.dataset.r;
    const c = el.dataset.c;
    if (r === undefined || c === undefined || !(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    const move = (dr: number, dc: number) => {
      const next = e.currentTarget.querySelector<HTMLElement>(`[data-r="${Number(r) + dr}"][data-c="${Number(c) + dc}"]`);
      if (next) { e.preventDefault(); next.focus(); if (next instanceof HTMLInputElement && next.type === "text") next.select(); }
    };
    if (e.key === "ArrowDown" || e.key === "Enter") move(1, 0);
    else if (e.key === "ArrowUp") move(-1, 0);
    else if (e.key === "ArrowRight" && el instanceof HTMLInputElement && (el.type === "checkbox" || el.selectionStart === el.value.length)) move(0, 1);
    else if (e.key === "ArrowLeft" && el instanceof HTMLInputElement && (el.type === "checkbox" || el.selectionStart === 0)) move(0, -1);
  };

  // ---- cells
  const was = (text: string) => <span className="bulk-was">tadinya {text}</span>;

  const nameField = (row: MenuTableRow, ri: number) => {
    const value = edits[row.id]?.name ?? row.name;
    return can("name") ? (
      <>
        <input data-r={ri} data-c={1} type="text" aria-label={`Nama ${row.name}`} aria-describedby={`help-name`} className={`bulk-input${edits[row.id]?.name !== undefined ? " bulk-changed" : ""}`} value={value} maxLength={120}
          onChange={(e) => change(row, { name: e.target.value }, e.target.value.trim() ? undefined : "Nama tidak boleh kosong")}
          onKeyDown={(e) => { if (e.key === "Escape") change(row, { name: row.name }); }} />
        {edits[row.id]?.name !== undefined ? was(row.name) : null}
        {!value.trim() ? <span className="admin-error" role="alert">Nama tidak boleh kosong.</span> : null}
      </>
    ) : <span>{row.name}</span>;
  };

  const priceInput = (label: string, saved: number | null, current: number | null | undefined, onValue: (v: number | null, said: string) => void, ri: number, ci: number, allowFollow: boolean, canEdit: boolean) => {
    const changed = current !== undefined && current !== saved;
    const shown = current === undefined ? saved : current;
    const text = shown === null ? "" : String(shown);
    return canEdit ? (
      <PriceInput key={`${label}-${shown}`} label={label} text={text} placeholder={allowFollow ? "ikut dasar" : ""} changed={changed} ri={ri} ci={ci}
        onCommit={(v) => onValue(v, `${label} diubah dari ${saved === null ? "ikut harga dasar" : formatIdr(saved)} menjadi ${v === null ? "ikut harga dasar" : formatIdr(v)}`)}
        allowEmpty={allowFollow} onRevert={() => onValue(saved, "")} />
    ) : <span>{saved === null ? "ikut dasar" : formatIdr(saved)}</span>;
  };

  const priceField = (row: MenuTableRow, ri: number) => (
    <>
      {priceInput(`Harga dasar ${row.name}`, row.basePrice, edits[row.id]?.basePrice, (v, said) => v !== null && change(row, { basePrice: v }, said || undefined), ri, 2, false, can("basePrice"))}
      {edits[row.id]?.basePrice !== undefined ? was(formatIdr(row.basePrice)) : null}
    </>
  );

  const activeField = (row: MenuTableRow, ri: number) => {
    const value = edits[row.id]?.isActive ?? row.isActive;
    return can("isActive") ? (
      <label className={`bulk-switch${edits[row.id]?.isActive !== undefined ? " bulk-changed" : ""}`}>
        <input data-r={ri} data-c={3} type="checkbox" checked={value} onChange={(e) => change(row, { isActive: e.target.checked }, `${row.name} ${e.target.checked ? "ditampilkan" : "disembunyikan"} dari menu`)} />
        <span>{value ? "Tampil" : "Disembunyikan"}</span>
        {edits[row.id]?.isActive !== undefined ? was(row.isActive ? "Tampil" : "Disembunyikan") : null}
      </label>
    ) : <span>{value ? "Tampil" : "Disembunyikan"}</span>;
  };

  const categoryField = (row: MenuTableRow, ri: number) => {
    const single = row.categoryIds.length <= 1;
    const current = edits[row.id]?.categoryId ?? row.categoryIds[0] ?? "";
    if (!can("categoryIds") || !single) return <span>{row.categoryIds.map((id) => names.categories.get(id)).join(", ") || "Tanpa kategori"}{!single && can("categoryIds") ? " (diubah di editor item)" : ""}</span>;
    return (
      <>
        <select data-r={ri} data-c={4} aria-label={`Kategori ${row.name}`} className={`bulk-input${edits[row.id]?.categoryId !== undefined ? " bulk-changed" : ""}`} value={current}
          onChange={(e) => e.target.value && change(row, { categoryId: e.target.value }, `${row.name} dipindah ke ${names.categories.get(e.target.value)}`)}>
          {!row.categoryIds.length ? <option value="">Tanpa kategori</option> : null}
          {table.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {edits[row.id]?.categoryId !== undefined ? was(names.categories.get(row.categoryIds[0] ?? "") ?? "tanpa kategori") : null}
      </>
    );
  };

  const codeField = (row: MenuTableRow, field: "sku" | "plu", ri: number, ci: number) => {
    const saved = row[field];
    const current = edits[row.id]?.[field];
    const value = current === undefined ? (saved ?? "") : (current ?? "");
    return can(field) ? (
      <>
        <input data-r={ri} data-c={ci} type="text" aria-label={`${field.toUpperCase()} ${row.name}`} className={`bulk-input bulk-code${current !== undefined ? " bulk-changed" : ""}`} value={value} maxLength={64}
          onChange={(e) => change(row, { [field]: e.target.value }, undefined)} onKeyDown={(e) => { if (e.key === "Escape") change(row, { [field]: saved }); }} />
        {current !== undefined ? was(saved ?? "kosong") : null}
      </>
    ) : <span>{saved ?? "-"}</span>;
  };

  const storeCells = (row: MenuTableRow, ri: number) =>
    (store?.channels ?? []).flatMap((channel, k) => {
      const key = storeKey(store!.storeId, channel);
      const saved = row.stores.find((s) => s.storeId === store!.storeId && s.channel === channel);
      if (!saved) return [];
      const edit = edits[row.id]?.stores?.[key];
      const available = edit?.isAvailable ?? saved.isAvailable;
      return [
        {
          key: `p-${channel}`,
          head: `Harga ${channel}`,
          node: (
            <>
              {priceInput(`Harga ${store!.name} ${channel} ${row.name}`, saved.price, edit?.price, (v, said) => changeCell(row, key, { price: v }, said || undefined), ri, 5 + k * 2, true, can("storePrice"))}
              {edit?.price !== undefined && edit.price !== saved.price ? was(saved.price === null ? "ikut dasar" : formatIdr(saved.price)) : null}
            </>
          ),
        },
        {
          key: `a-${channel}`,
          head: `Tersedia ${channel}`,
          node: can("isAvailable") ? (
            <label className={`bulk-switch${edit?.isAvailable !== undefined ? " bulk-changed" : ""}`}>
              <input data-r={ri} data-c={6 + k * 2} type="checkbox" checked={available} onChange={(e) => changeCell(row, key, { isAvailable: e.target.checked }, `${row.name} ${e.target.checked ? "tersedia" : "habis"} di ${store!.name} ${channel}`)} />
              <span>{available ? "Tersedia" : "Habis"}</span>
              {edit?.isAvailable !== undefined ? was(saved.isAvailable ? "Tersedia" : "Habis") : null}
            </label>
          ) : <span>{available ? "Tersedia" : "Habis"}</span>,
        },
      ];
    });

  // ---- render
  const selectedRows = table.rows.filter((r) => selected.has(r.id));
  const headers = (store?.channels ?? []).flatMap((c) => [`Harga ${c}`, `Tersedia ${c}`]);

  if (review) {
    return (
      <div ref={topRef}>
        <BulkReview review={review} names={names} busy={pending} error={reviewError} result={result} confirmed={confirmed} onConfirm={confirmRow} onApply={apply} onClose={closeReview}
          onDiscardSuggestion={review.suggestionId ? discardSuggestion : undefined} />
      </div>
    );
  }

  return (
    <div className="bulk" ref={topRef}>
      <div aria-live="polite" role="status" className="admin-visually-hidden">{announcement}</div>
      {!online ? <p className="admin-warning" role="alert">{BULK_OFFLINE_NOTICE}</p> : null}
      {!canEditAny ? <p className="admin-warning">Akun Anda hanya bisa melihat menu. Tabel ini tidak bisa diubah.</p> : null}
      {readOnlyHere ? <p className="admin-muted">Tabel di layar kecil hanya bisa dibaca. Pindah ke Kartu untuk mengubah.</p> : null}
      {!tourSeen ? (
        <aside className="bulk-tour admin-panel" aria-label="Cara pakai tabel">
          <h2>Tiga langkah</h2>
          <ol>
            <li>Ubah sel langsung, atau pilih beberapa item lalu pakai Ubah harga, Tandai habis, Pindah kategori.</li>
            <li>Tekan Tinjau perubahan. Di sana terlihat «tadinya» dan «jadi» untuk tiap item.</li>
            <li>Tekan Terapkan. Anda bisa membatalkannya dari Riwayat.</li>
          </ol>
          <button type="button" className="admin-button admin-button-quiet" onClick={() => { setTourSeen(true); try { localStorage.setItem("bulk-tour-seen", "1"); } catch {} }}>Mengerti</button>
        </aside>
      ) : null}

      <div className="bulk-toolbar" role="toolbar" aria-label="Alat tabel menu">
        <label>
          <span className="admin-visually-hidden">Cari item</span>
          <input type="search" placeholder="Cari nama atau SKU" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label>
          <span className="admin-visually-hidden">Kategori</span>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">Semua kategori</option>
            {table.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        {table.stores.length ? (
          <label>
            <span className="admin-visually-hidden">Cabang yang ditampilkan</span>
            <select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              {table.stores.map((s) => <option key={s.storeId} value={s.storeId}>{s.name}</option>)}
            </select>
          </label>
        ) : null}
        <label className="admin-check"><input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /><span>Hanya yang berubah</span></label>
        <span className="bulk-modes" role="group" aria-label="Tampilan">
          <button type="button" className="admin-button admin-button-quiet" aria-pressed={view === "tabel"} onClick={() => setView("tabel")}>Tabel</button>
          <button type="button" className="admin-button admin-button-quiet" aria-pressed={view === "kartu"} onClick={() => setView("kartu")}>Kartu</button>
        </span>
        <button type="button" className="admin-button admin-button-quiet" onClick={() => setShowPaste((v) => !v)} aria-expanded={showPaste}>Tempel dari spreadsheet</button>
        <button type="button" className="admin-button admin-button-quiet" onClick={() => setHelp((v) => !v)} aria-expanded={help}>Cara pakai tabel</button>
      </div>

      {help ? (
        <section className="admin-panel" aria-label="Cara pakai tabel">
          <h2>Cara pakai tabel</h2>
          <ul>{BULK_RULES_HELP.map((rule) => <li key={rule}>{rule}</li>)}</ul>
          <dl className="bulk-help-list">
            {(Object.keys(BULK_COLUMN_HELP) as (keyof typeof BULK_COLUMN_HELP)[]).map((key) => (<div key={key}><dt>{key === "storePrice" ? "Harga cabang" : key === "isAvailable" ? "Tersedia" : key === "basePrice" ? "Harga dasar" : key === "categoryIds" ? "Kategori" : key.toUpperCase() === key ? key : key === "isActive" ? "Tampil" : key === "nameEn" ? "Nama (English)" : key === "position" ? "Urutan" : key === "sku" ? "SKU" : key === "plu" ? "PLU" : "Nama"}</dt><dd id={`help-${key}`}>{BULK_COLUMN_HELP[key]}</dd></div>))}
          </dl>
        </section>
      ) : null}

      {showPaste ? <BulkPaste slug={slug} onClose={() => setShowPaste(false)} onReview={(ops) => { setShowPaste(false); startReview("paste", ops); }} /> : null}

      {notice ? <p role="status" className="admin-muted bulk-notice">{notice}</p> : null}

      {selected.size > 0 && canEditAny ? (
        <div className="bulk-bar" role="region" aria-label={`${selected.size} item dipilih`}>
          <strong>{selected.size} item dipilih</strong>
          {table.editable.basePrice || table.editable.storePrice ? <button type="button" className="admin-button" onClick={() => setPanel(panel === "price" ? null : "price")} aria-expanded={panel === "price"}>Ubah harga</button> : null}
          {table.editable.isAvailable && store ? <button type="button" className="admin-button" onClick={() => setPanel(panel === "soldout" ? null : "soldout")} aria-expanded={panel === "soldout"}>Tandai habis</button> : null}
          {table.editable.categoryIds ? <button type="button" className="admin-button" onClick={() => setPanel(panel === "move" ? null : "move")} aria-expanded={panel === "move"}>Pindah kategori</button> : null}
          {table.editable.storePrice && table.stores.length > 1 ? <button type="button" className="admin-button" onClick={() => setPanel(panel === "copy" ? null : "copy")} aria-expanded={panel === "copy"}>Salin ke cabang</button> : null}
          <button type="button" className="admin-button admin-button-quiet" onClick={() => setSelected(new Set())}>Batal pilih</button>
        </div>
      ) : null}

      {panel === "price" ? <PriceDialog rows={selectedRows} table={table} busy={pending} onRun={(rule) => runBar({ kind: "price", dishIds: [...selected], rule })} onClose={() => setPanel(null)} /> : null}
      {panel === "soldout" && store ? (
        <Dialog title={`Tandai habis di ${store.name}`} onClose={() => setPanel(null)}>
          <p>{selected.size} item ditandai habis di semua cara pesan {store.name}. Sudah habis atau tersedia lagi?</p>
          <button type="button" className="admin-button" disabled={pending} onClick={() => runBar({ kind: "soldout", dishIds: [...selected], storeId: store.storeId, soldOut: true })}>Tandai habis</button>{" "}
          <button type="button" className="admin-button admin-button-quiet" disabled={pending} onClick={() => runBar({ kind: "soldout", dishIds: [...selected], storeId: store.storeId, soldOut: false })}>Tandai tersedia lagi</button>
        </Dialog>
      ) : null}
      {panel === "move" ? <MoveDialog categories={table.categories} count={selected.size} busy={pending} onRun={(categoryId) => runBar({ kind: "move", dishIds: [...selected], categoryId })} onClose={() => setPanel(null)} /> : null}
      {panel === "copy" ? <CopyDialog stores={table.stores} count={selected.size} busy={pending} onRun={(from, to, fields) => runBar({ kind: "copy", dishIds: [...selected], fromStoreId: from, toStoreId: to, fields })} onClose={() => setPanel(null)} /> : null}

      {table.rows.length === 0 ? (
        <p className="admin-panel">Menu belum ada isinya. <a href={`/admin/m/${slug}/menu`}>Tambah menu</a> atau <a href={`/admin/m/${slug}/menu/import`}>impor menu</a> dulu.</p>
      ) : visible.length === 0 ? (
        <p className="admin-panel" role="status">Tidak ada item yang cocok dengan pencarian ini. <button type="button" className="admin-link-button" onClick={() => { setQuery(""); setCategoryFilter(""); setOnlyChanged(false); }}>Hapus filter</button></p>
      ) : view === "tabel" ? (
        <div className="bulk-scroll" onKeyDown={onGridKey}>
          <table className="bulk-table">
            <caption className="admin-visually-hidden">Menu. Gunakan panah untuk pindah sel, Enter turun satu baris, Esc mengembalikan sel.</caption>
            <thead>
              <tr>
                <th scope="col"><label><input type="checkbox" checked={allVisibleSelected} onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visible.map((r) => r.id)))} aria-label="Pilih semua item yang tampil" /></label></th>
                <th scope="col" className="bulk-sticky">Nama</th>
                <th scope="col">Harga dasar <HelpIcon id="help-basePrice" /></th>
                <th scope="col">Tampil</th>
                <th scope="col">Kategori</th>
                <th scope="col">SKU <HelpIcon id="help-sku" /></th>
                <th scope="col">PLU</th>
                {headers.map((h) => <th scope="col" key={h}>{h}{store ? ` · ${store.name}` : ""}</th>)}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, ri) => (
                <tr key={row.id} className={edits[row.id] ? "bulk-row-changed" : undefined}>
                  <td><label><input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleSelected(row.id)} aria-label={`Pilih ${row.name}`} /></label></td>
                  <th scope="row" className="bulk-sticky">{nameField(row, ri)}</th>
                  <td>{priceField(row, ri)}</td>
                  <td>{activeField(row, ri)}</td>
                  <td>{categoryField(row, ri)}</td>
                  <td>{codeField(row, "sku", ri, 4)}</td>
                  <td>{codeField(row, "plu", ri, 5)}</td>
                  {storeCells(row, ri).map((cell) => <td key={cell.key}>{cell.node}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="bulk-cards" onKeyDown={onGridKey}>
          {visible.map((row, ri) => (
            <li key={row.id} className={`bulk-card${edits[row.id] ? " bulk-row-changed" : ""}`}>
              <label className="admin-check"><input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleSelected(row.id)} /><span className="admin-visually-hidden">Pilih {row.name}</span></label>
              <Labeled label="Nama">{nameField(row, ri)}</Labeled>
              <Labeled label="Harga dasar">{priceField(row, ri)}</Labeled>
              <Labeled label="Tampil">{activeField(row, ri)}</Labeled>
              <Labeled label="Kategori">{categoryField(row, ri)}</Labeled>
              {storeCells(row, ri).map((cell) => <Labeled key={cell.key} label={`${cell.head}${store ? ` · ${store.name}` : ""}`}>{cell.node}</Labeled>)}
            </li>
          ))}
        </ul>
      )}

      <div className="bulk-savebar" role="region" aria-label="Simpan perubahan">
        <span>{edited ? `${edited} item diubah, belum tersimpan.` : "Belum ada perubahan."}</span>
        <button type="button" className="admin-button admin-button-quiet" disabled={!edited || pending} onClick={discardAll}>Buang semua</button>
        <button type="button" className="admin-button" disabled={!edited || pending || !online} onClick={reviewTable}>{pending ? "Memeriksa…" : "Tinjau perubahan"}</button>
      </div>

      <BulkHistory slug={slug} batches={batches} suggestions={suggestions} canUndo={canEditAny && canUndo} onChanged={() => router.refresh()}
        onOpenSuggestion={(s) => startReview("ai", s.ops, s.id, s.preview)} />
    </div>
  );
}

function HelpIcon({ id }: { id: string }) {
  return <button type="button" className="bulk-help-icon" aria-label="Penjelasan kolom" onClick={() => document.getElementById(id)?.scrollIntoView({ block: "center" })} title="Lihat penjelasan di Cara pakai tabel">?</button>;
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return <div className="bulk-field"><span className="bulk-field-label">{label}</span>{children}</div>;
}

function PriceInput({ label, text, placeholder, changed, ri, ci, allowEmpty, onCommit, onRevert }: { label: string; text: string; placeholder: string; changed: boolean; ri: number; ci: number; allowEmpty: boolean; onCommit: (value: number | null) => void; onRevert: () => void }) {
  const [value, setValue] = useState(text);
  const parsed = value.trim() === "" ? (allowEmpty ? null : undefined) : parsePriceText(value);
  const invalid = parsed === undefined || (value.trim() !== "" && parsed === null);
  return (
    <>
      <input data-r={ri} data-c={ci} type="text" inputMode="numeric" aria-label={label} aria-invalid={invalid} placeholder={placeholder} className={`bulk-input bulk-price${changed ? " bulk-changed" : ""}`} value={value}
        onChange={(e) => {
          setValue(e.target.value);
          const next = e.target.value.trim() === "" ? (allowEmpty ? null : undefined) : parsePriceText(e.target.value);
          if (next !== undefined && (next !== null || e.target.value.trim() === "")) onCommit(next);
        }}
        onKeyDown={(e) => { if (e.key === "Escape") { setValue(""); onRevert(); } }} />
      {invalid ? <span className="admin-error" role="alert">Isi angka rupiah, mis. 25000 atau Rp 25.000.</span> : null}
    </>
  );
}

function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <section className="bulk-dialog admin-panel" role="group" aria-label={title}>
      <div className="admin-panel-head"><h2>{title}</h2><button type="button" className="admin-button admin-button-quiet" onClick={onClose}>Tutup</button></div>
      {children}
    </section>
  );
}

function PriceDialog({ rows, table, busy, onRun, onClose }: { rows: MenuTableRow[]; table: MenuTable; busy: boolean; onRun: (rule: PriceRule) => void; onClose: () => void }) {
  const [mode, setMode] = useState<PriceRule["mode"]>("percent_up");
  const [value, setValue] = useState("10");
  const [to, setTo] = useState<"" | "100" | "500" | "1000">("");
  const [direction, setDirection] = useState<"nearest" | "up" | "down">("nearest");
  const [target, setTarget] = useState("base");
  const amount = mode === "set" ? parsePriceText(value) : parsePercent(value);
  const rule: PriceRule | null = amount === null ? null : {
    mode,
    value: amount,
    ...(to ? { round: { to: Number(to) as 100 | 500 | 1000, direction } } : {}),
    target: target === "base" ? { kind: "base" } : { kind: "store", storeId: target.slice(0, 36), channel: target.slice(37) },
  };
  const prices = rows.flatMap((r) => {
    if (target === "base") return [r.basePrice];
    const s = r.stores.find((x) => storeKey(x.storeId, x.channel) === target);
    return s?.price == null ? [] : [s.price];
  });
  let examples: { before: number; after: number }[] = [];
  try { examples = rule ? previewPriceRule(rule, prices) : []; } catch { examples = []; }
  return (
    <Dialog title="Ubah harga" onClose={onClose}>
      <div className="bulk-form">
        <label>Cara<select value={mode} onChange={(e) => { setMode(e.target.value as PriceRule["mode"]); setValue(e.target.value === "set" ? "" : "10"); }}>
          <option value="percent_up">Naik persen</option><option value="percent_down">Turun persen</option><option value="set">Tetapkan harga</option></select></label>
        <label>{mode === "set" ? "Harga (Rp)" : "Persen"}<input type="text" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={amount === null} /></label>
        <label>Dibulatkan ke<select value={to} onChange={(e) => setTo(e.target.value as typeof to)}><option value="">Tidak dibulatkan</option><option value="100">100</option><option value="500">500</option><option value="1000">1.000</option></select></label>
        {to ? <label>Arah<select value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}><option value="nearest">Terdekat</option><option value="up">Ke atas</option><option value="down">Ke bawah</option></select></label> : null}
        <label>Harga yang diubah<select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="base">Harga dasar (semua cabang)</option>
          {table.stores.flatMap((s) => s.channels.map((c) => <option key={storeKey(s.storeId, c)} value={storeKey(s.storeId, c)}>Harga {s.name} {c}</option>))}</select></label>
      </div>
      {amount === null ? <p className="admin-error">{mode === "set" ? "Isi harga dalam rupiah, mis. 25000." : "Isi persen, mis. 10 atau 10,5."}</p> : null}
      <p><strong>Contoh hasil</strong></p>
      {examples.length ? <ul>{examples.map((e, i) => <li key={i}>{formatIdr(e.before)} → {formatIdr(e.after)}</li>)}</ul> : <p className="admin-muted">{target === "base" ? "Isi nilainya untuk melihat contoh." : "Item yang dipilih ikut harga dasar di sini, jadi aturan ini tidak mengubahnya."}</p>}
      <button type="button" className="admin-button" disabled={busy || !rule} onClick={() => rule && onRun(rule)}>Pakai ke {rows.length} item</button>
      <p className="admin-muted">Hasilnya hanya tampil di tabel. Belum tersimpan sampai Anda menekan Tinjau perubahan.</p>
    </Dialog>
  );
}

function MoveDialog({ categories, count, busy, onRun, onClose }: { categories: MenuTable["categories"]; count: number; busy: boolean; onRun: (id: string) => void; onClose: () => void }) {
  const [id, setId] = useState(categories[0]?.id ?? "");
  return (
    <Dialog title="Pindah kategori" onClose={onClose}>
      <label>Pindahkan {count} item ke<select value={id} onChange={(e) => setId(e.target.value)}>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>{" "}
      <button type="button" className="admin-button" disabled={busy || !id} onClick={() => onRun(id)}>Pindahkan</button>
    </Dialog>
  );
}

function CopyDialog({ stores, count, busy, onRun, onClose }: { stores: MenuTable["stores"]; count: number; busy: boolean; onRun: (from: string, to: string, fields: ("price" | "availability")[]) => void; onClose: () => void }) {
  const [from, setFrom] = useState(stores[0]?.storeId ?? "");
  const [to, setTo] = useState(stores[1]?.storeId ?? "");
  const [price, setPrice] = useState(true);
  const [availability, setAvailability] = useState(false);
  const fields = [...(price ? (["price"] as const) : []), ...(availability ? (["availability"] as const) : [])];
  return (
    <Dialog title="Salin ke cabang" onClose={onClose}>
      <div className="bulk-form">
        <label>Dari<select value={from} onChange={(e) => setFrom(e.target.value)}>{stores.map((s) => <option key={s.storeId} value={s.storeId}>{s.name}</option>)}</select></label>
        <label>Ke<select value={to} onChange={(e) => setTo(e.target.value)}>{stores.map((s) => <option key={s.storeId} value={s.storeId}>{s.name}</option>)}</select></label>
        <label className="admin-check"><input type="checkbox" checked={price} onChange={(e) => setPrice(e.target.checked)} /><span>Harga</span></label>
        <label className="admin-check"><input type="checkbox" checked={availability} onChange={(e) => setAvailability(e.target.checked)} /><span>Ketersediaan</span></label>
      </div>
      <p className="admin-muted">Cara pesan yang tidak aktif di cabang tujuan dilewati dan disebutkan.</p>
      <button type="button" className="admin-button" disabled={busy || from === to || fields.length === 0} onClick={() => onRun(from, to, [...fields])}>Salin {count} item</button>
    </Dialog>
  );
}
