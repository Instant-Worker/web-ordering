"use client";

import { useId, useState } from "react";
import { groupSetsPrice, optionPriceSpan, type ReusableGroup } from "@/lib/menu/reusable-groups";
import { describeRange } from "@/lib/menu/selection-rule";
import { formatIdr } from "@/lib/ordering/cart";

/** Above this many groups the list gets a search field. */
const FILTER_FROM = 7;

/** "Keju +Rp5.000, Sambal": each option with its extra, and the range when stores or channels charge another price. */
export function optionSummary(group: ReusableGroup): string {
  return group.options
    .map((option) => {
      const span = optionPriceSpan(option);
      if (span.min !== span.max) return `${option.name} +${formatIdr(span.min)} sampai +${formatIdr(span.max)} tergantung cabang`;
      return span.max > 0 ? `${option.name} +${formatIdr(span.max)}` : option.name;
    })
    .join(", ");
}

/**
 * Customization groups already on other items, as checkboxes named `groupIds`. A picked group is
 * shared with the items that carry it (ADR-056), which the line above the list says.
 */
export function ReusableGroupPicker({ groups, canPrice }: { groups: ReusableGroup[]; canPrice: boolean }) {
  const id = useId();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const shown = query ? groups.filter((group) => `${group.name} ${optionSummary(group)}`.toLowerCase().includes(query)) : groups;

  return (
    <>
      <p className="admin-muted">
        Grup yang dipilih dipakai bersama dengan item yang tercantum di bawahnya: nama, aturan, dan pilihannya nanti diubah sekali untuk semuanya. Mengeluarkan pilihan dan harga per cabang tetap per item. Di editor item, grup bisa dilepas dari grup bersama.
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
              <input type="checkbox" name="groupIds" value={group.id} disabled={!canPrice && groupSetsPrice(group)} />
              <span>
                <strong>{group.name}</strong>
                <small>
                  {describeRange(group.minSelect, group.maxSelect)}. {optionSummary(group)}
                </small>
                <small className="admin-muted">Dipakai di {group.dishIds.length} item</small>
                {!canPrice && groupSetsPrice(group) ? (
                  <small className="admin-muted">Ada pilihan berbayar, jadi grup ini butuh izin mengubah harga. Minta Owner memakainya, atau memberi akun Anda izin harga.</small>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {query && shown.length === 0 && <p className="admin-muted">Tidak ada grup dengan kata &ldquo;{filter.trim()}&rdquo;.</p>}
    </>
  );
}
