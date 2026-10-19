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
}: {
  options: readonly SelectedModifierOption[];
  /** Shown when nothing was picked; nothing is drawn without it. */
  empty?: string;
  /** The element a line without levels uses, as before: `p` in the cart, `small` at checkout. */
  as: "p" | "small";
  className?: string;
}) {
  if (!options.length) return empty ? <Text className={className}>{empty}</Text> : null;
  const tree = pickedTree(options);
  if (tree.every((node) => !node.children.length)) return <Text className={className}>{tree.map((node) => node.name).join(", ")}</Text>;
  return (
    <ul className={className ? `${className} picked-options` : "picked-options"}>
      <Level nodes={tree} />
    </ul>
  );
}

function Level({ nodes }: { nodes: PickedNode[] }) {
  // Picks in menu order; neighbours without choices under them share a line, a pick with choices gets its own.
  const rows: PickedNode[][] = [];
  for (const node of nodes) {
    const last = rows.at(-1);
    if (!node.children.length && last && !last[0].children.length) last.push(node);
    else rows.push([node]);
  }
  return (
    <>
      {rows.map((row) =>
        row[0].children.length ? (
          <li key={row[0].key}>
            {row[0].name}
            <ul>
              <Level nodes={row[0].children} />
            </ul>
          </li>
        ) : (
          <li key={row[0].key}>{row.map((node) => node.name).join(", ")}</li>
        ),
      )}
    </>
  );
}
