import Link from "next/link";
import { StepHeader } from "@/components/admin/onboarding/StepHeader";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { firstStore, getBusinessProfile } from "@/server/onboarding/profile";
import { saveProfileAction } from "./actions";
import { BusinessForm } from "./BusinessForm";
import "../../../onboarding.css";

export const metadata = { title: "Ceritakan usaha · Servana Studio" };

/** Step 2 of sign-up (artboard on-2). Shown again with the saved answers when opened later. */
export default async function BusinessStepPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const db = getDb();
  const [profile, store] = await Promise.all([getBusinessProfile(db, access.merchantId), firstStore(db, access.merchantId)]);
  const home = `/admin/m/${slug}`;

  return (
    <div className="onb">
      <StepHeader step={2} />
      <header className="onb-head">
        <h1>Ceritakan usaha Anda</h1>
        <p>Jawaban ini mengatur tampilan awal. Semuanya bisa diubah nanti.</p>
      </header>
      {hasPermission(access, "store.write") ? (
        <BusinessForm
          action={saveProfileAction.bind(null, slug)}
          initial={{
            businessType: profile?.businessType ?? null,
            storeBand: profile?.storeBand ?? null,
            guestChannels: profile?.guestChannels ?? ["table_qr", "takeaway"],
            noTakeaway: profile?.noTakeaway ?? false,
            // A store still named after the business is the one sign-up made: ask for the outlet name.
            firstStoreName: store && (profile || store.name !== access.merchantName) ? store.name : "",
          }}
        />
      ) : (
        <p className="admin-warning">
          Akun Anda tidak punya izin mengubah cabang, jadi langkah ini diisi pemilik usaha. <Link href={home}>Buka Ringkasan</Link>
        </p>
      )}
    </div>
  );
}
