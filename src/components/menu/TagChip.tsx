import { TAG_PALETTE, type TagColor } from "@/lib/menu/tag-palette";

/** One dish label as guests see it. Studio uses the same chip for its preview, so what staff see is what guests get. */
export function TagChip({ name, color }: { name: string; color: TagColor }) {
  const palette = TAG_PALETTE[color];
  return (
    <span className="menu-tag" style={{ color: palette.text, background: palette.background }}>
      {name}
    </span>
  );
}
