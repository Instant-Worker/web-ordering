import type { CardId } from "@/lib/agent/persona-cards";

/*
 * The face of an agent (AGT-11). Drawn, not illustrated by a model: one flat SVG per persona so the same face
 * appears at 30 px in the history list and 64 px on the card, in any theme, with no image request.
 * What differs between them is hairline and one work accessory, the way a team looks different at a glance.
 * Every face is decorative: the name is always written next to it.
 */

/** Accessories are drawn in this ink, not in the persona's colour: at 30 px a coloured prop disappears into the shirt. */
const INK = "#1c2528";

type Face = {
  skin: string;
  hair: string;
  /** Back hair behind the head: shape and size, drawn first. */
  back: string;
  /** Fringe over the forehead. */
  front: string;
  /** One accessory that says what the job is. */
  mark?: React.ReactNode;
};

const FACES: Record<Exclude<CardId, "auto">, Face> = {
  keuangan: {
    skin: "#e3ad84",
    hair: "#2b2422",
    back: "M32,9c-9,0-15,6-15,15v10h30V24C47,15,41,9,32,9z",
    front: "M17,25c1-9,7-14,15-14s14,5,15,14c-4-6-9-8-15-8S21,19,17,25z",
    // Glasses: the one prop that says "this one reads the numbers".
    mark: (
      <g fill="none" stroke={INK} strokeWidth="1.7">
        <circle cx="26" cy="29" r="4.4" />
        <circle cx="38" cy="29" r="4.4" />
        <path d="M30.4,29h3.2" />
      </g>
    ),
  },
  pajak: {
    skin: "#dca277",
    hair: "#20191a",
    back: "M32,9c-10,0-16,7-16,16v9h32v-9C48,16,42,9,32,9z",
    front: "M16,26c2-9,7-15,16-15s14,6,16,15c-3-7-9-10-16-10S19,19,16,26z",
    // A pen behind the ear: documents, not opinions.
    mark: (
      <g stroke={INK} strokeWidth="2.4" strokeLinecap="round">
        <path d="M45.5,20v9" />
        <path d="M45.5,20l1.6-1.6" />
      </g>
    ),
  },
  operasional: {
    skin: "#cf9166",
    hair: "#241d1a",
    back: "M32,10c-8,0-13,5-13,13v9h26v-9C45,15,40,10,32,10z",
    front: "M19,24c1-8,6-12,13-12s12,4,13,12c-3-5-8-7-13-7S22,19,19,24z",
    // A cap: a dome over the head and a brim to the right, so it cannot be read as a headband.
    mark: (
      <g fill={INK}>
        <path d="M18,23a14,14 0 0 1 28,0z" />
        <path d="M44,23h6a2,2 0 0 1 0,3h-6z" />
      </g>
    ),
  },
  kasir: {
    skin: "#f0c49b",
    hair: "#4a3428",
    back: "M32,9c-9,0-15,6-15,15v11h30V24C47,15,41,9,32,9z",
    front: "M18,25c2-8,7-13,14-13s12,5,14,13c-4-6-8-9-14-9S22,19,18,25z",
    // An earring: the one at the counter.
    mark: <circle cx="45.5" cy="33" r="2.4" fill="#b8860b" />,
  },
  crm: {
    skin: "#c9875c",
    hair: "#241c1a",
    back: "M32,8c-10,0-16,6-16,15v10h32V23C48,14,42,8,32,8z",
    front: "M16,24c2-9,8-14,16-14s14,5,16,14c-4-7-9-10-16-10S20,17,16,24z",
    // A bun: someone people come back to.
    mark: <circle cx="32" cy="6.5" r="4.5" fill={INK} />,
  },
  owner: {
    skin: "#e3ad84",
    hair: "#4d4543",
    back: "M32,9c-8,0-14,6-14,14v10h28V23C46,15,40,9,32,9z",
    front: "M18,24c1-8,6-13,14-13s13,5,14,13c-4-6-8-8-14-8S22,18,18,24z",
    // A collar, not a uniform.
    mark: <path d="M27,45l5,4l5-4" fill="none" stroke={INK} strokeWidth="1.9" strokeLinejoin="round" />,
  },
  onboarding: {
    skin: "#eec6a3",
    hair: "#3a2c25",
    back: "M32,9c-9,0-15,6-15,15v9h30v-9C47,15,41,9,32,9z",
    front: "M17,25c2-9,7-14,15-14s13,5,15,14c-4-7-9-9-15-9S21,18,17,25z",
    // A headset: the one who walks you through it.
    mark: (
      <g fill="none" stroke={INK} strokeWidth="1.8">
        <path d="M16,30v-4a16,16 0 0 1 32,0v4" />
        <rect x="12.5" y="28" width="5.5" height="9" rx="2.5" fill={INK} stroke="none" />
        <rect x="46" y="28" width="5.5" height="9" rx="2.5" fill={INK} stroke="none" />
      </g>
    ),
  },
};

/** Three faces for "Otomatis": it is not a person, it is the one who picks the person. */
function Picker() {
  return (
    <g>
      <circle cx="24" cy="26" r="9" fill="#cfeaf0" stroke="#fff" strokeWidth="2" />
      <circle cx="40" cy="26" r="9" fill="#d5def0" stroke="#fff" strokeWidth="2" />
      <circle cx="32" cy="40" r="9" fill="#d6efe3" stroke="#fff" strokeWidth="2" />
      <circle cx="24" cy="26" r="2" fill="#0b6477" />
      <circle cx="40" cy="26" r="2" fill="#213a57" />
      <circle cx="32" cy="40" r="2" fill="#1d6b4f" />
    </g>
  );
}

export function PersonaFace({ id, size = 44, tint, color }: { id: CardId; size?: number; tint: string; color: string }) {
  const face = id === "auto" ? null : FACES[id];
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false">
      <circle cx="32" cy="32" r="32" fill={tint} />
      {face ? (
        <>
          <path d={face.back} fill={face.hair} />
          {/* Shoulders in the persona's own colour, so a face is still recognisable at 30 px without a name. */}
          <path d="M8,64c0-11,10-17,24-17s24,6,24,17z" fill={color} />
          <rect x="28" y="37" width="8" height="9" rx="4" fill={face.skin} />
          <ellipse cx="32" cy="28" rx="13" ry="14" fill={face.skin} />
          <path d={face.front} fill={face.hair} />
          <circle cx="26.5" cy="29" r="1.7" fill={INK} />
          <circle cx="37.5" cy="29" r="1.7" fill={INK} />
          <path d="M28.5,34.5c1.6,1.8,5.4,1.8,7,0" fill="none" stroke={INK} strokeWidth="1.6" strokeLinecap="round" />
          {face.mark}
        </>
      ) : (
        <Picker />
      )}
    </svg>
  );
}
