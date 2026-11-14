"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Search, ShoppingBag, X } from "lucide-react";
import { channelOf } from "@/lib/ordering/guest-order";
import { formatIdr, getCartQuantity, getCartTotal, getMenuItemQuantity } from "@/lib/ordering/cart";
import { offerKey, readOffers, writeOffers } from "@/lib/ordering/offer-memory";
import { cartFly, motionDuration, prefersReducedMotion } from "@/lib/motion";
import { getPairingSuggestions } from "@/lib/ordering/pairing";
import { filterByTag, tagName } from "@/lib/ordering/tags";
import { track } from "@/lib/telemetry/browser";
import type { DishOpenSource } from "@/lib/telemetry/events";
import type { GuestBanner, MenuCategory, MenuItem, MenuSnapshot } from "@/types/ordering";
import { BannerCarousel } from "./BannerCarousel";
import { DishPrice } from "./DishPrice";
import { ItemSheet } from "./ItemSheet";
import { DEFAULT_PERSONA, type KakServiPersona } from "@/lib/ordering/kak-servi-persona";
import { KakServiButton } from "./KakServiChat";
import { DishTagList, TagFilter } from "./DishTags";
import { AnimatedRupiah, useCartLanding, useExit } from "./motion";
import { BrandFooter, MenuHeader } from "./BrandHeader";
import { DishAddControl, StoreNotice } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";
import { useMotionRouter } from "./RouteTransition";
import { TableServicePanel } from "./TableService";

function sectionId(category: MenuCategory) {
  return `menu-section-${category.id}`;
}

