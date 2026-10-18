import { redirect } from "next/navigation";
import { requireMerchant } from "@/server/auth/session";

/**
 * The old "Mulai" checklist. Its steps are now the "Siap terima pesanan" card on Ringkasan, and the
 * questions after sign-up live under /admin/mulai (#159). Kept so saved links and bookmarks still land.
 */
export default async function SetupPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  await requireMerchant(slug);
  redirect(`/admin/mulai/${slug}`);
}
