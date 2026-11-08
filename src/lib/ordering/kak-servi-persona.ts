/** What guests see of Kak Servi: the name and picture a merchant set in Studio, or the built-in ones (ROB-01, ADR-107). */
export interface KakServiPersona {
  name: string;
  /** The merchant's own picture; null means the built-in avatar. */
  avatarUrl: string | null;
}

export const DEFAULT_AVATAR = "/brand/kak-servi-terang.svg";
export const DEFAULT_PERSONA: KakServiPersona = { name: "Kak Servi", avatarUrl: null };
