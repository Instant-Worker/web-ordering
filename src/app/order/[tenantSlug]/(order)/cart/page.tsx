import { redirect } from "next/navigation";

/** The cart and checkout are one page since ORD2-22; an old link or bookmark to the cart lands on it. */
export default async function CartPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  redirect(`/order/${encodeURIComponent((await params).tenantSlug)}/checkout`);
}
