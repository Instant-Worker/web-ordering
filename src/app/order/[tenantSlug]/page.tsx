import { redirect } from "next/navigation";

// Guests land straight on the menu; dine in or takeaway is chosen there.
export default async function OrderEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tenantSlug } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
  }
  const suffix = query.size ? `?${query}` : "";
  redirect(`/order/${encodeURIComponent(tenantSlug)}/menu${suffix}`);
}
