"use client";

import { useState } from "react";
import { pickedTree, type PickedNode } from "@/lib/ordering/customization";
import type { SelectedModifierOption } from "@/types/ordering";

/*
 * A cart line's picks in the cart and at checkout. Picks at one level read as one line, "Gula Aren, Oat
 * Milk", as they always have; a pick with choices under it lists them on the next line, stepped in, so
 * "Sambal Matah" reads as Paha's sambal and not as a pick of its own (#364).
 */
export function PickedOptions({
  options,
  empty,
  as: Text,
  className,
  fold,
}: {
  options: readonly SelectedModifierOption[];
  /** Shown when nothing was picked; nothing is drawn without it. */
  empty?: string;
  /** The element a line without levels uses, as before: `p` in the cart, `small` at checkout. */
  as: "p" | "small";
  className?: string;
  /** Status page: show only the first `limit` lines, the rest behind a button. */
  fold?: { limit: number; all: string; less: string };
}) {
  const [open, setOpen] = useState(false);
  if (!options.length) return empty ? <Text className={className}>{empty}</Text> : null;
  const tree = pickedTree(options);
  // Picks with no levels read as one wrapped line, so there is nothing to fold.
  if (tree.every((node) => !node.children.length)) return <Text className={className}>{tree.map((node) => node.name).join(", ")}</Text>;
  const rows = lines(tree);
  return (
    <ul className={className ? `${className} picked-options` : "picked-options"}>
      <Level rows={fold && !open ? rows.slice(0, fold.limit) : rows} />
      {fold && rows.length > fold.limit ? (
        <li><button className="text-button picked-options__toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? fold.less : fold.all}</button></li>
      ) : null}
    </ul>
  );
}

// Picks in menu order; neighbours without choices under them share a line, a pick with choices gets its own.
function lines(nodes: PickedNode[]): PickedNode[][] {
  const rows: PickedNode[][] = [];
  for (const node of nodes) {
    const last = rows.at(-1);
    if (!node.children.length && last && !last[0].children.length) last.push(node);
    else rows.push([node]);
  }
  return rows;
}

function Level({ rows }: { rows: PickedNode[][] }) {
  return (
    <>
      {rows.map((row) =>
        row[0].children.length ? (
          <li key={row[0].key}>
            {row[0].name}
            <ul>
              <Level rows={lines(row[0].children)} />
            </ul>
          </li>
        ) : (
          <li key={row[0].key}>{row.map((node) => node.name).join(", ")}</li>
        ),
      )}
    </>
  );
}
