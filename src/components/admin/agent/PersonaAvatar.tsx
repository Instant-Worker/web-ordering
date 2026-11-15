import type { PersonaCard } from "@/lib/agent/persona-cards";

/**
 * Where the final illustrations go: card id to an image under /public. Empty today, so every card draws its
 * placeholder (a tinted circle with the first letter). Filling an entry here swaps the art everywhere.
 */
export const PERSONA_ART: Partial<Record<PersonaCard["id"], string>> = {};

export function PersonaAvatar({ card, size = 44 }: { card: PersonaCard; size?: number }) {
  const art = PERSONA_ART[card.id];
  const style = { width: size, height: size, fontSize: Math.round(size * 0.36), background: card.tint, color: card.color };
  // Decorative: the name and field are always written next to it.
  return art ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="agent-avatar" src={art} alt="" width={size} height={size} style={style} />
  ) : (
    <span className="agent-avatar" aria-hidden="true" style={style}>
      {card.letter}
    </span>
  );
}
