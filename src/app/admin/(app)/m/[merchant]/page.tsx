import { redirect } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";

/** The merchant's address opens the first page this member may use. */
export default async function MerchantHome({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const base = `/admin/m/${slug}`;
  if (hasPermission(access, "menu.read")) redirect(`${base}/menu`);
  if (hasPermission(access, "store.read")) redirect(`${base}/stores`);
  redirect(`${base}/setup`);
}
