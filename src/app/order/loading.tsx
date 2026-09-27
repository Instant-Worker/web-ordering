import { ServingLoader } from "@/components/motion/ServingLoader";
import { defaultLocale, getOrderingCopy } from "@/lib/ordering/copy";

// The first load of a guest page waits on the merchant's layout (menu, brand, entry), which the
// loading file inside [tenantSlug] cannot cover. This one shows until that layout is ready.
export default function Loading() {
  return <ServingLoader scene="cloche" size="lg" label={getOrderingCopy(defaultLocale).preparingMenu} className="order-loading" />;
}
