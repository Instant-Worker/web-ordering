/**
 * The colours a dish label can take (#121). A fixed list, not a free colour picker, so every label's
 * text reads at WCAG AA (4.5:1) on its own background whatever the merchant's brand colours are.
 * The keys are stored in `menu_tags.color`; the database refuses any other key.
 */

export const TAG_COLORS = ["red", "orange", "green", "blue", "purple", "gray"] as const;

export type TagColor = (typeof TAG_COLORS)[number];

export const TAG_PALETTE: Record<TagColor, { label: string; text: string; background: string }> = {
  red: { label: "Merah", text: "#9f1d14", background: "#fde8e6" },
  orange: { label: "Oranye", text: "#8a3d00", background: "#fdecd3" },
  green: { label: "Hijau", text: "#1d6430", background: "#e2f3e5" },
  blue: { label: "Biru", text: "#1d4f91", background: "#e3edfb" },
  purple: { label: "Ungu", text: "#5b2d91", background: "#efe6fa" },
  gray: { label: "Abu-abu", text: "#3f3f3c", background: "#ececea" },
};

export function isTagColor(value: unknown): value is TagColor {
  return typeof value === "string" && (TAG_COLORS as readonly string[]).includes(value);
}
