"use client";

import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { AGENT_OPEN_EVENT, PERSONA_CARDS, cardFor, type AgentOpenDetail, type CardId, type PersonaCard } from "@/lib/agent/persona-cards";
import { PersonaAvatar } from "./PersonaAvatar";
import "./agent-gallery.css";

type Tab = "agen" | "riwayat" | "koneksi";
const TABS: { id: Tab; label: string }[] = [
  { id: "agen", label: "Agen saya" },
  { id: "riwayat", label: "Riwayat" },
  { id: "koneksi", label: "Koneksi" },
];

/** Opens the floating panel on an agent, from anywhere on the page. */
export function openAgent(detail: AgentOpenDetail) {
  window.dispatchEvent(new CustomEvent<AgentOpenDetail>(AGENT_OPEN_EVENT, { detail }));
}

function AgentCard({ card, state }: { card: PersonaCard; state: "on" | "no" }) {
  const nameId = useId();
  return (
    <li className="agent-card" data-state={state}>
      <PersonaAvatar card={card} size={64} />
      <h3 id={nameId}>{card.name}</h3>
      <p className="agent-card-field">{card.field}</p>
      {state === "no" ? <span className="agent-card-pill">Nonaktif</span> : null}
      <p className="agent-card-about">{card.about}</p>
      <button type="button" className="agent-card-button" disabled={state === "no"} aria-labelledby={nameId} onClick={() => openAgent({ persona: card.id })}>
        {state === "no" ? "Tidak aktif" : `Chat dengan ${card.name}`}
      </button>
    </li>
  );
}

function History({ slug, allowed }: { slug: string; allowed: readonly CardId[] }) {
  const [items, setItems] = useState<{ persona: string; question: string }[] | null>(null);
  useEffect(() => {
    let live = true;
    void fetch(`/admin/m/${slug}/agent/memory`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { items?: { persona: string; question: string }[] } | null) => live && setItems(body?.items ?? []))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [slug]);
  if (items === null) return <p className="agent-empty" role="status">Memuat riwayat…</p>;
  const shown = items.filter((i) => allowed.includes(i.persona as CardId));
  if (!shown.length) return <p className="agent-empty">Belum ada pertanyaan. Pertanyaan yang Anda ajukan ke agen tampil di sini selama 90 hari.</p>;
  return (
    <ul className="agent-history">
      {shown.map((item, i) => {
        const card = cardFor(item.persona);
        return (
          <li key={i}>
            <PersonaAvatar card={card} size={30} />
            <span>{item.question}</span>
            <button type="button" className="agent-link" onClick={() => openAgent({ persona: card.id, question: item.question })}>
              Tanya lagi
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Connections() {
  return (
    <ul className="agent-connections">
      {[
        { name: "Telegram", about: "Tanya agen dari Telegram. Persetujuan yang mengubah data tetap hanya di Studio." },
        { name: "WhatsApp owner", about: "Ringkasan dan tanya jawab lewat WhatsApp Anda, dikirim lewat OpenWA." },
      ].map((c) => (
        <li key={c.name} className="agent-connection">
          <div>
            <h3>{c.name}</h3>
            <span className="agent-card-pill">Segera</span>
            <p>{c.about}</p>
          </div>
          <button type="button" className="agent-card-button" disabled>
            Segera hadir
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The Agen page (AGT-11): a card per agent, a search box, history, and the connections to come. A card opens the floating
 * panel on that agent. `off` says an admin switched the agent off: the cards stay in view but cannot be opened.
 */
export function AgentGallery({ slug, allowed, off }: { slug: string; allowed: readonly CardId[]; off?: string }) {
  const [tab, setTab] = useState<Tab>("agen");
  const [query, setQuery] = useState("");
  const searchId = useId();
  const cards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PERSONA_CARDS.filter((c) => !q || `${c.name} ${c.field} ${c.about}`.toLowerCase().includes(q));
  }, [query]);

  return (
    <div className="agent-gallery">
      <header className="agent-gallery-head">
        <div>
          <h1>Agen</h1>
          <p>Pilih agen untuk ditanya, atau biarkan Otomatis memilihkan.</p>
        </div>
        <label className="agent-search" htmlFor={searchId}>
          <Search size={16} aria-hidden="true" />
          <span className="admin-visually-hidden">Cari agen</span>
          <input id={searchId} type="search" placeholder="Cari agen" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </header>
      {off ? (
        <p className="agent-banner" role="status">
          {off}
        </p>
      ) : null}
      <div className="agent-tabs" role="tablist" aria-label="Bagian Agen">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`agent-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="agent-tabpanel" onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div id="agent-tabpanel" role="tabpanel" aria-labelledby={`agent-tab-${tab}`}>
        {tab === "agen" ? (
          cards.length ? (
            <ul className="agent-cards">
              {cards.map((c) => (
                <AgentCard key={c.id} card={c} state={off || (c.id !== "auto" && !allowed.includes(c.id)) ? "no" : "on"} />
              ))}
            </ul>
          ) : (
            <p className="agent-empty">Tidak ada agen yang cocok dengan “{query}”.</p>
          )
        ) : tab === "riwayat" ? (
          <History slug={slug} allowed={allowed} />
        ) : (
          <Connections />
        )}
      </div>
    </div>
  );
}
