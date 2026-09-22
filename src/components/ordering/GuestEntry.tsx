"use client";

import { ArrowRight, UserRound } from "lucide-react";
import Image from "next/image";
import { TenantMark } from "./TenantMark";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

export function GuestEntry() {
  const router = useMotionRouter();
  const { tenant } = useOrder();

  return (
    <div className="entry-screen">
      <section className="entry-hero">
        <Image className="entry-hero__photo" src="/nostro/generated/promo-banner.png" alt="Latte, croissant and pasta on a cafe table" fill priority sizes="(max-width: 620px) 100vw, 620px" />
        <div className="entry-hero__shade" aria-hidden="true" />
        <TenantMark />
        <p className="eyebrow">Tebet menu</p>
        <h1>{tenant.name}</h1>
        <p className="entry-hero__location">{tenant.locationName}</p>
      </section>

      <section className="entry-panel" aria-labelledby="guest-heading">
        <span className="entry-panel__icon" aria-hidden="true">
          <UserRound size={25} />
        </span>
        <p className="eyebrow">No account needed</p>
        <h2 id="guest-heading">Order as a guest</h2>
        <p>Choose dine in or takeaway, browse the menu, then review your order before payment.</p>
        <button
          className="primary-button"
          type="button"
          onClick={() => router.push(`/order/${tenant.slug}/service`)}
        >
          Continue as guest
          <ArrowRight size={19} aria-hidden="true" />
        </button>
      </section>

      <footer className="entry-footer">
        <span>Preview only</span>
        <span aria-hidden="true">•</span>
        <span>Payments are not connected</span>
      </footer>
    </div>
  );
}