export function MenuExperience({
  banners = [],
  reservationHref = null,
  kakServi = false,
  persona = DEFAULT_PERSONA,
}: { banners?: GuestBanner[]; reservationHref?: string | null; kakServi?: boolean | "split"; persona?: KakServiPersona } = {}) {
  const router = useMotionRouter();
  const { tenant, menu, cart, copy, locale, lastAddedMenuItemId, orderingBlock } = useOrder();
  const [search, setSearch] = useState("");
  const [chosenTagId, setChosenTagId] = useState<string | null>(null);
  // A label the current menu no longer carries (another service mode, say) filters nothing.
  const activeTag = useMemo(() => menu?.tags?.find((tag) => tag.id === chosenTagId) ?? null, [menu, chosenTagId]);
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);

  const sections = useMemo(() => {
    if (!menu) return [];
    return menu.categories
      .filter((category) => category.id !== "all")
      .map((category) => ({
        category,
        // Sold-out dishes stay visible but move to the end of their category.
        items: filterByTag(menu.menuItems, activeTag?.id ?? null)
          .filter((menuItem) => menuItem.categoryId === category.id)
          .sort((a, b) => Number(b.available) - Number(a.available)),
      }))
      .filter((section) => section.items.length);
  }, [menu, activeTag]);

  const featured = useMemo(
    () => (menu ? menu.featuredMenuItemIds.map((id) => menu.menuItems.find((menuItem) => menuItem.id === id)).filter((menuItem): menuItem is MenuItem => Boolean(menuItem?.available)) : []),
    [menu],
  );

  // With dishes in the cart the row is the server's picks for this order; without, or when it has none, the store's featured dishes.
  const picks = useCartPicks();
  const row = useMemo(() => {
    const picked = picks.flatMap((pick) => {
      const menuItem = menu?.menuItems.find((candidate) => candidate.id === pick.dishId);
      return menuItem?.available ? [{ menuItem, reason: copy.offerReasons[pick.recoSource] }] : [];
    });
    return picked.length ? { heading: copy.recommendedForOrder, items: picked } : { heading: copy.recommended, items: featured.map((menuItem) => ({ menuItem, reason: null as string | null })) };
  }, [picks, menu, featured, copy]);

  const normalizedSearch = search.trim().toLocaleLowerCase();
  const searchResults = useMemo(() => {
    if (!menu || !normalizedSearch) return [];
    return filterByTag(menu.menuItems, activeTag?.id ?? null)
      .filter((menuItem) => `${menuItem.name} ${menuItem.description ?? ""}`.toLocaleLowerCase().includes(normalizedSearch))
      .sort((a, b) => Number(b.available) - Number(a.available));
  }, [menu, normalizedSearch, activeTag]);

  const openItem = useCallback((menuItem: MenuItem, source: DishOpenSource = "menu") => {
    track("order.dish_viewed", {
      dish_id: menuItem.id,
      dish_name: menuItem.name,
      category_id: menuItem.categoryId,
      price_rupiah: menuItem.priceRupiah,
      available: menuItem.available,
      source,
    });
    setActiveItem(menuItem);
  }, []);
  const openFromSearch = useCallback((menuItem: MenuItem) => openItem(menuItem, "search"), [openItem]);
  const openFeatured = useCallback((menuItem: MenuItem) => openItem(menuItem, "featured"), [openItem]);
  const openPairing = useCallback((menuItem: MenuItem) => openItem(menuItem, "pairing"), [openItem]);
  const openFromBanner = useCallback((menuItem: MenuItem) => openItem(menuItem, "banner"), [openItem]);
  const sectionIds = useMemo(() => new Set(sections.map((section) => section.category.id)), [sections]);
  // A category banner leaves any search first, then scrolls once the sections are back on the page.
  const openCategory = useCallback((categoryId: string) => {
    setSearch("");
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() =>
        document
          .getElementById(`menu-section-${categoryId}`)
          ?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" }),
      ),
    );
  }, []);

  const cartQuantity = getCartQuantity(cart.lines);
  const cartTotal = getCartTotal(cart.lines);
  const cartLanding = useCartLanding(cartQuantity, cartTotal, copy.cartAdded);

  // A search counts once the guest stops typing; only its length and result count are sent.
  const resultCount = searchResults.length;
  useEffect(() => {
    if (!normalizedSearch) return;
    const timer = window.setTimeout(() => track("order.menu_searched", { query_length: normalizedSearch.length, result_count: resultCount }), 800);
    return () => window.clearTimeout(timer);
  }, [normalizedSearch, resultCount]);

  if (!menu || menu.menuItems.length === 0) {
    return (
      <div className="menu-screen">
        <MenuHeader reservationHref={reservationHref} />
        <StoreNotice />
        <TableServicePanel />
        <div className="empty-state" role="status">
          <Search size={24} aria-hidden="true" />
          <h2>{copy.emptyMenuTitle}</h2>
          <p>{copy.emptyMenuBody}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="menu-screen">
      <MenuHeader reservationHref={reservationHref} />
      <StoreNotice />
      <TableServicePanel />
      <BannerCarousel banners={banners} menu={menu} categoryIds={sectionIds} onOpenDish={openFromBanner} onOpenCategory={openCategory} />

      <div className="menu-sticky">
        <label className="search-field">
          <span className="sr-only">{copy.searchLabel}</span>
          <Search size={19} aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={copy.searchPlaceholder}
          />
          {search ? (
            <button className="search-field__clear" type="button" onClick={() => setSearch("")} aria-label={copy.dismiss}>
              <X size={17} aria-hidden="true" />
            </button>
          ) : null}
        </label>
        <TagFilter tags={menu.tags ?? []} selected={activeTag?.id ?? null} onSelect={setChosenTagId} />
        {normalizedSearch ? null : <CategoryRail key={activeTag?.id ?? "all"} sections={sections} />}
      </div>

      {normalizedSearch ? (
        <section className="menu-results" aria-live="polite" aria-label={copy.searchResults(searchResults.length)}>
          <p className="menu-results__count">{copy.searchResults(searchResults.length)}</p>
          {searchResults.length ? (
            <div className="dish-list">
              {searchResults.map((menuItem, index) => (
                <DishRow key={menuItem.id} menu={menu} menuItem={menuItem} onOpen={openFromSearch} index={index} />
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <Search size={24} aria-hidden="true" />
              <h2>{copy.noResultsTitle}</h2>
              <p>{copy.noResultsBody}</p>
            </div>
          )}
        </section>
      ) : (
        <>
          {menu.tags?.length ? (
            // Always present so the count is announced when a label is chosen.
            <p className="menu-results__count menu-results__count--tag" role="status">
              {activeTag ? copy.tags.results(sections.reduce((count, section) => count + section.items.length, 0), tagName(activeTag, locale)) : ""}
            </p>
          ) : null}
          {row.items.length && !activeTag ? (
            <section className="featured-section" aria-labelledby="featured-heading">
              <div className="featured-section__heading">
                <h2 id="featured-heading">{row.heading}</h2>
              </div>
              <div className="featured-rail">
                {row.items.map(({ menuItem, reason }, index) => (
                  <article className="featured-card" key={menuItem.id} style={{ "--i": index } as CSSProperties}>
                    <button className="featured-card__open" type="button" onClick={() => openFeatured(menuItem)} aria-label={reason ? `${copy.openDish(menuItem.name)}. ${reason}` : copy.openDish(menuItem.name)}>
                      <PreviewArtwork menuItem={menuItem} variant="feature" playAnimation illustrativeLabel={copy.illustrative} sampleLabel={copy.sampleImage} priority={index < 2} />
                      {reason ? <span className="featured-card__badge">{reason}</span> : null}
                      <span className="featured-card__copy">
                        <strong>{menuItem.name}</strong>
                        <DishPrice menuItem={menuItem} />
                      </span>
                    </button>
                    <div className="featured-card__action">
                      <DishAddControl menu={menu} menuItem={menuItem} onCustomize={openFeatured} />
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ) : null}

          {sections.map(({ category, items }) => (
            <section className="menu-category" id={sectionId(category)} key={category.id} aria-labelledby={`${sectionId(category)}-heading`}>
              <div className="menu-category__heading">
                {category.section ? <p className="eyebrow">{category.section}</p> : null}
                <h2 id={`${sectionId(category)}-heading`}>{category.name}</h2>
              </div>
              <div className="dish-list">
                {items.map((menuItem) => (
                  <DishRow key={menuItem.id} menu={menu} menuItem={menuItem} onOpen={openItem} />
                ))}
              </div>
            </section>
          ))}
          <BrandFooter />
        </>
      )}

      <span className="sr-only" role="status">{cartLanding.announcement}</span>
      {cartQuantity > 0 && !orderingBlock ? (
        <div className="cart-bar-wrap">
          {lastAddedMenuItemId ? <PairingNudge key={lastAddedMenuItemId} menu={menu} onOpen={openPairing} /> : null}
          <button className="cart-bar" type="button" onClick={() => router.push(`/order/${tenant.slug}/checkout`)}>
            <span className="cart-bar__quantity">
              <span className="cart-bar__icon" data-cart-icon>
                <ShoppingBag size={18} aria-hidden="true" />
              </span>
              <span className="cart-bar__count" key={cartLanding.quantity}>{copy.cartItems(cartLanding.quantity)}</span>
            </span>
            <strong>{copy.viewCart}</strong>
            <span className="cart-bar__total"><AnimatedRupiah value={cartLanding.total} duration={cartFly.count} /></span>
          </button>
        </div>
      ) : null}

      {kakServi && !orderingBlock ? <KakServiButton persona={persona} onOpenInMenu={setActiveItem} split={kakServi === "split"} /> : null}

      {activeItem ? (
        <ItemSheet key={activeItem.id} menu={menu} item={activeItem} playAnimation onClose={() => setActiveItem(null)} />
      ) : null}
    </div>
  );
}

function CategoryRail({ sections }: { sections: { category: MenuCategory }[] }) {
  const { copy } = useOrder();
  const [activeId, setActiveId] = useState(sections[0]?.category.id ?? "");
  const railRef = useRef<HTMLElement>(null);
  const scrollingToRef = useRef<string | null>(null);

  useEffect(() => {
    const targets = sections
      .map(({ category }) => document.getElementById(sectionId(category)))
      .filter((element): element is HTMLElement => Boolean(element));
    const observer = new IntersectionObserver(
      (entries) => {
        if (scrollingToRef.current) return;
        const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) setActiveId(visible.target.id.replace("menu-section-", ""));
      },
      { rootMargin: "-150px 0px -65% 0px" },
    );
    targets.forEach((target) => observer.observe(target));
    return () => observer.disconnect();
  }, [sections]);

  useEffect(() => {
    const pill = railRef.current?.querySelector<HTMLElement>(`[data-category="${activeId}"]`);
    const rail = railRef.current;
    if (!pill || !rail) return;
    rail.scrollTo({ left: pill.offsetLeft - rail.clientWidth / 2 + pill.clientWidth / 2, behavior: "smooth" });
  }, [activeId]);

  function jumpTo(category: MenuCategory) {
    track("order.category_jumped", { category_id: category.id });
    setActiveId(category.id);
    scrollingToRef.current = category.id;
    const reduce = prefersReducedMotion();
    document.getElementById(sectionId(category))?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    window.setTimeout(() => {
      scrollingToRef.current = null;
    }, 700);
  }

  return (
    <nav className="category-rail" aria-label={copy.categoriesLabel} ref={railRef}>
      {sections.map(({ category }) => (
        <button
          key={category.id}
          type="button"
          data-category={category.id}
          aria-current={activeId === category.id ? "true" : undefined}
          className={activeId === category.id ? "category-pill category-pill--active" : "category-pill"}
          onClick={() => jumpTo(category)}
        >
          {category.name}
        </button>
      ))}
    </nav>
  );
}

export function DishRow({ menu, menuItem, onOpen, index }: { menu: MenuSnapshot; menuItem: MenuItem; onOpen: (menuItem: MenuItem) => void; index?: number }) {
  const { cart, copy } = useOrder();
  const quantity = getMenuItemQuantity(cart.lines, menuItem.id);
  const className = [
    "dish-row",
    menuItem.available ? "" : "dish-row--sold-out",
    "dish-row--photo",
    quantity ? "dish-row--in-cart" : "",
  ].filter(Boolean).join(" ");

  return (
    <article className={className} style={index === undefined ? undefined : ({ "--i": Math.min(index, 8) } as CSSProperties)}>
      <button className="dish-row__open" type="button" onClick={() => onOpen(menuItem)} aria-label={copy.openDish(menuItem.name)}>
        <span className="dish-row__copy">
          <strong>{menuItem.name}</strong>
          <DishTagList menu={menu} menuItem={menuItem} />
          {menuItem.description ? <small>{menuItem.description}</small> : null}
          <span className="dish-row__meta">
            <DishPrice menuItem={menuItem} className="dish-row__price" />
            {!menuItem.available ? (
              <span className="dish-tag dish-tag--sold-out">{copy.soldOut}</span>
            ) : menuItem.stockLabel ? (
              <span className="dish-tag">{copy.limitedStock}</span>
            ) : null}
          </span>
        </span>
        <PreviewArtwork menuItem={menuItem} variant="row" illustrativeLabel={copy.illustrative} />
      </button>
      <div className="dish-row__action">
        <DishAddControl menu={menu} menuItem={menuItem} onCustomize={onOpen} />
      </div>
      {quantity && menuItem.modifierGroups.length ? <span className="dish-row__count">{copy.inCart(quantity)}</span> : null}
    </article>
  );
}

function PairingNudge({ menu, onOpen }: { menu: MenuSnapshot; onOpen: (menuItem: MenuItem) => void }) {
  const { cart, copy, clearLastAdded } = useOrder();
  const { closing, close } = useExit(clearLastAdded, motionDuration.fast);
  const [suggestion] = getPairingSuggestions(menu, cart.lines, { limit: 1, includeFeatured: false });
  if (!suggestion) return null;

  return (
    <aside className={closing ? "pairing-nudge pairing-nudge--closing" : "pairing-nudge"} aria-label={copy.pairingTitle}>
      <button className="pairing-nudge__open" type="button" onClick={() => onOpen(suggestion)} aria-label={copy.openDish(suggestion.name)}>
        <PreviewArtwork menuItem={suggestion} variant="compact" />
        <span>
          <small>{copy.pairingNudge}</small>
          <strong>{suggestion.name}</strong>
          <span>{formatIdr(suggestion.priceRupiah)}</span>
        </span>
      </button>
      <DishAddControl menu={menu} menuItem={suggestion} onCustomize={onOpen} />
      <button className="pairing-nudge__close" type="button" onClick={close} aria-label={copy.dismiss}>
        <X size={16} aria-hidden="true" />
      </button>
    </aside>
  );
}

type Pick = { dishId: string; recoSource: "rule" | "habit" | "pairing" | "popular"; impressionId: string | null };

/**
 * The server's picks for the dishes in the cart (up to 6); none while the cart is empty or the request fails.
 * Each dish is counted as shown once per visit (the tab remembers its impression), and the id is reported as accepted
 * when that dish goes into the cart, so the sale is credited to the row like a cart offer (ORD2-18, #1050).
 */
function useCartPicks(): Pick[] {
  const { tenant, cart } = useOrder();
  const [picks, setPicks] = useState<Pick[]>([]);
  const onScreen = useRef<Pick[]>([]);
  useEffect(() => {
    onScreen.current = picks;
  }, [picks]);
  const lines = useMemo(
    () => cart.lines.map((line) => ({ dishId: line.menuItemId, qty: line.quantity, optionIds: line.selectedModifierOptions.map((o) => o.modifierOptionId) })),
    [cart.lines],
  );
  const dishKey = useMemo(() => [...new Set(lines.map((line) => line.dishId))].sort().join(","), [lines]);
  // Quantities too: a rule's minimum cart total can be met, or lost, by quantity alone. The picks are asked again (the
  // impressions are not counted again), and the row only changes if the answer does.
  const cartKey = useMemo(() => lines.map((line) => `${line.dishId}:${line.qty}`).sort().join(","), [lines]);
  const channel = cart.serviceMode ? channelOf[cart.serviceMode] : undefined;
  const url = `/order/${tenant.slug}/suggestions`;
  const PICKED = offerKey(tenant.slug, "picked");
  const ACCEPTED = offerKey(tenant.slug, "accepted");

  // A dish of the row that is now in the cart: report it before the new picks replace the row.
  useEffect(() => {
    const inCart = new Set(dishKey.split(",").filter(Boolean));
    for (const pick of onScreen.current) {
      if (!pick.impressionId || !inCart.has(pick.dishId)) continue;
      const done = readOffers(ACCEPTED);
      if (done.includes(pick.impressionId)) continue;
      writeOffers(ACCEPTED, [...done, pick.impressionId].slice(-5));
      void fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ impressionId: pick.impressionId, outcome: "accepted" }) }).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dishKey]);

  useEffect(() => {
    if (!dishKey) return;
    let live = true;
    const timer = window.setTimeout(() => {
      const counted = new Map(readOffers(PICKED).map((entry) => [entry.slice(0, entry.indexOf(":")), entry.slice(entry.indexOf(":") + 1)]));
      fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ placement: "dish", lines, channel, counted: [...counted.keys()] }) })
        .then((response) => (response.ok ? response.json() : null))
        .then((data: { offers?: Pick[] } | null) => {
          if (!live) return;
          const offers = (data?.offers ?? []).map((offer) => ({ ...offer, impressionId: offer.impressionId ?? counted.get(offer.dishId) ?? null }));
          for (const offer of offers) if (offer.impressionId && !counted.has(offer.dishId)) counted.set(offer.dishId, offer.impressionId);
          writeOffers(PICKED, [...counted].map(([dishId, impressionId]) => `${dishId}:${impressionId}`));
          setPicks((before) => (before.length === offers.length && before.every((pick, i) => pick.dishId === offers[i].dishId && pick.recoSource === offers[i].recoSource && pick.impressionId === offers[i].impressionId) ? before : offers));
        })
        .catch(() => live && setPicks([]));
    }, 400);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartKey, channel, tenant.slug]);
  // Picks of an emptied cart are not shown.
  return dishKey ? picks : [];
}
