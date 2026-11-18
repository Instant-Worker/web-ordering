"use client";

import { Maximize2, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import { AGENT_OPEN_EVENT, cardFor, type AgentOpenDetail, type CardId } from "@/lib/agent/persona-cards";
import { GROUP_MIN, cleanPersonas, readGroups, type AgentGroup } from "@/lib/agent/groups";
import { formatRupiah } from "@/lib/printing/layout";
import { PersonaFace } from "./agent/PersonaFace";
import "./agent-panel.css";

/*
 * The agent's panel in Studio (AGT-01, board AGT). One question box; the answer arrives as events: a status line,
 * the tables, then the sentences one by one. The words were checked on the server before any of them left, so
 * every figure in a sentence came from a table. The panel only draws what the stream carries and never
 * computes a number. Motion plays only without `prefers-reduced-motion`.
 *
 * A group (AGT-12) is the same panel with several agents in it: one question, one answer per member, each
 * carrying the member it came from. Nothing here merges them, because merging would invent a voice no agent has.
 */

type Column = { key: string; label: string; type: "rupiah" | "integer" | "percent" | "date" | "text" };
type Table = { id: string; estimate?: { method: string }; title: string; range: { from: string; to: string }; columns: Column[]; rows: Record<string, string | number | null>[]; totals?: Record<string, string | number | null>; sourceHref: string };
type Event =
  | { type: "status"; persona?: string }
  | { type: "table"; table: Table; persona?: string }
  | { type: "text"; text: string; persona?: string }
  | { type: "done"; persona?: string }
  | { type: "error"; error: string };
type Pool = { quota: number; used: number; remaining: number; percent: number; state: "ok" | "near" | "out"; resetsOn: string };
type Reply = { persona: string; sentences: string[]; tables: Table[]; state: "thinking" | "done" | "error"; error?: string };
type Turn = { id: number; question: string; replies: Reply[] };

const PERSONAS = [
  { id: "auto", name: "Otomatis", hint: "Dipilihkan asisten yang cocok", empty: "Tanya apa saja soal usaha. Pertanyaan diarahkan ke asisten yang cocok, dan namanya tampil di jawabannya. Kuota dihitung di asisten itu.", starters: ["Bagaimana usaha saya hari ini?", "Berapa pembayaran tunai hari ini?"] },
  { id: "keuangan", name: "Keuangan", hint: "Penjualan dan angka harian", empty: "Tanya soal penjualan usaha ini. Angka diambil dari laporan Studio, bukan ditebak.", starters: ["Penjualan 7 hari terakhir", "Ringkasan hari ini"] },
  { id: "pajak", name: "Pajak", hint: "Rekap PB1, bukan nasihat pajak", empty: "Tanya soal PB1 yang tercatat di pesanan. Ini rekap, bukan angka resmi: konfirmasikan ke konsultan pajak.", starters: ["Rekap PB1 bulan ini", "Proyeksi PB1 bulan ini"] },
  { id: "operasional", name: "Operasional", hint: "Pesanan menurut status", empty: "Tanya soal pesanan hari ini atau beberapa hari terakhir: berapa yang menunggu, diproses, selesai, atau dibatalkan.", starters: ["Pesanan hari ini menurut status", "Berapa pesanan dibatalkan minggu ini?"] },
  { id: "kasir", name: "Kasir", hint: "Pembayaran menurut metode", empty: "Tanya soal pembayaran: berapa tunai, QRIS, atau kartu, dan berapa yang dikembalikan.", starters: ["Pembayaran hari ini menurut metode", "Pembayaran 7 hari terakhir"] },
  { id: "crm", name: "CRM", hint: "Pelanggan bulan ini", empty: "Tanya soal pelanggan bulan ini dibanding bulan lalu: anggota baru, yang membeli, dan yang kembali. Hanya jumlah, tanpa nama atau kontak.", starters: ["Pelanggan bulan ini dibanding bulan lalu", "Berapa anggota baru bulan ini?"] },
  { id: "owner", name: "Owner", hint: "Gambaran usaha untuk pemilik", empty: "Tanya gambaran usaha: hari ini, beberapa hari terakhir, dan keadaan pesanan. Angka diambil dari laporan Studio.", starters: ["Bagaimana usaha saya hari ini?", "Gambaran 7 hari terakhir"] },
  { id: "onboarding", name: "Onboarding", hint: "Kesiapan menu", empty: "Tanya sejauh mana menu sudah siap: kategori, hidangan yang dijual, dan yang belum punya foto atau harga. Untuk memasukkan menu dari foto atau PDF, pakai Impor menu di Studio.", starters: ["Seberapa siap menu saya?", "Apa yang perlu dilengkapi?"] },
] as const;
type Persona = (typeof PERSONAS)[number];

const GROUP_STARTERS = ["Bagaimana usaha saya hari ini?", "Apa yang perlu saya perhatikan minggu ini?"] as const;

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

/** The face of one agent, at panel size. The name is always written beside it, so the drawing is decorative. */
function Avatar({ small, id }: { small?: boolean; id: string }) {
  const card = cardFor(id);
  return (
    <span className={small ? "agent-av agent-av-s" : "agent-av"} aria-hidden="true">
      <PersonaFace id={card.id} size={small ? 30 : 40} tint={card.tint} color={card.color} />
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
  const [group, setGroup] = useState<AgentGroup | null>(null);
  const PERSONA = PERSONAS.find((p) => p.id === personaId) ?? PERSONAS[0];
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [remembered, setRemembered] = useState<{ persona: string; question: string }[] | null>(null);
  const [forgotten, setForgotten] = useState(false);
  const [pools, setPools] = useState<Record<string, Pool>>({});
  // In "Otomatis" the quota shown is the one of the assistant that answered last.
  const lastPicked = [...turns].reverse().flatMap((t) => t.replies).reverse().find((r) => r.persona !== "auto")?.persona;
  const poolKey = personaId === "auto" ? lastPicked : personaId;
  const pool = poolKey ? pools[poolKey] : undefined;
  const poolPersona = PERSONAS.find((p) => p.id === poolKey) ?? PERSONA;
  // A group is only as usable as its emptiest member: that is the number that stops the next question.
  const groupLeft = group ? Math.min(...group.personas.map((p) => pools[p]?.remaining ?? Infinity)) : Infinity;
  const shownIds = useRef<string[]>([]);
  shownIds.current = shown.map((p) => p.id);
  // The Agen page and the Beranda box open the panel on an agent or a group from outside (AGT-11, AGT-12).
  useEffect(() => {
    const onOpen = (event: CustomEvent<AgentOpenDetail>) => {
      const detail = event.detail ?? {};
      if (detail.group) {
        const found = readGroups().find((g) => g.id === detail.group);
        const members = found ? cleanPersonas(found.personas, shownIds.current as CardId[]) : [];
        if (found && members.length >= GROUP_MIN) setGroup({ ...found, personas: members });
      } else {
        setGroup(null);
        if (detail.persona && shownIds.current.includes(detail.persona)) setPersonaId(detail.persona);
      }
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
  /** Writes one event into the reply of the agent it belongs to; a reply that is not there yet is made. */
  const patchReply = (id: number, persona: string, change: (reply: Reply) => Reply) =>
    patch(id, (turn) => {
      const found = turn.replies.some((r) => r.persona === persona);
      const replies = found
        ? turn.replies.map((r) => (r.persona === persona ? change(r) : r))
        : [...turn.replies, change({ persona, sentences: [], tables: [], state: "thinking" })];
      return { ...turn, replies };
    });

  async function ask(text: string) {
    const id = ++counter.current;
    const members = group ? group.personas : [PERSONA.id];
    setForgotten(false);
    setTurns((all) => [...all, { id, question: text, replies: members.map((p) => ({ persona: p, sentences: [], tables: [], state: "thinking" as const })) }]);
    setBusy(true);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const res = await fetch(`/admin/m/${slug}/agent/${group ? "group" : "run"}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(group ? { personas: group.personas, question: text, stream: true } : { persona: PERSONA.id, question: text, stream: true }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const message = body?.error && res.status !== 429 ? body.error : (ERRORS[res.status] ?? "Asisten belum bisa menjawab. Coba lagi.");
        patch(id, (t) => ({ ...t, replies: t.replies.map((r) => ({ ...r, state: "error", error: message })) }));
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      // A single-agent answer may leave the persona off its events: it is the one that was asked.
      const fallback = members[0];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseLines(buffer);
        buffer = parsed.rest;
        for (const event of parsed.events) {
          const who = event.type === "error" ? undefined : (event.persona ?? fallback);
          if (event.type === "status" && who) patchReply(id, who, (r) => r);
          else if (event.type === "table" && who) patchReply(id, who, (r) => ({ ...r, tables: [...r.tables, event.table] }));
          else if (event.type === "text" && who) patchReply(id, who, (r) => ({ ...r, sentences: [...r.sentences, event.text] }));
          else if (event.type === "done" && who) patchReply(id, who, (r) => ({ ...r, state: r.state === "error" ? "error" : "done" }));
          else if (event.type === "error") patch(id, (t) => ({ ...t, replies: t.replies.map((r) => ({ ...r, state: "error", error: event.error })) }));
        }
      }
      patch(id, (t) => ({ ...t, replies: t.replies.map((r) => (r.state === "thinking" ? { ...r, state: "done" } : r)) }));
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      patch(id, (t) => ({ ...t, replies: t.replies.map((r) => ({ ...r, state: "error", error: "Koneksi terputus. Coba lagi." })) }));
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

  const title = group ? group.name : PERSONA.name;
  const hint = group ? `${group.personas.length} agen menjawab sekaligus` : PERSONA.hint;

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
            {group ? (
              <span className="agent-av agent-av-group" aria-hidden="true">
                {group.personas.slice(0, 3).map((p) => {
                  const card = cardFor(p);
                  return <PersonaFace key={p} id={card.id} size={26} tint={card.tint} color={card.color} />;
                })}
              </span>
            ) : (
              <Avatar id={PERSONA.id} />
            )}
            <div>
              <DialogTitle asChild>
                <h2>{title}</h2>
              </DialogTitle>
              <small id="agent-hint">{hint}</small>
            </div>
            {group ? (
              groupLeft !== Infinity ? (
                <p className="agent-pool" data-state={groupLeft === 0 ? "out" : groupLeft <= 50 ? "near" : "ok"}>
                  Kuota grup: sisa {groupLeft} pertanyaan
                  <span className="agent-sr"> pada agen yang paling sedikit sisanya</span>
                </p>
              ) : null
            ) : pool ? (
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
          {group ? (
            <div className="agent-who" role="group" aria-label="Anggota grup">
              {group.personas.map((p) => (
                <span key={p} className="agent-chip agent-chip-static">
                  {cardFor(p).name}
                </span>
              ))}
              <button type="button" className="agent-link" onClick={() => setGroup(null)} disabled={busy}>
                Keluar grup
              </button>
            </div>
          ) : (
            <div className="agent-who" role="group" aria-label="Pilih asisten">
              {shown.map((p) => (
                <button key={p.id} type="button" className="agent-chip" aria-pressed={p.id === personaId} onClick={() => setPersonaId(p.id)} disabled={busy}>
                  {p.name}
                </button>
              ))}
            </div>
          )}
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
                <p>{group ? "Satu pertanyaan dikirim ke semua anggota grup. Tiap anggota menjawab dengan tugasnya sendiri, dan kuota terpakai satu untuk tiap anggota." : PERSONA.empty}</p>
                <div className="agent-chips">
                  {(group ? GROUP_STARTERS : PERSONA.starters).map((s) => (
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
                {turn.replies.map((reply) => {
                  const card = cardFor(reply.persona);
                  return (
                    <div key={reply.persona} className="agent-ag">
                      <Avatar small id={reply.persona} />
                      <div className="agent-bub">
                        {group ? <p className="agent-bub-who">{card.name}</p> : null}
                        {reply.state === "thinking" && reply.sentences.length === 0 && reply.tables.length === 0 ? (
                          <p className="agent-thinking">
                            <span className="agent-dots" aria-hidden="true">
                              <span />
                              <span />
                              <span />
                            </span>
                            {card.name} sedang mengambil data…
                          </p>
                        ) : null}
                        {reply.tables.map((table) => (
                          <DataTable key={table.id} table={table} slug={slug} />
                        ))}
                        {reply.sentences.length > 0 ? (
                          <p className="agent-words">
                            {reply.sentences.map((s, i) => (
                              <span key={i} className="agent-sentence">
                                {s}{" "}
                              </span>
                            ))}
                          </p>
                        ) : null}
                        {reply.state === "error" ? (
                          <p className="agent-warn" role="alert">
                            {reply.error}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
            <div ref={end} />
          </div>
          <form className="agent-comp" onSubmit={submit}>
            <label className="agent-sr" htmlFor="agent-q">
              Pertanyaan untuk {title}
            </label>
            <input id="agent-q" data-autofocus value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000} placeholder={`Tanya ${title}…`} autoComplete="off" />
            <button type="submit" className="agent-btn" disabled={busy || !question.trim()}>
              Kirim
            </button>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
