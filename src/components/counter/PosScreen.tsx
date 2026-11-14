"use client";

import { buildCartState, readDisplayEnabled, showsThanks, startDisplaySender, thanksState } from "@/lib/counter/customer-display";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeMobilePhone } from "@/lib/contact";
import { nationalPhone } from "@/lib/counter/receipt";
import { CounterApiError, staleCartMessage } from "@/lib/counter/api";
import { buttonColors } from "@/lib/counter/button-color";
import {
  addLine,
  canSell,
  cartTotals,
  dishPriceFor,
  dishRoom,
  lineTotal,
  orderItems,
  pickLabels,
  qtyLimitMessage,
  setQty,
  type CartDiscount,
  type CartLine,
} from "@/lib/counter/cart";
import { loadCartDraft, saveCartDraft } from "@/lib/counter/cart-draft";
import type { Channel, OrderView, SnapshotDish } from "@/lib/counter/types";
import { approvalMessage, useApproval } from "./ApprovalSheet";
import { useCounter } from "./CounterProvider";
import { DishSheet, newDraft, type DishDraft } from "./DishSheet";
import { PaySheet, type PayTarget } from "./PaySheet";
import { Sheet } from "./Sheet";
import { useWide } from "./useWide";
import { IconSearch, IconSell } from "./icons";
import { Select } from "@/components/ui/Select";
import { CHANNEL_LABEL, rupiah } from "./format";
import { SELECT_CLASSES } from "./select-classes";
import { formatPercent } from "@/lib/counter/percent";

/*
 * Selling: the menu on the left, the cart on the right (a sheet on a handheld). The cart is priced here
 * with the same code the server uses; the server prices it again and refuses the order if the total
 * the cashier saw is no longer right. A cart is not a reservation.
 */

interface Checkout {
  signature: string;
  key: string;
  body: Record<string, unknown> & { id: string };
  session: { id: string; key: string; tableId: string } | null;
  /** The cart's discount as sent, so a manager approves exactly that (#281). */
  discount: { amount?: number; percent?: string; reason: string } | null;
  /** The cart subtotal sent with the order; a new order's approval is given for exactly this basket. */
  subtotal: number;
  /** A manager's approval for that discount, asked for this order's id before it was sent. */
  approvalId?: string;
}

