"use client";

import { useId, useState, type FormEvent } from "react";
import { openAgent } from "./AgentGallery";
import "./agent-gallery.css";

/** Questions a first-time owner can tap; each opens the panel on Otomatis, which picks the agent. */
export const HERO_SUGGESTIONS = ["Penjualan 7 hari terakhir per hari", "Menu terlaris bulan ini", "Berapa laba bulan ini?"] as const;

/**
 * The ask box on Beranda (AGT-11). It asks nothing itself: it opens the agent panel with the question
 * filled in, so the answer, quota and memory all come from the one panel.
 */
export function AgentHero() {
  const [text, setText] = useState("");
  const id = useId();
  const ask = (question: string) => openAgent({ persona: "auto", question });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const question = text.trim();
    if (question) ask(question);
  };
  return (
    <section className="agent-hero" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>Tanya asisten</h2>
      <p className="admin-muted">Tanya soal penjualan, menu, dan laba toko Anda. Jawabannya dari data Studio.</p>
      <form className="agent-hero-form" onSubmit={submit}>
        <input aria-label="Pertanyaan untuk asisten" value={text} onChange={(e) => setText(e.target.value)} placeholder="Contoh: penjualan kemarin berapa?" maxLength={500} />
        <button type="submit" className="agent-card-button" disabled={!text.trim()}>
          Tanya
        </button>
      </form>
      <div className="agent-hero-chips">
        {HERO_SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="agent-chip" onClick={() => ask(s)}>
            {s}
          </button>
        ))}
      </div>
    </section>
  );
}
