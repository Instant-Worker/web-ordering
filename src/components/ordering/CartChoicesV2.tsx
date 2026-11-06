import type { CSSProperties } from "react";
import { choiceRows } from "@/lib/ordering/customization-v2";
import type { SelectedModifierOption } from "@/types/ordering";

/*
 * A cart line's picks in UI v2 (ORD2-12e): one row per group, "Topping › Boba ×2, Jelly", a group under a
 * picked option indented one step. Classic keeps `PickedOptions`.
 */
export function CartChoicesV2({ options, empty }: { options: readonly SelectedModifierOption[]; empty: string }) {
  if (!options.length) return <p className="v2-cart-choices v2-cart-choices--empty">{empty}</p>;
  return (
    <ul className="v2-cart-choices">
      {choiceRows(options).map((row) => (
        <li key={row.key} data-depth={row.depth} style={{ "--depth": row.depth } as CSSProperties}>
          {row.group ? (
            <>
              <span className="v2-cart-choices__group">{row.group}</span>
              <span aria-hidden="true"> › </span>
              <span className="sr-only">: </span>
            </>
          ) : null}
          {row.options.join(", ")}
        </li>
      ))}
    </ul>
  );
}
