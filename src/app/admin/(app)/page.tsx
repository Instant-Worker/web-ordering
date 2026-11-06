import Link from "next/link";
import { redirect } from "next/navigation";
import { getMerchantAccess, requireUser } from "@/server/auth/session";

export default async function AdminHomePage() {
  const user = await requireUser();
  // A platform admin's home is the console, which lists every merchant with its state.
  if (user.isPlatformAdmin) redirect("/admin/platform");
  const merchants = await getMerchantAccess(user);
  // One merchant: nothing to choose, so go straight to its Studio.
  if (merchants.length === 1) redirect(`/admin/m/${merchants[0].merchantSlug}`);

  if (merchants.length === 0) {
    return (
      <>
        <h1>Halo, {user.fullName}</h1>
        <p className="admin-muted">
          Akun {user.email} belum terhubung ke toko mana pun. Minta pemilik toko mengundang email ini, lalu masuk lagi.
        </p>
      </>
    );
  }

  return (
    <>
      <h1>Halo, {user.fullName}</h1>
      <section aria-labelledby="merchants-title">
        <h2 id="merchants-title">Mau mengelola toko yang mana?</h2>
        <ul className="admin-list">
          {merchants.map((merchant) => (
            <li key={merchant.merchantId}>
              <Link className="admin-row-link" href={`/admin/m/${merchant.merchantSlug}`}>
                <strong>{merchant.merchantName}</strong>
                <span aria-hidden="true">Buka →</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
