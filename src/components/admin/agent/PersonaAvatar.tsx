import type { PersonaCard } from "@/lib/agent/persona-cards";
import { PersonaFace } from "./PersonaFace";

/**
 * The face of an agent, at any size. The drawing lives in PersonaFace; this keeps the one CSS class the
 * cards and the history list share, so the round shape and the greyed-out state stay in one place.
 */
export function PersonaAvatar({ card, size = 44 }: { card: PersonaCard; size?: number }) {
  return (
    <span className="agent-avatar" style={{ width: size, height: size, background: card.tint }}>
      <PersonaFace id={card.id} size={size} tint={card.tint} color={card.color} />
    </span>
  );
}
