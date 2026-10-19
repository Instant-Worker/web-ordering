"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { motionDuration, motionEasing, prefersReducedMotion } from "@/lib/motion";
import { keepLocalOrder, sameMethodOrder } from "@/lib/stores/method-order";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface OrderChannel {
  channel: "dine_in" | "takeaway";
  label: string;
  /** Methods checkout shows on this channel, in its current order. */
  methods: { code: string; name: string }[];
  /** The store set its own order for this channel. */
  custom: boolean;
}

interface Props {
  action: Action;
  storeId: string;
  storeName: string;
  channels: OrderChannel[];
  disabled?: boolean;
}

/**
 * The order Servana Order shows payment methods in, per channel of one store (#122). Rows move by
 * dragging the handle, by the handle's arrow keys, or by the up and down buttons; each move is
 * announced. Each channel saves on its own.
 */
export function MethodOrderEditor({ action, storeId, storeName, channels, disabled }: Props) {
  const [active, setActive] = useState(channels[0]?.channel);
  if (!channels.length) return <p className="admin-muted">Belum ada cara pesan aktif di toko ini.</p>;
  return (
    <div className="studio-method-order">
      <div className="studio-segments" role="radiogroup" aria-label={`Cara pesan untuk urutan metode di ${storeName}`}>
        {channels.map((c) => (
          <label key={c.channel}>
            <input type="radio" name={`order-channel-${storeId}`} checked={active === c.channel} onChange={() => setActive(c.channel)} />
            <span>{c.label}</span>
          </label>
        ))}
      </div>
      {channels.map((c) => (
        <div key={c.channel} hidden={active !== c.channel}>
          <ChannelOrder action={action} storeId={storeId} storeName={storeName} channel={c} disabled={disabled} />
        </div>
      ))}
    </div>
  );
}

