"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { channelOf } from "@/lib/ordering/guest-order";
import { offerKey, readOffers as read, writeOffers as write } from "@/lib/ordering/offer-memory";
import type { MenuItem } from "@/types/ordering";
import { DishAddControl } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";

type Source = "rule" | "habit" | "pairing" | "popular";
interface Offer {
  impressionId: string;
  recoSource: Source;
  dishId: string;
  headline: string;
}

// Kak Servi's rule: at most 2 offers per visit, and a declined dish is not offered again (ADR-107).
const PER_VISIT = 2;

/** One add-on offer under the cart lines, picked by the server. Never a pop-up; the guest can ignore it. */
export function CartOffer({ onCustomize, onShown }: { onCustomize: (menuItem: MenuItem) => void; onShown: (shown: boolean) => void }) {
  const { tenant, menu, cart, copy } = useOrder();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [added, setAdded] = useState<MenuItem | null>(null);
  const answered = useRef<string | null>(null);
  const lines = useMemo(
    () => cart.lines.map((line) => ({ dishId: line.menuItemId, qty: line.quantity, optionIds: line.selectedModifierOptions.map((o) => o.modifierOptionId) })),
    [cart.lines],
  );
  const dishKey = useMemo(() => [...new Set(lines.map((line) => line.dishId))].sort().join(","), [lines]);
  const url = `/order/${tenant.slug}/suggestions`;
  const SHOWN = offerKey(tenant.slug, "shown");
  const DECLINED = offerKey(tenant.slug, "declined");
  const post = (body: object) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  useEffect(() => {
    if (!dishKey || offer || added) return;
    const shown = read(SHOWN);
    if (shown.length >= PER_VISIT) return;
    let live = true;
    post({ placement: "cart", lines, channel: cart.serviceMode ? channelOf[cart.serviceMode] : undefined })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { offer: Offer | null } | null) => {
        if (!live || !data?.offer || read(DECLINED).includes(data.offer.dishId)) return;
        write(SHOWN, [...shown, data.offer.impressionId]);
        setOffer(data.offer);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // The offer is asked for once per set of dishes in the cart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dishKey]);

  const item = offer ? menu.menuItems.find((candidate) => candidate.id === offer.dishId) : undefined;
  const inCart = Boolean(offer && cart.lines.some((line) => line.menuItemId === offer.dishId));
  useEffect(() => {
    if (!offer || !item || !inCart || answered.current === offer.impressionId) return;
    answered.current = offer.impressionId;
    write(offerKey(tenant.slug, "accepted"), [...read(offerKey(tenant.slug, "accepted")), offer.impressionId].slice(-5));
    void post({ impressionId: offer.impressionId, outcome: "accepted" }).catch(() => undefined);
    setAdded(item);
    setOffer(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inCart]);

  const visible = Boolean(offer && item && item.available && !inCart);
  useEffect(() => onShown(visible), [visible, onShown]);

  if (added && cart.lines.some((line) => line.menuItemId === added.id)) {
    return (
      <p className="cart-offer cart-offer--done" role="status">
        {copy.offerAdded(added.name)}
      </p>
    );
  }
  if (!offer || !item || !item.available || inCart) return null;

  const decline = () => {
    write(DECLINED, [...read(DECLINED), offer.dishId]);
    void post({ impressionId: offer.impressionId, outcome: "dismissed" }).catch(() => undefined);
    setOffer(null);
  };

  return (
    <section className="cart-offer" aria-label={copy.offerTitle}>
      <PreviewArtwork menuItem={item} variant="compact" />
      <div className="cart-offer__copy">
        <small>{copy.offerReasons[offer.recoSource]}</small>
        <strong>{item.name}</strong>
        <span>{offer.headline}</span>
        <small>{formatIdr(item.priceRupiah)}</small>
      </div>
      <div className="cart-offer__actions">
        <DishAddControl menu={menu} menuItem={item} onCustomize={onCustomize} />
        <button type="button" className="cart-offer__no" onClick={decline}>
          {copy.offerNo}
        </button>
      </div>
    </section>
  );
}
