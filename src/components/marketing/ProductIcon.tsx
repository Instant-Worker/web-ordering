import { HeartHandshake, LayoutDashboard, MonitorSmartphone, QrCode, ReceiptText } from "lucide-react";
import type { ProductSlug } from "@/lib/marketing/routes";

const icons = {
  order: QrCode,
  kiosk: MonitorSmartphone,
  counter: ReceiptText,
  studio: LayoutDashboard,
  crm: HeartHandshake,
} satisfies Record<ProductSlug, unknown>;

/** A product's icon on its colour tile. Decorative: the product name always sits beside it. */
export function ProductIcon({ slug, size = "md" }: { slug: ProductSlug; size?: "md" | "lg" }) {
  const Icon = icons[slug];
  return (
    <span className={`site-product-icon site-product-icon--${slug} site-product-icon--${size}`} aria-hidden="true">
      <Icon />
    </span>
  );
}
