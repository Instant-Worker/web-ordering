"use client";

import { ShoppingBag, Utensils } from "lucide-react";
import type { ServiceMode } from "@/types/ordering";
import { TenantMark } from "./TenantMark";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

const serviceModeContent: Record<
  ServiceMode,
  { title: string; description: string; icon: typeof Utensils }
> = {
  DINE_IN: {
    title: "Dine in",
    description: "Order for your table.",
    icon: Utensils,
  },
  TAKEAWAY: {
    title: "Takeaway",
    description: "Collect your order at the cafe.",
    icon: ShoppingBag,
  },
};

export function ServiceModePicker() {
  const router = useMotionRouter();
  const { tenant, setServiceMode } = useOrder();

  function chooseServiceMode(serviceMode: ServiceMode) {
    setServiceMode(serviceMode);
    router.push(`/order/${tenant.slug}/menu`);
  }

  return (
    <div className="service-screen">
      <div className="service-screen__brand">
        <TenantMark />
      </div>
      <section className="service-panel" aria-labelledby="service-heading">
        <p className="eyebrow">Before you browse</p>
        <h1 id="service-heading">How would you like to order?</h1>
        <p>We’ll keep this with your cart.</p>

        <div className="service-options">
          {tenant.serviceModes.map((serviceMode) => {
            const content = serviceModeContent[serviceMode];
            const Icon = content.icon;
            return (
              <button
                className="service-card"
                key={serviceMode}
                type="button"
                onClick={() => chooseServiceMode(serviceMode)}
              >
                <span className="service-card__icon" aria-hidden="true">
                  <Icon size={28} strokeWidth={1.8} />
                </span>
                <span className="service-card__copy">
                  <strong>{content.title}</strong>
                  <small>{content.description}</small>
                </span>
                <span className="service-card__arrow" aria-hidden="true">→</span>
              </button>
            );
          })}
        </div>
      </section>
      <p className="service-footer">You can change this before checkout.</p>
    </div>
  );
}