function ChannelOrder({ action, storeId, storeName, channel, disabled }: { action: Action; storeId: string; storeName: string; channel: OrderChannel; disabled?: boolean }) {
  const [rows, setRows] = useState(channel.methods);
  const [dragging, setDragging] = useState<string | null>(null);
  // What the live region says: a sentence after a button or key move, or where a dragged row landed.
  const [announce, setAnnounce] = useState<{ text: string } | { dropped: string } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const items = useRef(new Map<string, HTMLLIElement>());
  const positions = useRef(new Map<string, number>());

  // Whether the merchant moved rows since the list last matched the props. Any save on the page reloads
  // the props (another channel's save too), so an unsaved arrangement is kept: the new list is merged
  // into it. Nothing changes under a row being dragged; the merge runs when the drag ends. A save of
  // this channel brings back the order on screen, which ends the unsaved state; "Pakai urutan bawaan"
  // drops it on purpose.
  const [dirty, setDirty] = useState(false);
  const revision = `${channel.channel}:${channel.methods.map((m) => m.code).join()}:${channel.custom}`;
  const [seen, setSeen] = useState(revision);
  if (seen !== revision && dragging === null) {
    setSeen(revision);
    const next = dirty ? keepLocalOrder(rows, channel.methods) : channel.methods;
    setRows(next);
    if (sameMethodOrder(next, channel.methods)) setDirty(false);
  }

  // Rows slide to their new place (FLIP), unless the viewer asked for less motion.
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const [code, element] of items.current) next.set(code, element.getBoundingClientRect().top);
    if (!prefersReducedMotion()) {
      for (const [code, top] of next) {
        const before = positions.current.get(code);
        const element = items.current.get(code);
        if (before === undefined || !element || code === dragging || Math.abs(before - top) < 1) continue;
        element.animate([{ transform: `translateY(${before - top}px)` }, { transform: "translateY(0)" }], {
          duration: motionDuration.base,
          easing: motionEasing.standard,
        });
      }
    }
    positions.current = next;
  }, [rows, dragging]);

  function move(code: string, by: -1 | 1) {
    const from = rows.findIndex((r) => r.code === code);
    const to = from + by;
    if (from < 0 || to < 0 || to >= rows.length) return;
    const next = [...rows];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    setRows(next);
    setDirty(true);
    setAnnounce({ text: `${row.name} dipindah ke posisi ${to + 1} dari ${next.length}.` });
  }

  // Dragging by the handle: the row follows the pointer among the other rows. Positions come from
  // layout (offsetTop, which ignores the FLIP transform), so rows still sliding into place do not
  // confuse it. The list is `position: relative`, so offsetTop counts from the list's padding edge;
  // the pointer is measured from the same edge (border box top plus clientTop).
  function startDrag(code: string, event: ReactPointerEvent<HTMLButtonElement>) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    setDragging(code);
    const onMove = (e: PointerEvent) => {
      const list = listRef.current;
      if (!list) return;
      const y = e.clientY - list.getBoundingClientRect().top - list.clientTop;
      setRows((current) => {
        const from = current.findIndex((r) => r.code === code);
        if (from < 0) return current;
        let to = 0;
        current.forEach((r, i) => {
          if (r.code === code) return;
          const el = items.current.get(r.code);
          if (el && el.offsetParent === list && y > el.offsetTop + el.offsetHeight / 2) to = i < from ? i + 1 : i;
        });
        if (to === from) return current;
        const next = [...current];
        const [row] = next.splice(from, 1);
        next.splice(to, 0, row);
        return next;
      });
    };
    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      setDragging(null);
      setDirty(true);
      setAnnounce({ dropped: code });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function handleKeys(code: string, event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    move(code, event.key === "ArrowUp" ? -1 : 1);
    // The handle moved with its row; keep focus on it so the next arrow press moves it again.
    const handle = event.currentTarget;
    requestAnimationFrame(() => handle.focus());
  }

  const label = channel.label.toLowerCase();
  const droppedAt = announce && "dropped" in announce ? rows.findIndex((r) => r.code === announce.dropped) : -1;
  const spoken = !announce ? "" : "text" in announce ? announce.text : droppedAt >= 0 ? `${rows[droppedAt].name} di posisi ${droppedAt + 1} dari ${rows.length}.` : "";

  return (
    <ActionForm action={action} className="admin-form studio-method-order-form" aria-label={`Urutan metode ${label} di ${storeName}`}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="channel" value={channel.channel} />
      <input type="hidden" name="order" value={JSON.stringify(rows.map((r) => r.code))} />
      <p className="admin-muted">
        {channel.custom ? "Urutan khusus untuk cara pesan ini." : "Belum diatur. Checkout memakai urutan bawaan, seperti di bawah."}
      </p>
      {rows.length === 0 ? (
        <p className="admin-muted">Belum ada metode online yang tampil di checkout untuk cara pesan ini.</p>
      ) : (
        <ol className="studio-method-order-list" ref={listRef}>
          {rows.map((row, index) => (
            <li
              key={row.code}
              ref={(el) => {
                if (el) items.current.set(row.code, el);
                else items.current.delete(row.code);
              }}
              className="studio-method-order-row"
              data-dragging={dragging === row.code || undefined}
            >
              <button
                type="button"
                className="studio-method-order-handle"
                aria-label={`Geser ${row.name}, posisi ${index + 1} dari ${rows.length}`}
                disabled={disabled || rows.length < 2}
                onPointerDown={(e) => startDrag(row.code, e)}
                onKeyDown={(e) => handleKeys(row.code, e)}
              >
                <GripVertical size={18} aria-hidden="true" />
              </button>
              <span className="studio-method-order-rank" aria-hidden="true">{index + 1}</span>
              <span className="studio-method-order-name">{row.name}</span>
              <span className="studio-order-buttons">
                <button
                  type="button"
                  className="admin-button admin-button-quiet studio-icon-button"
                  aria-label={`Naikkan ${row.name}`}
                  disabled={disabled || index === 0}
                  onClick={() => move(row.code, -1)}
                >
                  <ArrowUp size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="admin-button admin-button-quiet studio-icon-button"
                  aria-label={`Turunkan ${row.name}`}
                  disabled={disabled || index === rows.length - 1}
                  onClick={() => move(row.code, 1)}
                >
                  <ArrowDown size={16} aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="admin-visually-hidden" aria-live="polite">
        {spoken}
      </p>
      {!disabled && rows.length > 0 && (
        <div className="studio-form-actions">
          <SubmitButton aria-label={`Simpan urutan ${label} di ${storeName}`}>Simpan urutan</SubmitButton>
          {channel.custom && (
            // The default order replaces whatever is on screen, moved or not.
            <span className="studio-order-reset" onClickCapture={() => setDirty(false)}>
              <SubmitButton variant="quiet" name="reset" value="1" aria-label={`Kembalikan urutan ${label} di ${storeName} ke urutan bawaan`}>
                Pakai urutan bawaan
              </SubmitButton>
            </span>
          )}
        </div>
      )}
    </ActionForm>
  );
}
