import { permanentRedirect } from "next/navigation";

/** The page moved into the Kak Servi menu (ROB-01); old bookmarks and links keep working. */
export default async function OrderWaMoved({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant } = await params;
  permanentRedirect(`/admin/m/${merchant}/kak-servi`);
}
