"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ArrowLeft, CirclePause, CirclePlay, Search, ShoppingBag } from "lucide-react";
import Image from "next/image";
import { getMenuForTenant } from "@/lib/catalog/fixture";
import { formatIdr, getCartQuantity, getCartTotal } from "@/lib/ordering/cart";
import type { MenuItem } from "@/types/ordering";
import { ItemSheet } from "./ItemSheet";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";
import { TenantMark } from "./TenantMark";
import { useMotionRouter } from "./RouteTransition";

function serviceModeLabel(serviceMode: "DINE_IN" | "TAKEAWAY" | null) {
  if (serviceMode === "DINE_IN") return "Dine in";
  if (serviceMode === "TAKEAWAY") return "Takeaway";
  return "Choose service";
}

export function MenuExperience() {
  const router = useMotionRouter();
  const { tenant, cart } = useOrder();
  const menu = getMenuForTenant(tenant.id);
  const [activeCategoryId, setActiveCategoryId] = useState("all");
  const [search, setSearch] = useState("");
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
  const [motionEnabled, setMotionEnabled] = useState(false);

  useEffect(() => {
    const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotionPreference = () => setMotionEnabled(!motionPreference.matches);
    const frame = window.requestAnimationFrame(syncMotionPreference);
    motionPreference.addEventListener("change", syncMotionPreference);
    return () => {
      window.cancelAnimationFrame(frame);
      motionPreference.removeEventListener("change", syncMotionPreference);
    };
  }, []);

  const visibleItems = useMemo(() => {
    if (!menu) return [];
    const normalizedSearch = search.trim().toLocaleLowerCase();
    return menu.menuItems.filter((menuItem) => {
      const matchesCategory = activeCategoryId === "all" || menuItem.categoryId === activeCategoryId;
      const matchesSearch = !normalizedSearch || menuItem.name.toLocaleLowerCase().includes(normalizedSearch);
      return matchesCategory && matchesSearch;
    });
  }, [activeCategoryId, menu, search]);

  if (!menu) return <p>Menu unavailable.</p>;

  const cartQuantity = getCartQuantity(cart.lines);
  const cartTotal = getCartTotal(cart.lines);
  const movingPreviewIds = new Set(
    visibleItems.filter((menuItem) => menuItem.animatedImageSrc).slice(0, 2).map((menuItem) => menuItem.id),
  );

  return (
    <div className="menu-screen">
      <header className="menu-header">
        <button
          className="icon-button icon-button--plain"
          type="button"
          onClick={() => router.push(`/order/${tenant.slug}`)}
          aria-label="Back to guest entry"
        >
          <ArrowLeft size={23} aria-hidden="true" />
        </button>
        <button
          className="service-pill"
          type="button"
          onClick={() => router.push(`/order/${tenant.slug}/service`)}
        >
          {serviceModeLabel(cart.serviceMode)}
        </button>
        <TenantMark compact />
      </header>

      <div className="menu-sticky">
        <label className="search-field">
          <span className="sr-only">Search menu</span>
          <Search size={19} aria-hidden="true" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search the menu"
          />
        </label>

        <nav className="category-rail" aria-label="Menu categories">
          {menu.categories.map((category) => (
            <button
              key={category.id}
              type="button"
              className={activeCategoryId === category.id ? "category-pill category-pill--active" : "category-pill"}
              onClick={() => setActiveCategoryId(category.id)}
            >
              {category.name}
            </button>
          ))}
        </nav>
        <div className="motion-control-row">
          <span>Dish motion</span>
          <button type="button" aria-pressed={motionEnabled} onClick={() => setMotionEnabled((current) => !current)}>
            {motionEnabled ? <CirclePause size={17} aria-hidden="true" /> : <CirclePlay size={17} aria-hidden="true" />}
            {motionEnabled ? "Pause" : "Play"}
          </button>
        </div>
      </div>

      <section className="menu-promo" aria-label="Nostro menu promotion">
        <Image src="/nostro/generated/promo-banner.png" alt="" fill sizes="(max-width: 620px) 100vw, 620px" />
        <div className="menu-promo__shade" aria-hidden="true" />
        <div className="menu-promo__copy">
          <p className="eyebrow">Nostro Cafe Tebet</p>
          <strong>Coffee, plates, pastries.</strong>
          <span>Browse the full menu in one place.</span>
        </div>
      </section>

      <section className="menu-section" aria-labelledby="menu-items-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Live-menu snapshot</p>
            <h1 id="menu-items-heading">Choose your order</h1>
          </div>
          <span>{visibleItems.length} items</span>
        </div>

        {visibleItems.length ? (
          <div className="menu-grid">
            {visibleItems.map((menuItem, index) => (
              <article className={menuItem.available ? "menu-card" : "menu-card menu-card--sold-out"} key={menuItem.id} style={{ "--menu-item-index": index } as CSSProperties}>
                <button type="button" onClick={() => setActiveItem(menuItem)} aria-label={`Open ${menuItem.name}${menuItem.available ? "" : ", sold out"}`}>
                  <PreviewArtwork menuItem={menuItem} playAnimation={motionEnabled && movingPreviewIds.has(menuItem.id)} />
                  <span className="menu-card__copy">
                    <span className={menuItem.available ? "preview-chip" : "preview-chip preview-chip--sold-out"}>{menuItem.available ? (menuItem.stockLabel ?? "Available") : "Sold out"}</span>
                    <strong>{menuItem.name}</strong>
                    <small>{menuItem.description || (menuItem.imageSource === "GENERATED" ? "Illustrative image" : "Photo from the merchant menu")}</small>
                    <span className="menu-card__price-row">
                      <span>{formatIdr(menuItem.priceRupiah)}</span>
                      <span className="menu-card__add">{menuItem.available ? "Add" : "View"}</span>
                    </span>
                  </span>
                </button>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <Search size={24} aria-hidden="true" />
            <h2>No matching menu items</h2>
            <p>Try another search or category.</p>
          </div>
        )}
      </section>

      {cartQuantity > 0 ? (
        <div className="cart-bar-wrap">
          <button className="cart-bar" type="button" onClick={() => router.push(`/order/${tenant.slug}/cart`)}>
            <span className="cart-bar__quantity">
              <ShoppingBag size={18} aria-hidden="true" />
              {cartQuantity}
            </span>
            <span>{formatIdr(cartTotal)}</span>
            <strong>View cart</strong>
          </button>
        </div>
      ) : null}

      {activeItem ? (
        <ItemSheet key={activeItem.id} item={activeItem} onClose={() => setActiveItem(null)} />
      ) : null}
    </div>
  );
}
