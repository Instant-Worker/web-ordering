"use client";

import { Search, Users, X } from "lucide-react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import { AGENT_OPEN_EVENT, PERSONA_CARDS, cardFor, type AgentOpenDetail, type CardId, type PersonaCard } from "@/lib/agent/persona-cards";
import { GROUP_MAX, GROUP_MIN, cleanPersonas, groupsServerSnapshot, groupsSnapshot, newGroupId, subscribeGroups, writeGroups, type AgentGroup } from "@/lib/agent/groups";
import { PersonaAvatar } from "./PersonaAvatar";
import { PersonaFace } from "./PersonaFace";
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
  return (
    <li className="agent-card" data-state={state}>
      <PersonaAvatar card={card} size={64} />
      <h3>{card.name}</h3>
      <p className="agent-card-field">{card.field}</p>
      {state === "no" ? <span className="agent-card-pill">Nonaktif</span> : null}
      <p className="agent-card-about">{card.about}</p>
      <button type="button" className="agent-card-button" disabled={state === "no"} onClick={() => openAgent({ persona: card.id })}>
        {state === "no" ? "Tidak aktif" : `Chat dengan ${card.name}`}
      </button>
    </li>
  );
}

function GroupCard({ group, onDelete }: { group: AgentGroup; onDelete: () => void }) {
  const members = group.personas.map(cardFor);
  return (
    <li className="agent-group">
      <span className="agent-group-faces" aria-hidden="true">
        {members.map((m) => (
          <PersonaFace key={m.id} id={m.id} size={30} tint={m.tint} color={m.color} />
        ))}
      </span>
      <div className="agent-group-body">
        <h3>{group.name}</h3>
        <p>{members.map((m) => m.name).join(" · ")}</p>
      </div>
      <button type="button" className="agent-card-button" onClick={() => openAgent({ group: group.id })}>
        Tanya grup
      </button>
      <button type="button" className="agent-group-del" aria-label={`Hapus grup ${group.name}`} onClick={onDelete}>
        <X size={18} aria-hidden="true" />
      </button>
    </li>
  );
}

/**
 * Makes a group (AGT-12): pick two to four agents and the panel asks all of them at once. The list stays in
 * this browser, so the hint says that instead of pretending it is a shared setting.
 */
