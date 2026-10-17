"use client";

import { useId, useState } from "react";
import type { ReusableGroup } from "@/lib/menu/reusable-groups";
import { describeRange } from "@/lib/menu/selection-rule";
import { formatIdr } from "@/lib/ordering/cart";

/** Above this many groups the list gets a search field. */
const FILTER_FROM = 7;

export function optionSummary(group: ReusableGroup): string {
  return group.options.map((option) => (option.priceDelta > 0 ? `${option.name} +${formatIdr(option.priceDelta)}` : option.name)).join(", ");
}

/**
 * Customization groups already on other menus, as checkboxes named `groupIds`. Picked groups are
 * copied, which the line above the list says, so staff know an edit later stays on one menu.
 */
export function ReusableGroupPicker({ groups }: { groups: ReusableGroup[] }) {
  const id = useId();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const shown = query ? groups.filter((group) => `${group.name} ${optionSummary(group)}`.toLowerCase().includes(query)) : groups;

  return (
    <>
      <p className="admin-muted">
        Grup yang dipilih disalin ke menu ini. Mengubahnya nanti hanya mengubah menu ini, bukan menu lain yang memakai grup yang sama.
      </p>
      {groups.length >= FILTER_FROM && (
        <>
          <label htmlFor={`${id}-filter`} className="admin-visually-hidden">
            Cari grup
          </label>
          <input
            id={`${id}-filter`}
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Cari grup, misalnya pedas"
            autoComplete="off"
          />
        </>
      )}
      <ul className="studio-quick-groups">
        {groups.map((group) => (
          // Filtered out rows stay in the form so a picked group is not lost while searching.
          <li key={group.id} hidden={!shown.includes(group)}>
            <label className="studio-quick-group">
              <input type="checkbox" name="groupIds" value={group.id} />
              <span>
                <strong>{group.name}</strong>
                <small>
                  {describeRange(group.minSelect, group.maxSelect)}. {optionSummary(group)}
                </small>
                <small className="admin-muted">Dipakai di {group.dishIds.length} menu</small>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {query && shown.length === 0 && <p className="admin-muted">Tidak ada grup dengan kata &ldquo;{filter.trim()}&rdquo;.</p>}
    </>
  );
}
