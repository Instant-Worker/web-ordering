import { BannerEditor } from "../BannerEditor";

export const metadata = { title: "Ubah banner · Servana Studio" };

export default async function EditBannerPage({ params }: { params: Promise<{ merchant: string; bannerId: string }> }) {
  const { merchant, bannerId } = await params;
  return <BannerEditor slug={merchant} bannerId={bannerId} />;
}