function NewGroup({ allowed, onClose, onSave }: { allowed: readonly CardId[]; onClose: () => void; onSave: (group: AgentGroup) => void }) {
  const choices = PERSONA_CARDS.filter((c) => c.id !== "auto" && allowed.includes(c.id));
  const [name, setName] = useState("Grup saya");
  const [picked, setPicked] = useState<CardId[]>([]);
  const id = useId();
  const toggle = (cardId: CardId) =>
    setPicked((all) => (all.includes(cardId) ? all.filter((p) => p !== cardId) : all.length >= GROUP_MAX ? all : [...all, cardId]));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (picked.length < GROUP_MIN) return;
    onSave({ id: newGroupId(), name: name.trim() || "Grup saya", personas: picked });
  };
  return (
    <Dialog onClose={onClose} scrimClassName="agent-dialog-scrim" className="agent-newgroup" describedBy={`${id}-hint`}>
      <form className="agent-newgroup-form" onSubmit={submit}>
        <DialogTitle asChild>
          <h2>Buat grup</h2>
        </DialogTitle>
        <p id={`${id}-hint`} className="agent-newgroup-hint">
          Satu pertanyaan dikirim ke semua anggota, dan tiap anggota menjawab dengan tugasnya sendiri. Kuota terpakai satu untuk tiap anggota.
        </p>
        <label className="agent-newgroup-name" htmlFor={`${id}-name`}>
          Nama grup
          <input id={`${id}-name`} data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        </label>
        <fieldset className="agent-newgroup-list">
          <legend>
            Anggota grup: {picked.length} dipilih, paling banyak {GROUP_MAX}
          </legend>
          {choices.map((c) => (
            <label key={c.id} className="agent-newgroup-pick" data-picked={picked.includes(c.id)}>
              <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
              <PersonaAvatar card={c} size={34} />
              <span>
                <b>{c.name}</b>
                <small>{c.field}</small>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="agent-newgroup-actions">
          <button type="button" className="agent-link" onClick={onClose}>
            Batal
          </button>
          <button type="submit" className="agent-card-button" disabled={picked.length < GROUP_MIN}>
            Buat grup
          </button>
        </div>
      </form>
    </Dialog>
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

/*
 * What the agent can reach outside Studio (AGT-13). Two are Servana's own channels; the rest go through
 * Composio, which holds the merchant's OAuth token so we never do. Every row is still "Segera": this is the
 * shape of the screen, and each button stays disabled until its connect route exists.
 */
const CONNECTIONS: { name: string; about: string; kind: "channel" | "toolkit" }[] = [
  { name: "Google Sheets", about: "Kirim laporan penjualan atau HPP ke spreadsheet milik Anda, sesuai jadwal.", kind: "toolkit" },
  { name: "Google Business Profile", about: "Perbarui jam buka dan balas ulasan Google Maps, setelah Anda setujui.", kind: "toolkit" },
  { name: "Instagram", about: "Siapkan unggahan promo dari menu Anda, terbit setelah Anda setujui.", kind: "toolkit" },
  { name: "Telegram", about: "Tanya agen dari Telegram. Persetujuan yang mengubah data tetap hanya di Studio.", kind: "channel" },
  { name: "WhatsApp owner", about: "Ringkasan dan tanya jawab lewat WhatsApp Anda, dikirim lewat OpenWA.", kind: "channel" },
];

function Connections() {
  return (
    <>
      <p className="agent-conn-note">Agen hanya membaca data Studio sampai Anda menghubungkan akun. Setiap tindakan di luar Studio menunggu persetujuan Anda.</p>
      <ul className="agent-connections">
        {CONNECTIONS.map((c) => (
          <li key={c.name} className="agent-connection">
            <div>
              <h3>{c.name}</h3>
              <span className="agent-card-pill">{c.kind === "toolkit" ? "Menyusul" : "Segera"}</span>
              <p>{c.about}</p>
            </div>
            {/* TODO(AGT-13): enable per toolkit once its connect route and approval action exist. */}
            <button type="button" className="agent-card-button" disabled>
              Belum tersedia
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The Agen page (AGT-11): a card per agent, groups of agents (AGT-12), a search box, history, and the
 * connections to come. A card opens the floating panel on that agent. `off` says an admin switched the agent
 * off: the cards stay in view but cannot be opened.
 */
export function AgentGallery({ slug, allowed, off }: { slug: string; allowed: readonly CardId[]; off?: string }) {
  const [tab, setTab] = useState<Tab>("agen");
  const [query, setQuery] = useState("");
  const groups = useSyncExternalStore(subscribeGroups, groupsSnapshot, groupsServerSnapshot);
  const [creating, setCreating] = useState(false);
  const searchId = useId();
  // A group may name an agent this login may no longer ask: it is drawn without that member, and hidden when too few are left.
  const usable = useMemo(
    () => groups.map((g) => ({ ...g, personas: cleanPersonas(g.personas, allowed) })).filter((g) => g.personas.length >= GROUP_MIN),
    [groups, allowed],
  );
  const cards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PERSONA_CARDS.filter((c) => !q || `${c.name} ${c.field} ${c.about}`.toLowerCase().includes(q));
  }, [query]);

  const save = (group: AgentGroup) => {
    writeGroups([...groups, group]);
    setCreating(false);
    openAgent({ group: group.id });
  };
  const remove = (id: string) => writeGroups(groups.filter((g) => g.id !== id));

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
          <>
            <section className="agent-groups" aria-labelledby="agent-groups-title">
              <div className="agent-groups-head">
                <h2 id="agent-groups-title">Grup</h2>
                <button type="button" className="agent-group-new" onClick={() => setCreating(true)} disabled={!!off || allowed.length < GROUP_MIN}>
                  <Users size={18} aria-hidden="true" />
                  Buat grup
                </button>
              </div>
              {off ? (
                <p className="agent-empty">Grup tidak bisa dipakai selama asisten dimatikan.</p>
              ) : usable.length ? (
                <ul className="agent-group-list">
                  {usable.map((g) => (
                    <GroupCard key={g.id} group={g} onDelete={() => remove(g.id)} />
                  ))}
                </ul>
              ) : (
                <p className="agent-empty">
                  Belum ada grup. Grup bertanya ke beberapa agen sekaligus, dan tiap agen menjawab dengan tugasnya sendiri. Daftar grup tersimpan di browser ini.
                </p>
              )}
            </section>
            <section aria-labelledby="agent-cards-title">
              <h2 id="agent-cards-title" className="agent-cards-title">
                Agen
              </h2>
              {cards.length ? (
                <ul className="agent-cards">
                  {cards.map((c) => (
                    <AgentCard key={c.id} card={c} state={off || (c.id !== "auto" && !allowed.includes(c.id)) ? "no" : "on"} />
                  ))}
                </ul>
              ) : (
                <p className="agent-empty">Tidak ada agen yang cocok dengan “{query}”.</p>
              )}
            </section>
          </>
        ) : tab === "riwayat" ? (
          <History slug={slug} allowed={allowed} />
        ) : (
          <Connections />
        )}
      </div>
      {creating ? <NewGroup allowed={allowed} onClose={() => setCreating(false)} onSave={save} /> : null}
    </div>
  );
}