export function PosScreen() {
  const { snapshot, menu, client, notify, refresh, syncPrints, setOnline } = useCounter();
  const channels = snapshot?.channels.length ? snapshot.channels : (["takeaway"] as Channel[]);
  const [channel, setChannel] = useState<Channel>(channels[0]);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ draft: DishDraft; key: string | null } | null>(null);
  const [tableId, setTableId] = useState<string>("");
  // On the handheld the customer's name and number fold away, so the cart keeps room for its lines (KSR-01).
  const wide = useWide();
  const [customerOpen, setCustomerOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [discount, setDiscount] = useState<CartDiscount | null>(null);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [paying, setPaying] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const checkout = useRef<Checkout | null>(null);
  // The cart's own number before "Cari" in Pelanggan replaced it, to give back when the cashier takes
  // the looked-up number back (#608, Hermes 5606931757). Undefined: "Cari" has not touched the cart.
  const beforeLookup = useRef<string | undefined>(undefined);
  const approval = useApproval();

  // A member's number, so CRM credits the points; stored as E.164, and a typo blocks the order instead of losing them.
  const phone = customerPhone.trim() ? normalizeMobilePhone(customerPhone) : null;
  const phoneInvalid = customerPhone.trim() !== "" && phone === null;
  // A wrong number is never hidden: the field opens by itself so its error can be read.
  const showCustomer = wide || customerOpen || phoneInvalid;

  const totals = useMemo(
    () => (snapshot && menu ? cartTotals(snapshot, menu, lines, channel, discount) : null),
    [snapshot, menu, lines, channel, discount],
  );

  // A reload gives the cart back (#1395). Saving waits until the saved cart was read, or the empty first render would erase it.
  // Read in render, not in an effect or an initializer: the snapshot is null on the first render, and an effect would flash an empty cart.
  const [draftRead, setDraftRead] = useState(false);
  if (!draftRead && snapshot && menu) {
    setDraftRead(true);
    const draft = loadCartDraft(snapshot.device.id, (id) => menu.dishes.has(id), channels);
    if (draft) {
      setLines(draft.lines);
      setChannel(draft.channel);
      // A table that is gone from the snapshot is not restored: the order would name a table the till cannot see.
      setTableId(snapshot.tables.some((t) => t.id === draft.tableId) ? draft.tableId : "");
    }
  }
  useEffect(() => {
    if (draftRead && snapshot) saveCartDraft(snapshot.device.id, { lines, channel, tableId });
  }, [draftRead, snapshot, lines, channel, tableId]);

  // The guest-facing second screen (KSR-08), when this device has it on: the cart as it grows, then a thank-you.
  const [thanks, setThanks] = useState<number | null>(null);
  const display = useRef<ReturnType<typeof startDisplaySender> | null>(null);
  useEffect(() => {
    if (!readDisplayEnabled()) return;
    display.current = startDisplaySender();
    return () => {
      display.current?.stop();
      display.current = null;
    };
  }, []);
  useEffect(() => {
    if (!display.current || !snapshot || !menu) return;
    display.current.send(
      thanks !== null && showsThanks(thanks, lines.length, paying) ? thanksState(snapshot, thanks) : buildCartState(snapshot, menu, lines, channel, discount),
    );
  }, [snapshot, menu, lines, channel, discount, thanks, paying]);
  useEffect(() => {
    // The thank-you stays while the paid sheet is open; its 8 seconds start when the cashier moves on.
    if (thanks === null || paying) return;
    const timer = window.setTimeout(() => setThanks(null), 8000);
    return () => window.clearTimeout(timer);
  }, [thanks, paying]);

  const dishes = useMemo(() => {
    if (!snapshot || !menu) return [];
    const ids = category
      ? (snapshot.menu.categories.find((c) => c.id === category)?.dishIds ?? [])
      : [...new Set(snapshot.menu.categories.flatMap((c) => c.dishIds))];
    const needle = query.trim().toLowerCase();
    return ids
      .map((id) => menu.dishes.get(id))
      .filter((d): d is SnapshotDish => Boolean(d) && dishPriceFor(d!, channel) !== null)
      .filter((d) => !needle || d.name.toLowerCase().includes(needle) || (d.sku ?? "").toLowerCase().includes(needle));
  }, [snapshot, menu, category, query, channel]);

  if (!snapshot || !menu || !totals) return null;
  const tables = snapshot.tables;
  const table = tables.find((t) => t.id === tableId) ?? null;
  const onTable = channel === "dine_in" && table !== null;
  const itemCount = lines.reduce((sum, l) => sum + l.qty, 0);
  const canDiscount = snapshot.cashier.permissions.includes("order.discount");
  // The server refuses an open-price line from a cashier without this permission, so the tile says so first.
  const canOpenPrice = snapshot.cashier.permissions.includes("order.open_price");
  const canAdd = (dish: SnapshotDish) => canSell(dish, channel) && (!dish.openPrice || canOpenPrice);
  const priceLabel = (dish: SnapshotDish) =>
    dish.openPrice ? `${rupiah(dish.openPrice.min)}–${rupiah(dish.openPrice.max)}` : rupiah(dishPriceFor(dish, channel) ?? 0);

  const countFor = (dishId: string) => lines.filter((l) => l.dishId === dishId).reduce((sum, l) => sum + l.qty, 0);
  // The store's maximum per dish, counted across lines the way the server counts it (#272).
  const roomFor = (dishId: string, exceptKey?: string | null) => dishRoom(menu, lines, dishId, exceptKey);
  const refuseOverLimit = (dishName: string) => {
    // No maximum in an older snapshot: dishRoom never refuses then, so there is nothing to say.
    if (menu.maxQtyPerItem === null) return;
    notify("error", qtyLimitMessage(menu.maxQtyPerItem, dishName));
  };

  function tapDish(dish: SnapshotDish) {
    if (!menu || !canAdd(dish)) return;
    if (roomFor(dish.id) <= 0) return refuseOverLimit(dish.name);
    if (dish.groups.length === 0 && !dish.openPrice) {
      // Checked again on the latest cart, so two quick taps cannot pass the maximum together.
      setLines((current) => (dishRoom(menu, current, dish.id) <= 0 ? current : addLine(current, { key: client.newId(), dishId: dish.id, qty: 1, note: "", picks: [] })));
      return;
    }
    setEditing({ draft: newDraft(menu, dish.id), key: null });
  }

  /** One less of a dish from the grid: takes it off the line added last, so a dish with choices loses its newest pick first. */
  function removeOne(dishId: string) {
    setLines((current) => {
      const last = [...current].reverse().find((l) => l.dishId === dishId);
      return last ? setQty(current, last.key, last.qty - 1) : current;
    });
  }

  function saveDraft(draft: DishDraft) {
    if (draft.qty > roomFor(draft.dishId, editing?.key)) return refuseOverLimit(menu?.dishes.get(draft.dishId)?.name ?? "menu ini");
    setLines((current) => {
      const without = editing?.key ? current.filter((l) => l.key !== editing.key) : current;
      return addLine(without, { key: editing?.key ?? client.newId(), ...draft });
    });
    setEditing(null);
  }

  function clearCart() {
    setLines([]);
    setDiscount(null);
    setCustomerName("");
    setCustomerPhone("");
    beforeLookup.current = undefined;
    setTableId("");
    checkout.current = null;
    setCartOpen(false);
  }

  /** Makes the order once: a retry after a lost answer sends the same order with the same key. */
  async function placeOrder(numberFromPanel?: string): Promise<OrderView | null> {
    if (!totals) return null;
    // "Pelanggan" on the pay sheet looked up a number: the order collects on it, as on the receipt (#608).
    const orderPhone = numberFromPanel ?? phone;
    const signature = JSON.stringify({ lines, channel, discount, tableId: onTable ? tableId : null, customerName: customerName.trim(), phone: orderPhone });
    if (checkout.current?.signature !== signature) {
      const discounts = discount && totals.discountTotal > 0
        ? [{ id: client.newId(), ...(discount.kind === "amount" ? { amount: totals.discountTotal } : { percent: discount.value }), reason: discount.reason.trim() || "Diskon kasir" }]
        : [];
      checkout.current = {
        signature,
        discount: discounts[0] ?? null,
        subtotal: totals.subtotal,
        key: client.newId(),
        session: onTable && table && !table.session ? { id: client.newId(), key: client.newId(), tableId: table.id } : null,
        body: {
          id: client.newId(),
          channel,
          ...(customerName.trim() ? { customerName: customerName.trim() } : {}),
          ...(orderPhone ? { customerPhone: orderPhone } : {}),
          items: orderItems(lines, client.newId),
          ...(discounts.length ? { discounts } : {}),
          expectedGrandTotal: totals.grandTotal,
        },
      };
    }
    const c = checkout.current;
    try {
      let sessionId: string | undefined = onTable ? table?.session?.id : undefined;
      if (c.session) {
        await client.send("POST", "table-sessions", { id: c.session.id, tableId: c.session.tableId }, c.session.key);
        sessionId = c.session.id;
      }
      const answer = await client.send<{ order: OrderView }>(
        "POST",
        "orders",
        { ...c.body, ...(sessionId ? { tableSessionId: sessionId } : {}), ...(c.approvalId ? { approvalId: c.approvalId } : {}) },
        c.key,
      );
      setOnline(true);
      void syncPrints().catch(() => undefined);
      return answer.order;
    } catch (e) {
      const stale = staleCartMessage(e);
      if (e instanceof CounterApiError && e.isNetwork) {
        setOnline(false);
        notify("error", "Koneksi terputus. Tekan lagi untuk mengirim pesanan yang sama; tidak akan dobel.");
      } else if (approvalMessage(e) && e instanceof CounterApiError && e.details?.action === "discount" && c.discount && !c.approvalId) {
        // A discount over the store's limit: the manager types their PIN now, for this order's id, and
        // the same order goes again with the approval (#281). The cart stays as it is if they go back.
        const d = c.discount;
        const approvalId = await approval.ask(
          {
            action: "discount",
            orderId: c.body.id,
            newOrder: true,
            subtotal: c.subtotal,
            reason: d.reason,
            summary: `Diskon ${d.amount !== undefined ? rupiah(d.amount) : `${formatPercent(d.percent ?? "")}%`} · pesanan baru`,
            ...(d.amount !== undefined ? { amount: d.amount } : { percent: d.percent }),
          },
          e.message,
        );
        if (!approvalId) return null;
        c.approvalId = approvalId;
        return placeOrder(numberFromPanel);
      } else if (stale) {
        // Prices moved (or a dish sold out) since the cart was priced, perhaps after a manager's PIN: reprice
        // and let the cashier send again, which asks for a new PIN if one is needed (#401).
        checkout.current = null;
        await refresh().catch(() => undefined);
        notify("error", stale);
      } else {
        checkout.current = null;
        notify("error", e instanceof Error ? e.message : "Pesanan gagal dibuat.");
        // A table bill may have opened before the order was refused; the next try must see it.
        if (c.session) await refresh().catch(() => undefined);
      }
      return null;
    }
  }

  async function sendWithoutPaying() {
    setBusy(true);
    const order = await placeOrder();
    setBusy(false);
    if (!order) return;
    notify("success", onTable ? `Pesanan masuk ke bill meja ${table?.code}.` : `Pesanan ${order.orderNo} disimpan, belum dibayar.`);
    clearCart();
    void refresh().catch(() => undefined);
  }

  return (
    <div className="c-pos">
      <section className="c-menu" aria-label="Menu">
        <div className="c-menu-tools">
          <label className="c-search">
            <IconSearch />
            <span className="sr-only">Cari menu</span>
            <input className="c-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari menu atau kode kasir" />
          </label>
        </div>
        <div className="c-chips" role="group" aria-label="Kategori">
          <button type="button" className="c-chip" aria-pressed={category === null} onClick={() => setCategory(null)}>
            Semua
          </button>
          {snapshot.menu.categories.map((c) => (
            <button key={c.id} type="button" className="c-chip" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>
              {c.name}
            </button>
          ))}
        </div>
        <div className="c-grid">
          {dishes.length === 0 ? <p className="c-empty">{query ? `Tidak ada menu yang cocok dengan “${query}”.` : "Belum ada menu di kategori ini."}</p> : null}
          {dishes.map((dish, i) => {
            const sellable = canAdd(dish);
            const flag = dish.soldOut ? "Habis" : !canSell(dish, channel) ? "Tidak dijual" : !sellable ? "Perlu izin harga" : null;
            const count = countFor(dish.id);
            // Studio refuses a colour its text cannot be read on; anything else here keeps the default tile.
            const colors = dish.buttonColor ? buttonColors(dish.buttonColor) : null;
            const colored = colors?.readable ? colors : null;
            return (
              <div key={dish.id} className="c-dish-cell">
                <button
                  type="button"
                  className="c-dish"
                  data-colored={colored ? "true" : undefined}
                  style={{ "--i": i, ...(colored ? { "--dish-bg": colored.background, "--dish-ink": colored.ink } : {}) } as React.CSSProperties}
                  disabled={!sellable}
                  onClick={() => tapDish(dish)}
                  aria-label={`${dish.name}, ${dish.openPrice ? `harga terbuka ${rupiah(dish.openPrice.min)} sampai ${rupiah(dish.openPrice.max)}` : rupiah(dishPriceFor(dish, channel) ?? 0)}${flag ? `, ${flag.toLowerCase()}` : count ? `, ${count} di keranjang` : ""}`}
                >
                  <span className="c-dish-img">
                    {dish.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={dish.imageUrl} alt="" loading="lazy" />
                    ) : (
                      <span className="c-dish-initial">{dish.name.slice(0, 1)}</span>
                    )}
                  </span>
                  <span className="c-dish-name">{dish.name}</span>
                  <span className="c-dish-price">{priceLabel(dish)}</span>
                  {flag ? <span className="c-dish-flag">{flag}</span> : null}
                </button>
                {count ? (
                  <div className="c-dish-stepper" role="group" aria-label={`Jumlah ${dish.name}`}>
                    <button type="button" onClick={() => removeOne(dish.id)} aria-label={count === 1 ? `Hapus ${dish.name}` : `Kurangi ${dish.name}`}>
                      −
                    </button>
                    <span key={count} aria-live="polite">
                      {count}
                    </span>
                    <button type="button" disabled={!sellable || roomFor(dish.id) <= 0} onClick={() => tapDish(dish)} aria-label={`Tambah ${dish.name}`}>
                      +
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        {itemCount > 0 ? (
          <button type="button" className="c-cart-bar" onClick={() => setCartOpen(true)}>
            <IconSell width={22} height={22} />
            <span>{itemCount} item</span>
            <span>{rupiah(totals.grandTotal)}</span>
          </button>
        ) : null}
      </section>

      <section className="c-cart" aria-label="Keranjang" data-open={cartOpen}>
        <div className="c-cart-head">
          <div className="c-cart-title">
            <h2>Pesanan</h2>
            <button type="button" className="c-btn c-btn-quiet c-cart-close" onClick={() => setCartOpen(false)}>
              Tutup
            </button>
          </div>
          {channels.length > 1 ? (
            <div className="c-segment" role="group" aria-label="Jenis pesanan">
              {channels.map((c) => (
                <button key={c} type="button" aria-pressed={channel === c} onClick={() => setChannel(c)}>
                  {CHANNEL_LABEL[c]}
                </button>
              ))}
            </div>
          ) : null}
          <div className="c-cart-fields">
            {channel === "dine_in" && tables.length ? (
              <label className="c-field c-field-compact">
                <span>Meja</span>
                <Select
                  {...SELECT_CLASSES}
                  aria-label="Meja"
                  value={tableId}
                  onValueChange={setTableId}
                  options={[
                    { value: "", label: "Tanpa meja (bayar sekarang)" },
                    ...tables.map((t) => ({
                      value: t.id,
                      label: `${t.code}${t.area ? ` · ${t.area}` : ""}${t.session ? (t.session.status === "paid" ? " · bill lunas" : ` · bill ${rupiah(t.session.grandTotal)}`) : ""}`,
                    })),
                  ]}
                />
              </label>
            ) : null}
            {!wide ? (
              <button
                type="button"
                className="c-btn c-btn-ghost c-cart-more"
                aria-expanded={showCustomer}
                aria-controls="pos-customer"
                aria-label={`Nama dan no. HP pelanggan${customerName || customerPhone ? ", terisi" : ""}`}
                onClick={() => setCustomerOpen((open) => !open)}
              >
                Pelanggan{customerName || customerPhone ? " ✓" : ""}
                <span aria-hidden="true">{showCustomer ? "▴" : "▾"}</span>
              </button>
            ) : null}
            <div id="pos-customer" className="c-cart-customer" hidden={!showCustomer}>
              <label className="c-field c-field-compact">
                <span>Nama pelanggan</span>
                <input className="c-input" value={customerName} maxLength={80} onChange={(e) => setCustomerName(e.target.value)} placeholder="Opsional" />
              </label>
              <label className="c-field c-field-compact">
                <span>No. HP pelanggan (poin atau stempel)</span>
                <input
                  className="c-input"
                  type="tel"
                  inputMode="tel"
                  value={customerPhone}
                  maxLength={20}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="Opsional"
                  aria-invalid={phoneInvalid || undefined}
                  aria-describedby={phoneInvalid ? "pos-phone-error" : undefined}
                />
                {phoneInvalid ? (
                  <small id="pos-phone-error" className="c-field-error">
                    Nomor HP belum benar, misalnya 0812 3456 7890.
                  </small>
                ) : null}
              </label>
            </div>
          </div>
        </div>

        {lines.length === 0 ? (
          <div className="c-cart-empty">
            <IconSell width={40} height={40} />
            <p>Ketuk menu untuk menambahkan ke pesanan.</p>
          </div>
        ) : (
          <ul className="c-cart-lines">
            {lines.map((line) => {
              const dish = menu.dishes.get(line.dishId);
              const labels = pickLabels(menu, line.picks);
              return (
                <li key={line.key} className="c-cart-line">
                  <button
                    type="button"
                    className="c-cart-line-name"
                    disabled={!dish?.groups.length && !dish?.openPrice}
                    onClick={() => setEditing({ draft: { dishId: line.dishId, qty: line.qty, note: line.note, picks: line.picks, price: line.price }, key: line.key })}
                    aria-label={dish?.groups.length || dish?.openPrice ? `Ubah ${dish?.name}` : undefined}
                  >
                    {dish?.name ?? "Menu dihapus"}
                  </button>
                  <span className="c-cart-line-total">{rupiah(lineTotal(menu, line, channel))}</span>
                  {labels.length || line.note || line.price !== undefined ? (
                    <span className="c-cart-line-opts">
                      {line.price !== undefined ? `Harga ${rupiah(line.price)}${labels.length ? " · " : ""}` : ""}
                      {labels.join(", ")}
                      {line.note ? `${labels.length ? " · " : ""}“${line.note}”` : ""}
                    </span>
                  ) : null}
                  <div className="c-stepper" role="group" aria-label={`Jumlah ${dish?.name ?? ""}`}>
                    <button type="button" onClick={() => setLines((c) => setQty(c, line.key, line.qty - 1))} aria-label={line.qty === 1 ? `Hapus ${dish?.name ?? ""}` : "Kurangi"}>
                      −
                    </button>
                    <output aria-live="polite">{line.qty}</output>
                    <button
                      type="button"
                      disabled={roomFor(line.dishId) <= 0}
                      onClick={() => setLines((c) => (dishRoom(menu, c, line.dishId) <= 0 ? c : setQty(c, line.key, Math.min(999, line.qty + 1))))}
                      aria-label="Tambah"
                    >
                      +
                    </button>
                    <button type="button" className="c-btn c-btn-quiet" onClick={() => setLines((c) => setQty(c, line.key, 0))}>
                      Hapus
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="c-cart-foot">
          <dl className="c-totals">
            {totals.subtotal !== totals.grandTotal ? (
              <div>
                <dt>Subtotal</dt>
                <dd>{rupiah(totals.subtotal)}</dd>
              </div>
            ) : null}
            {totals.discountTotal ? (
              <div>
                <dt>Diskon</dt>
                <dd>−{rupiah(totals.discountTotal)}</dd>
              </div>
            ) : null}
            {totals.charges.map((charge) => (
              <div key={charge.code}>
                <dt>
                  {charge.name}
                  {charge.isInclusive ? " (termasuk)" : ""}
                </dt>
                <dd>{rupiah(charge.amount)}</dd>
              </div>
            ))}
            {totals.roundingAmount ? (
              <div>
                <dt>Pembulatan</dt>
                <dd>{rupiah(totals.roundingAmount)}</dd>
              </div>
            ) : null}
            <div className="c-grand">
              <dt>Total</dt>
              <dd aria-live="polite">{rupiah(totals.grandTotal)}</dd>
            </div>
          </dl>
          <div className="c-cart-actions">
            {canDiscount ? (
              <button type="button" className="c-btn c-btn-ghost" disabled={!lines.length} onClick={() => setDiscountOpen(true)}>
                {discount ? "Ubah diskon" : "Diskon"}
              </button>
            ) : (
              <span />
            )}
            {onTable ? (
              <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={!lines.length || busy || phoneInvalid} onClick={sendWithoutPaying}>
                {busy ? <ServingSpinner /> : null}
                Kirim ke meja {table?.code}
              </button>
            ) : (
              <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={!lines.length || totals.grandTotal <= 0 || phoneInvalid} onClick={() => setPaying(true)}>
                Bayar {rupiah(totals.grandTotal)}
              </button>
            )}
            {!onTable ? (
              <button type="button" className="c-btn c-btn-quiet c-span" disabled={!lines.length || busy || phoneInvalid} onClick={sendWithoutPaying}>
                Simpan, bayar nanti
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {editing ? (
        <DishSheet
          index={menu}
          channel={channel}
          initial={editing.draft}
          editing={editing.key !== null}
          maxQty={roomFor(editing.draft.dishId, editing.key)}
          allowNotes={snapshot?.config?.allowItemNotes ?? true}
          onClose={() => setEditing(null)}
          onSave={saveDraft}
        />
      ) : null}

      {discountOpen ? (
        <DiscountSheet
          initial={discount}
          subtotal={totals.subtotal}
          onClose={() => setDiscountOpen(false)}
          onSave={(d) => {
            setDiscount(d);
            setDiscountOpen(false);
          }}
        />
      ) : null}

      {paying ? (
        <PaySheet
          title={`Bayar · ${CHANNEL_LABEL[channel]}`}
          due={totals.grandTotal}
          target={null}
          receiptPhone={phone}
          onCartNumber={(looked) => {
            // Kept in the cart's field, which every way to an order reads: pay, save, send to the table.
            if (looked) {
              if (beforeLookup.current === undefined) beforeLookup.current = customerPhone;
              setCustomerPhone(nationalPhone(looked));
            } else if (beforeLookup.current !== undefined) {
              setCustomerPhone(beforeLookup.current);
              beforeLookup.current = undefined;
            }
          }}
          onPaid={() => {
            if (totals) setThanks(totals.grandTotal);
          }}
          prepare={async (customerPhone) => {
            const order = await placeOrder(customerPhone);
            return order ? { target: { orderId: order.id } as PayTarget, due: order.outstanding } : null;
          }}
          onClose={({ paid, target }) => {
            setPaying(false);
            if (target) {
              if (!paid) notify("info", "Pesanan tersimpan dan belum lunas. Lanjutkan pembayaran di menu Pesanan.");
              else if (totals) setThanks(totals.grandTotal);
              clearCart();
              void refresh().catch(() => undefined);
            }
          }}
        />
      ) : null}

      {/* "Butuh izin manajer" for a discount over the store's limit, above the cart or the pay sheet. */}
      {approval.sheet}
    </div>
  );
}

export function DiscountSheet({
  initial,
  subtotal,
  onClose,
  onSave,
}: {
  initial: CartDiscount | null;
  subtotal: number;
  onClose: () => void;
  onSave: (discount: CartDiscount | null) => void;
}) {
  const [draft, setDraft] = useState<CartDiscount>(initial ?? { kind: "percent", value: "", reason: "" });
  const valid = draft.kind === "amount" ? Number(draft.value) > 0 && Number(draft.value) <= subtotal : /^\d{1,3}(\.\d{1,3})?$/.test(draft.value) && Number(draft.value) > 0 && Number(draft.value) <= 100;
  return (
    <Sheet
      title="Diskon pesanan"
      onClose={onClose}
      footer={
        <>
          {initial ? (
            <button type="button" className="c-btn c-btn-ghost" onClick={() => onSave(null)}>
              Hapus diskon
            </button>
          ) : null}
          <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={!valid || !draft.reason.trim()} onClick={() => onSave({ ...draft, reason: draft.reason.trim() })}>
            Pakai diskon
          </button>
        </>
      }
    >
      <div className="c-segment" role="group" aria-label="Jenis diskon">
        <button type="button" aria-pressed={draft.kind === "percent"} onClick={() => setDraft({ ...draft, kind: "percent", value: "" })}>
          Persen
        </button>
        <button type="button" aria-pressed={draft.kind === "amount"} onClick={() => setDraft({ ...draft, kind: "amount", value: "" })}>
          Nominal
        </button>
      </div>
      <label className="c-field">
        <span>{draft.kind === "percent" ? "Diskon (%)" : "Diskon (Rp)"}</span>
        <input
          className="c-input c-input-big"
          inputMode={draft.kind === "percent" ? "decimal" : "numeric"}
          // A percent is kept with a dot for the server and shown with the decimal comma the cashier typed (#414).
          value={draft.kind === "percent" ? draft.value.replace(".", ",") : draft.value}
          onChange={(e) => setDraft({ ...draft, value: draft.kind === "percent" ? e.target.value.replace(",", ".").replace(/[^\d.]/g, "") : e.target.value.replace(/\D/g, "") })}
          data-autofocus
        />
      </label>
      <label className="c-field">
        <span>Alasan</span>
        <input className="c-input" value={draft.reason} maxLength={120} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} placeholder="Contoh: pelanggan tetap" />
      </label>
      {draft.value && !valid ? <p className="c-error">{draft.kind === "percent" ? "Isi 0,001 sampai 100." : `Maksimal ${rupiah(subtotal)}.`}</p> : null}
    </Sheet>
  );
}
