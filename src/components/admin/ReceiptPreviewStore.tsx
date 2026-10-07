"use client";

import { useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ServingSpinner } from "@/components/motion/ServingLoader";

/**
 * Picks which store the receipt preview is for (ADR-049: each store prints in the brand it wears).
 * It changes `?store=` without a full reload, so a template being edited keeps its unsaved changes;
 * without JavaScript the form still works as a plain GET.
 */
export function ReceiptPreviewStore({ stores, current }: { stores: { id: string; name: string }[]; current: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  return (
    <form
      method="get"
      className="admin-form studio-inline-form"
      aria-label="Pratinjau struk untuk toko"
      onSubmit={(event) => {
        event.preventDefault();
        const store = String(new FormData(event.currentTarget).get("store") ?? "");
        startTransition(() => router.replace(`${pathname}?store=${encodeURIComponent(store)}`, { scroll: false }));
      }}
    >
      <label>
        Pratinjau untuk toko
        <select name="store" defaultValue={current}>
          {stores.map((store) => (
            <option key={store.id} value={store.id}>
              {store.name}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="admin-button admin-button-quiet" disabled={pending}>
        {pending ? <ServingSpinner /> : null}
        Tampilkan
      </button>
    </form>
  );
}
