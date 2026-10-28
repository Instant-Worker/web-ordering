"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { ResultMessage } from "./ResultMessage";
import { cancelGivenVoucher, giveVoucherNow } from "../voucher-actions";

const UNDO_MS = 6_000;
/** PM CRM's sentence after the gift (#511): where the voucher went, and how the guest uses it. */
const GIVEN = "Voucher sudah masuk ke akun pelanggan ini. Mereka bisa memakainya saat pesan dengan no. HP yang sama.";
/**
 * Guests see their vouchers only after verifying their number by WhatsApp (loyaltyView), so until a
 * sender is set up the voucher waits; the toast must not promise otherwise (#544 point 7, PM wording).
 */
const GIVEN_WAITING = "Voucher tersimpan. Tamu bisa memakainya setelah WhatsApp tersambung.";

type Choice = "amount" | "percent" | "free_dish";

/**
 * "Beri voucher" (#400 unit 9, design crm-3): Beri voucher → pick → "Beri … ke Rina". The free item
 * starts on the customer's favourite dish, or the first on the menu, and can be swapped on the spot.
 */
export function GiveVoucher({
  slug,
  customerId,
  firstName,
  dishes,
  defaultDishId,
  validDays,
  guestCanUse,
}: {
  slug: string;
  customerId: string;
  firstName: string;
  dishes: { id: string; name: string }[];
  defaultDishId: string | null;
  validDays: number;
  /** Whether a guest can see and use the voucher now (`otpSendingAvailable`). */
  guestCanUse: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice>("amount");
  const [dishId, setDishId] = useState(defaultDishId ?? dishes[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ voucherId: string | null; text: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const dishName = dishes.find((d) => d.id === dishId)?.name ?? "1 item";
  const choices: { key: Choice; label: string }[] = [
    { key: "amount", label: "Rp10.000" },
    { key: "percent", label: "10%" },
    ...(dishes.length ? [{ key: "free_dish" as const, label: `Gratis ${dishName}` }] : []),
  ];
  const picked = choices.find((c) => c.key === choice)?.label ?? "";

  const give = () =>
    start(async () => {
      setError(null);
      const result = await giveVoucherNow(slug, customerId, { choice, dishId: choice === "free_dish" ? dishId : null });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      setToast({ voucherId: result.voucherId, text: guestCanUse ? GIVEN : GIVEN_WAITING });
    });

  const undo = (voucherId: string) =>
    start(async () => {
      const result = await cancelGivenVoucher(slug, customerId, voucherId);
      setToast(result.ok ? { voucherId: null, text: "Voucher dibatalkan." } : null);
      if (!result.ok) setError(result.error);
    });

  return (
    <div className="crm-give">
      {!open ? (
        <button type="button" className="admin-button" onClick={() => setOpen(true)} aria-expanded={false} aria-controls={`${id}-panel`}>
          Beri voucher
        </button>
      ) : (
        <div id={`${id}-panel`} className="crm-give-panel">
          <div className="crm-starter-chips" role="radiogroup" aria-label="Voucher yang diberikan">
            {choices.map((c) => (
              <label key={c.key} className={choice === c.key ? "is-on" : undefined}>
                <input type="radio" name={`${id}-choice`} checked={choice === c.key} onChange={() => setChoice(c.key)} />
                {c.label}
              </label>
            ))}
          </div>
          {choice === "free_dish" && dishes.length > 1 && (
            <label className="crm-starter-other">
              <span>Item gratis</span>
              <select value={dishId} onChange={(event) => setDishId(event.target.value)}>
                {dishes.map((dish) => (
                  <option key={dish.id} value={dish.id}>
                    {dish.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="admin-muted">Berlaku {validDays} hari. Kodenya tampil di bagian Voucher setelah diberikan.</p>
          <div className="crm-toolbar">
            <button type="button" className="admin-button" onClick={give} disabled={pending || (choice === "free_dish" && !dishId)}>
              {pending ? "Memberi…" : `Beri voucher ${picked} ke ${firstName}`}
            </button>
            <button type="button" className="admin-button admin-button-quiet" onClick={() => setOpen(false)} disabled={pending}>
              Tutup
            </button>
          </div>
        </div>
      )}
      {error && (
        <ResultMessage reveal className="admin-error" role="alert">
          {error}
        </ResultMessage>
      )}
      {toast && (
        <div className="crm-starter-toast" role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.voucherId && (
            <button type="button" onClick={() => undo(toast.voucherId!)} disabled={pending}>
              Batalkan
            </button>
          )}
        </div>
      )}
    </div>
  );
}
