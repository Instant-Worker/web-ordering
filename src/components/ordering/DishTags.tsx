"use client";

import { TagChip } from "@/components/menu/TagChip";
import { TAG_PALETTE } from "@/lib/menu/tag-palette";
import { tagName, tagsOf } from "@/lib/ordering/tags";
import type { MenuItem, MenuSnapshot, MenuTag } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

/** A dish's labels as the merchant wrote them, in the guest's language. Nothing when it has none. */
export function DishTagList({ menu, menuItem, className = "dish-tags" }: { menu: MenuSnapshot; menuItem: MenuItem; className?: string }) {
  const { locale } = useOrder();
  const tags = tagsOf(menu, menuItem);
  if (!tags.length) return null;
  // Plain text: on a card it sits inside the dish button, where list roles are not allowed.
  return (
    <span className={className}>
      {tags.map((tag) => (
        <TagChip key={tag.id} name={tagName(tag, locale)} color={tag.color} />
      ))}
    </span>
  );
}

/** The label filter row: one label at a time, or every dish with "All". Each chip is a toggle button. */
export function TagFilter({ tags, selected, onSelect }: { tags: MenuTag[]; selected: string | null; onSelect: (tagId: string | null) => void }) {
  const { copy, locale } = useOrder();
  if (!tags.length) return null;
  return (
    <div className="tag-filter" role="group" aria-label={copy.tags.filterLabel}>
      <button type="button" className="tag-filter__chip" aria-pressed={selected === null} onClick={() => onSelect(null)}>
        {copy.tags.all}
      </button>
      {tags.map((tag) => {
        const palette = TAG_PALETTE[tag.color];
        const pressed = selected === tag.id;
        return (
          <button
            key={tag.id}
            type="button"
            className="tag-filter__chip"
            aria-pressed={pressed}
            onClick={() => onSelect(pressed ? null : tag.id)}
            style={pressed ? { color: palette.text, background: palette.background, borderColor: palette.text } : undefined}
          >
            <span className="tag-filter__dot" style={{ background: palette.text }} aria-hidden="true" />
            {tagName(tag, locale)}
          </button>
        );
      })}
    </div>
  );
}
