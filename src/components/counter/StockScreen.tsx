"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import { ServingLoader } from "@/components/motion/ServingLoader";
import { REASON_CHIPS, REASON_REQUIRED, STOCK_ACTION_LABEL, checkStock, countDifference, formatQty, parseQty, type StockAction } from "@/lib/counter/stock-input";
import type { StockItem } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { IconSearch } from "./icons";
import { Sheet } from "./Sheet";
import { useResource } from "./useResource";

/*
 * Stok masuk dan keluar (KSR-06, keputusan 14 dan 18). Every dish that tracks stock, with what is on hand;
 * tapping one opens Masuk, Keluar, Buang or Hitung ulang. Stock never goes below zero: Keluar and Buang
 * stop at what is on hand. Only for those who hold `stock.manage`; the server refuses anyone else.
 */
export function StockScreen() {
  const { data, reload } = useResource<StockItem[]>("stock");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<StockItem | null>(null);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data ?? []).filter((item) => !q || item.name.toLowerCase().includes(q));
  }, [data, query]);

  if (!data) return <ServingLoader scene="cloche" size="md" label="Memuat stok…" />;

  return (
    <div className="c-stack">
      {data.length === 0 ? (
        <section className="c-card c-empty" aria-live="polite">
          <h2>Belum ada item yang stoknya dihitung</h2>
          <p className="c-muted">Nyalakan hitung stok untuk item di Servana Studio, lalu stoknya muncul di sini.</p>
        </section>
      ) : (
        <>
          <label className="c-search">
            <span className="c-visually-hidden">Cari item</span>
            <IconSearch aria-hidden="true" />
            <input className="c-input" type="search" inputMode="search" placeholder="Cari item" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {rows.length === 0 ? (
            <p className="c-muted" role="status">
              Tidak ada item bernama “{query.trim()}”.
            </p>
          ) : (
            <ul className="c-rows">
              {rows.map((item, i) => (
                <li key={item.dishId}>
                  <button type="button" className="c-row c-stock-row" style={{ "--i": i } as React.CSSProperties} onClick={() => setOpen(item)}>
                    <span className="c-row-main">
                      <strong>{item.name}</strong>
                      <span>
                        {item.isSoldOut ? "Habis, tidak bisa dijual" : item.isLow ? `Menipis, batas ${formatQty(item.lowStockAt ?? 0)}` : "Stok cukup"}
                      </span>
                    </span>
                    <span className={`c-stock-qty${item.isSoldOut ? " c-stock-out" : item.isLow ? " c-stock-low" : ""}`}>{formatQty(item.qtyOnHand)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {open ? (
        <StockSheet
          item={open}
          onClose={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

function StockSheet({ item, onClose, onDone }: { item: StockItem; onClose: () => void; onDone: () => void }) {
  const { client, attempt, notify } = useCounter();
  const [action, setAction] = useState<StockAction>("stock_in");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [low, setLow] = useState(item.lowStockAt === null ? "" : String(item.lowStockAt));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One id per attempt: a tap that lands twice, or a retry after a lost answer, writes one movement.
  const command = useRef<{ id: string; signature: string } | null>(null);
  const diff = action === "count" ? countDifference(qty, item.qtyOnHand) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const check = checkStock(action, qty, item.qtyOnHand, reason);
    if (!check.ok) return setProblem(check.message);
    setProblem(null);
    const signature = `${action}:${check.qty}:${reason.trim()}`;
    if (command.current?.signature !== signature) command.current = { id: client.newId(), signature };
    const { id } = command.current;
    setBusy(true);
    const note = reason.trim() ? { reason: reason.trim() } : {};
    const done = await attempt(() =>
      action === "count"
        ? client.send<StockItem>("POST", "stock/counts", { id, dishId: item.dishId, countedQty: check.qty, ...note }, id)
        : client.send<StockItem>("POST", "stock/movements", { id, dishId: item.dishId, type: action, qty: check.qty, ...note }, id),
    );
    setBusy(false);
    if (!done) return;
    command.current = null;
    notify("success", `${item.name}: sekarang ${formatQty(done.qtyOnHand)}.`);
    onDone();
  }

  async function saveLow() {
    const value = parseQty(low);
    if (value === null) return setProblem("Batas stok menipis diisi dengan angka.");
    setProblem(null);
    setBusy(true);
    const done = await attempt(() => client.send<StockItem>("PATCH", `stock/${item.dishId}`, { lowStockAt: value }));
    setBusy(false);
    if (!done) return;
    notify("success", `Batas menipis ${item.name}: ${formatQty(done.lowStockAt ?? 0)}.`);
    onDone();
  }

  const label = action === "count" ? "Jumlah di rak" : "Jumlah";
  const chips = REASON_CHIPS[action] ?? [];
  return (
    <Sheet title={item.name} onClose={() => !busy && onClose()}>
      <form className="c-stack" onSubmit={submit} noValidate>
        <p className="c-stock-now">
          Stok sekarang <strong>{formatQty(item.qtyOnHand)}</strong>
          {item.isSoldOut ? <span className="c-late-tag c-stock-flag">Habis</span> : null}
        </p>
        <div className="c-segment c-segment-4" role="group" aria-label="Jenis perubahan stok">
          {(Object.keys(STOCK_ACTION_LABEL) as StockAction[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={action === key}
              onClick={() => {
                setAction(key);
                setProblem(null);
              }}
            >
              {STOCK_ACTION_LABEL[key]}
            </button>
          ))}
        </div>
        <label className="c-field">
          <span>{label}</span>
          <input className="c-input" inputMode="decimal" autoComplete="off" value={qty} aria-invalid={problem ? true : undefined} aria-describedby="stock-help" onChange={(e) => setQty(e.target.value)} data-autofocus />
        </label>
        <p id="stock-help" className="c-muted" role="status">
          {action === "count"
            ? diff === null
              ? "Isi jumlah yang Anda hitung di rak. Selisihnya dicatat otomatis."
              : diff === 0
                ? "Sama dengan stok di sistem, tidak ada yang dicatat."
                : `Selisih ${diff > 0 ? "+" : "−"}${formatQty(Math.abs(diff))} dari stok di sistem.`
            : action === "stock_in"
              ? "Barang yang baru datang. Alasan boleh dikosongkan."
              : `Paling banyak ${formatQty(item.qtyOnHand)}, sebanyak stok sekarang.`}
        </p>
        <label className="c-field">
          <span>Alasan{REASON_REQUIRED[action] ? "" : " (boleh kosong)"}</span>
          <input className="c-input" maxLength={120} autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {chips.length ? (
          <div className="c-chips c-chips-wrap" role="group" aria-label="Alasan cepat">
            {chips.map((chip) => (
              <button key={chip} type="button" className="c-chip" aria-pressed={reason === chip} onClick={() => setReason(chip)}>
                {chip}
              </button>
            ))}
          </div>
        ) : null}
        {problem ? (
          <p className="c-error" role="alert">
            {problem}
          </p>
        ) : null}
        <button type="submit" className="c-btn c-btn-primary c-btn-xl" disabled={busy}>
          {busy ? "Menyimpan…" : `Simpan ${STOCK_ACTION_LABEL[action].toLowerCase()}`}
        </button>
        <details className="c-stock-low-box">
          <summary>Batas stok menipis</summary>
          <div className="c-field-inline">
            <label className="c-field">
              <span>Tandai menipis di bawah</span>
              <input className="c-input" inputMode="decimal" autoComplete="off" value={low} onChange={(e) => setLow(e.target.value)} />
            </label>
            <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={() => void saveLow()}>
              Simpan batas
            </button>
          </div>
        </details>
      </form>
    </Sheet>
  );
}
