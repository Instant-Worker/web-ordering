"use client";

import { Maximize2, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import { AGENT_OPEN_EVENT, type AgentOpenDetail } from "@/lib/agent/persona-cards";
import { formatRupiah } from "@/lib/printing/layout";
import "./agent-panel.css";

/*
 * The agent's panel in Studio (AGT-01, board AGT). One question box; the answer arrives as events: a status line,
 * the tables, then the sentences one by one. The words were checked on the server before any of them left, so
 * every figure in a sentence came from a table. The panel only draws what the stream carries and never
 * computes a number. Motion plays only without `prefers-reduced-motion`.
 */

type Column = { key: string; label: string; type: "rupiah" | "integer" | "percent" | "date" | "text" };
type Table = { id: string; estimate?: { method: string }; title: string; range: { from: string; to: string }; columns: Column[]; rows: Record<string, string | number | null>[]; totals?: Record<string, string | number | null>; sourceHref: string };
type Event =
  | { type: "status"; persona?: string }
  | { type: "table"; table: Table }
  | { type: "text"; text: string }
  | { type: "done" }
  | { type: "error"; error: string };
type Pool = { quota: number; used: number; remaining: number; percent: number; state: "ok" | "near" | "out"; resetsOn: string };
type Turn = { id: number; persona: Persona["id"]; question: string; sentences: string[]; tables: Table[]; state: "thinking" | "done" | "error"; error?: string };

const PERSONAS = [
  { id: "auto", name: "Otomatis", letter: "Au", hint: "Dipilihkan asisten yang cocok", empty: "Tanya apa saja soal usaha. Pertanyaan diarahkan ke asisten yang cocok, dan namanya tampil di jawabannya. Kuota dihitung di asisten itu.", starters: ["Bagaimana usaha saya hari ini?", "Berapa pembayaran tunai hari ini?"] },
  { id: "keuangan", name: "Keuangan", letter: "K", hint: "Penjualan dan angka harian", empty: "Tanya soal penjualan usaha ini. Angka diambil dari laporan Studio, bukan ditebak.", starters: ["Penjualan 7 hari terakhir", "Ringkasan hari ini"] },
  { id: "pajak", name: "Pajak", letter: "P", hint: "Rekap PB1, bukan nasihat pajak", empty: "Tanya soal PB1 yang tercatat di pesanan. Ini rekap, bukan angka resmi: konfirmasikan ke konsultan pajak.", starters: ["Rekap PB1 bulan ini", "Proyeksi PB1 bulan ini"] },
  { id: "operasional", name: "Operasional", letter: "O", hint: "Pesanan menurut status", empty: "Tanya soal pesanan hari ini atau beberapa hari terakhir: berapa yang menunggu, diproses, selesai, atau dibatalkan.", starters: ["Pesanan hari ini menurut status", "Berapa pesanan dibatalkan minggu ini?"] },
  { id: "kasir", name: "Kasir", letter: "Ks", hint: "Pembayaran menurut metode", empty: "Tanya soal pembayaran: berapa tunai, QRIS, atau kartu, dan berapa yang dikembalikan.", starters: ["Pembayaran hari ini menurut metode", "Pembayaran 7 hari terakhir"] },
  { id: "crm", name: "CRM", letter: "C", hint: "Pelanggan bulan ini", empty: "Tanya soal pelanggan bulan ini dibanding bulan lalu: anggota baru, yang membeli, dan yang kembali. Hanya jumlah, tanpa nama atau kontak.", starters: ["Pelanggan bulan ini dibanding bulan lalu", "Berapa anggota baru bulan ini?"] },
  { id: "owner", name: "Owner", letter: "Ow", hint: "Gambaran usaha untuk pemilik", empty: "Tanya gambaran usaha: hari ini, beberapa hari terakhir, dan keadaan pesanan. Angka diambil dari laporan Studio.", starters: ["Bagaimana usaha saya hari ini?", "Gambaran 7 hari terakhir"] },
  { id: "onboarding", name: "Onboarding", letter: "On", hint: "Kesiapan menu", empty: "Tanya sejauh mana menu sudah siap: kategori, hidangan yang dijual, dan yang belum punya foto atau harga. Untuk memasukkan menu dari foto atau PDF, pakai Impor menu di Studio.", starters: ["Seberapa siap menu saya?", "Apa yang perlu dilengkapi?"] },
] as const;
type Persona = (typeof PERSONAS)[number];

/** Parses a stream of JSON lines; a half line waits for the rest. */
export function parseLines(buffer: string): { events: Event[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  const events: Event[] = [];
  for (const part of parts) {
    if (!part.trim()) continue;
    try {
      events.push(JSON.parse(part) as Event);
    } catch {
      // A broken line is skipped; the next one carries on.
    }
  }
  return { events, rest };
}

export function cellText(column: Column, value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (column.type === "rupiah") return Number(value) < 0 ? `-Rp${formatRupiah(-Number(value))}` : `Rp${formatRupiah(Number(value))}`;
  if (column.type === "integer") return Number(value).toLocaleString("id-ID");
  if (column.type === "percent") return `${value}%`;
  if (column.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) return new Date(`${value}T00:00:00Z`).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return String(value);
}

/** The download of the same table, rebuilt on the server from the session; only the range goes in the address. */
export function csvHref(slug: string, table: Table): string | null {
  const [kind, ...rest] = table.id.split(":");
  if (kind === "sales") return `/admin/m/${slug}/agent/export?table=sales&from=${table.range.from}&to=${table.range.to}`;
  if (kind === "pb1") return `/admin/m/${slug}/agent/export?table=pb1&from=${table.range.from}&to=${table.range.to}`;
  if (kind === "pnl") return `/admin/m/${slug}/agent/export?table=pnl&from=${table.range.from}&to=${table.range.to}`;
  if (kind === "daily" && rest[0]) return `/admin/m/${slug}/agent/export?table=daily&date=${rest[0]}`;
  return null;
}

function DataTable({ table, slug }: { table: Table; slug: string }) {
  const href = csvHref(slug, table);
  const numeric = (c: Column) => c.type === "rupiah" || c.type === "integer" || c.type === "percent";
  return (
    <div className={table.estimate ? "agent-table agent-est" : "agent-table"}>
      {table.estimate ? <span className="agent-est-badge">ESTIMASI</span> : null}
      <div className="agent-table-bar">
        <b>{table.title}</b>
        {href ? (
          <a className="agent-btn agent-btn-quiet" href={href} download>
            Unduh CSV
          </a>
        ) : null}
      </div>
      <div className="agent-table-scroll">
        <table>
          <caption className="agent-sr">
            {table.title}, {table.range.from} sampai {table.range.to}
          </caption>
          <thead>
            <tr>
              {table.columns.map((c) => (
                <th key={c.key} scope="col" className={numeric(c) ? "n" : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i}>
                {table.columns.map((c) => (
                  <td key={c.key} className={numeric(c) ? "n" : undefined}>
                    {cellText(c, row[c.key])}
                  </td>
                ))}
              </tr>
            ))}
            {table.totals ? (
              <tr className="agent-total">
                {table.columns.map((c) => (
                  <td key={c.key} className={numeric(c) ? "n" : undefined}>
                    {cellText(c, table.totals?.[c.key])}
                  </td>
                ))}
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {table.estimate ? <p className="agent-meta">{table.estimate.method}</p> : null}
      <p className="agent-meta">
        {table.range.from} sampai {table.range.to} · <a href={table.sourceHref}>Buka di Studio</a>
      </p>
    </div>
  );
}

function Avatar({ small, persona }: { small?: boolean; persona: Persona }) {
  return (
    <span className={small ? "agent-av agent-av-s" : "agent-av"} aria-hidden="true">
      {persona.letter}
    </span>
  );
}

const ERRORS: Record<number, string> = {
  403: "Akun ini belum boleh memakai asisten.",
  404: "Asisten belum dinyalakan untuk usaha ini.",
  429: "Kuota atau batas pertanyaan sudah habis. Laporan biasa di Studio tetap jalan.",
  503: "Asisten belum dinyalakan.",
};

export function AgentPanel({ slug, allowed }: { slug: string; allowed?: readonly string[] }) {
  // "Otomatis" only makes sense when there is at least one real assistant to send the question to.
  const shown = allowed ? (allowed.length ? PERSONAS.filter((p) => p.id === "auto" || allowed.includes(p.id)) : []) : PERSONAS;
  const [open, setOpen] = useState(false);
  const [personaId, setPersonaId] = useState<Persona["id"]>("keuangan");
  const PERSONA = PERSONAS.find((p) => p.id === personaId) ?? PERSONAS[0];
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [remembered, setRemembered] = useState<{ persona: string; question: string }[] | null>(null);
  const [forgotten, setForgotten] = useState(false);
  const [pools, setPools] = useState<Record<string, Pool>>({});
  // In "Otomatis" the quota shown is the one of the assistant that answered last.
  const lastPicked = [...turns].reverse().find((t) => t.persona !== "auto")?.persona;
  const poolKey = personaId === "auto" ? lastPicked : personaId;
  const pool = poolKey ? pools[poolKey] : undefined;
  const poolPersona = PERSONAS.find((p) => p.id === poolKey) ?? PERSONA;
  const shownIds = useRef<string[]>([]);
  shownIds.current = shown.map((p) => p.id);
  // The Agen page and the Beranda box open the panel on an agent from outside (AGT-11).
  useEffect(() => {
    const onOpen = (event: CustomEvent<AgentOpenDetail>) => {
      const detail = event.detail ?? {};
      if (detail.persona && shownIds.current.includes(detail.persona)) setPersonaId(detail.persona);
      if (detail.question && detail.send) setSendNow(detail.question);
      else if (detail.question) setQuestion(detail.question);
      setOpen(true);
      void loadPoolsRef.current();
    };
    window.addEventListener(AGENT_OPEN_EVENT, onOpen as EventListener);
    return () => window.removeEventListener(AGENT_OPEN_EVENT, onOpen as EventListener);
  }, []);
  // A question sent from outside is asked once the panel has taken the chosen assistant, so it goes to that assistant.
  const [sendNow, setSendNow] = useState<string | null>(null);
  const askRef = useRef<(text: string) => Promise<void>>(async () => {});
  useEffect(() => {
    if (sendNow === null) return;
    setSendNow(null);
    void askRef.current(sendNow);
  }, [sendNow]);
  const loadPoolsRef = useRef<() => Promise<void>>(async () => {});
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const counter = useRef(0);

  useEffect(() => () => abort.current?.abort(), []);
  async function loadPools() {
    const res = await fetch(`/admin/m/${slug}/agent/quota`).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as { items?: (Pool & { persona: string })[] } | null) : null;
    if (body?.items) setPools(Object.fromEntries(body.items.map((i) => [i.persona, i])));
  }
  loadPoolsRef.current = loadPools;

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [turns]);

  const patch = (id: number, change: (turn: Turn) => Turn) => setTurns((all) => all.map((t) => (t.id === id ? change(t) : t)));

  async function ask(text: string) {
    const id = ++counter.current;
    setForgotten(false);
    setTurns((all) => [...all, { id, persona: personaId, question: text, sentences: [], tables: [], state: "thinking" }]);
    setBusy(true);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const res = await fetch(`/admin/m/${slug}/agent/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ persona: PERSONA.id, question: text, stream: true }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        patch(id, (t) => ({ ...t, state: "error", error: body?.error && res.status !== 429 ? body.error : (ERRORS[res.status] ?? "Asisten belum bisa menjawab. Coba lagi.") }));
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseLines(buffer);
        buffer = parsed.rest;
        for (const event of parsed.events) {
          if (event.type === "status" && event.persona) patch(id, (t) => ({ ...t, persona: event.persona as Persona["id"] }));
          else if (event.type === "table") patch(id, (t) => ({ ...t, tables: [...t.tables, event.table] }));
          else if (event.type === "text") patch(id, (t) => ({ ...t, sentences: [...t.sentences, event.text] }));
          else if (event.type === "error") patch(id, (t) => ({ ...t, state: "error", error: event.error }));
          else if (event.type === "done") patch(id, (t) => ({ ...t, state: t.state === "error" ? "error" : "done" }));
        }
      }
      patch(id, (t) => (t.state === "thinking" ? { ...t, state: "done" } : t));
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      patch(id, (t) => ({ ...t, state: "error", error: "Koneksi terputus. Coba lagi." }));
    } finally {
      setBusy(false);
      void loadPools();
    }
  }

  askRef.current = (text) => (busy ? Promise.resolve() : ask(text));

  async function showMemory() {
    if (remembered) return setRemembered(null);
    const res = await fetch(`/admin/m/${slug}/agent/memory`).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as { items?: { persona: string; question: string }[] } | null) : null;
    setRemembered(body?.items ?? []);
  }

  async function forget() {
    const res = await fetch(`/admin/m/${slug}/agent/memory`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return;
    setTurns([]);
    setRemembered([]);
    setForgotten(true);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setQuestion("");
    void ask(text);
  }

  return (
    <>
      <button
        type="button"
        className="agent-launch"
        onClick={() => {
          setOpen(true);
          void loadPools();
        }}
      >
        <Sparkles size={22} aria-hidden="true" />
        <span className="agent-launch-text">Tanya asisten</span>
      </button>
      {open ? (
        <Dialog onClose={() => setOpen(false)} scrimClassName="agent-scrim" className="agent-panel" describedBy="agent-hint">
          <header className="agent-head">
            <Avatar persona={PERSONA} />
            <div>
              <DialogTitle asChild>
                <h2>{PERSONA.name}</h2>
              </DialogTitle>
              <small id="agent-hint">{PERSONA.hint}</small>
            </div>
            {pool ? (
              <p className="agent-pool" data-state={pool.state}>
                Kuota {poolPersona.name}: {pool.used} dari {pool.quota} pertanyaan
                <span className="agent-sr"> bulan ini, sisa {pool.remaining}</span>
              </p>
            ) : null}
            <Link className="agent-close" href={`/admin/m/${slug}/agent`} aria-label="Buka halaman Agen" onClick={() => setOpen(false)}>
              <Maximize2 size={18} aria-hidden="true" />
            </Link>
            <button type="button" className="agent-close" aria-label="Tutup asisten" onClick={() => setOpen(false)}>
              <X size={20} aria-hidden="true" />
            </button>
          </header>
          <div className="agent-who" role="group" aria-label="Pilih asisten">
            {shown.map((p) => (
              <button key={p.id} type="button" className="agent-chip" aria-pressed={p.id === personaId} onClick={() => setPersonaId(p.id)} disabled={busy}>
                {p.name}
              </button>
            ))}
          </div>
          <div className="agent-mem">
            <button type="button" className="agent-link" aria-expanded={remembered !== null} onClick={() => void showMemory()}>
              Yang diingat asisten
            </button>
            <button type="button" className="agent-link" onClick={() => void forget()} disabled={busy}>
              Lupakan percakapan
            </button>
            {remembered ? (
              <div className="agent-mem-list">
                {remembered.length === 0 ? <p>Tidak ada yang diingat.</p> : <p>Pertanyaan terakhir Anda, disimpan 90 hari. Angka dari jawaban tidak disimpan:</p>}
                <ul>
                  {remembered.map((r, i) => (
                    <li key={i}>{r.question}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {forgotten ? (
              <p className="agent-mem-note" role="status">
                Percakapan dilupakan.
              </p>
            ) : null}
          </div>
          <div className="agent-msgs" role="log" aria-live="polite" aria-label="Percakapan dengan asisten">
            {turns.length === 0 ? (
              <div className="agent-empty">
                <p>{PERSONA.empty}</p>
                <div className="agent-chips">
                  {PERSONA.starters.map((s) => (
                    <button key={s} type="button" className="agent-chip" onClick={() => void ask(s)} disabled={busy}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {turns.map((turn) => (
              <div key={turn.id} className="agent-turn">
                <p className="agent-me">{turn.question}</p>
                <div className="agent-ag">
                  <Avatar small persona={PERSONAS.find((p) => p.id === turn.persona) ?? PERSONAS[0]} />
                  <div className="agent-bub">
                    {turn.state === "thinking" && turn.sentences.length === 0 && turn.tables.length === 0 ? (
                      <p className="agent-thinking">
                        <span className="agent-dots" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                        {(PERSONAS.find((p) => p.id === turn.persona) ?? PERSONAS[0]).name} sedang mengambil data…
                      </p>
                    ) : null}
                    {turn.tables.map((table) => (
                      <DataTable key={table.id} table={table} slug={slug} />
                    ))}
                    {turn.sentences.length > 0 ? (
                      <p className="agent-words">
                        {turn.sentences.map((s, i) => (
                          <span key={i} className="agent-sentence">
                            {s}{" "}
                          </span>
                        ))}
                      </p>
                    ) : null}
                    {turn.state === "error" ? (
                      <p className="agent-warn" role="alert">
                        {turn.error}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
            <div ref={end} />
          </div>
          <form className="agent-comp" onSubmit={submit}>
            <label className="agent-sr" htmlFor="agent-q">
              Pertanyaan untuk {PERSONA.name}
            </label>
            <input id="agent-q" data-autofocus value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000} placeholder={`Tanya ${PERSONA.name}…`} autoComplete="off" />
            <button type="submit" className="agent-btn" disabled={busy || !question.trim()}>
              Kirim
            </button>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
