import { BannerEditor } from "../BannerEditor";

export const metadata = { title: "Buat banner · Servana Studio" };

export default async function NewBannerPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant } = await params;
  return <BannerEditor slug={merchant} bannerId={null} />;
}
