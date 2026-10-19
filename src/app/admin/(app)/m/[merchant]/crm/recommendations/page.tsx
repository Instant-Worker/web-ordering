import { redirect } from "next/navigation";

/** Rekomendasi moved to Menu as Saran tambahan (#400); old links and bookmarks land there. */
export default async function RecommendationsMoved({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  redirect(`/admin/m/${slug}/saran-tambahan`);
}
