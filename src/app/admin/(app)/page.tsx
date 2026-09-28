import Link from "next/link";
import { redirect } from "next/navigation";
import { hasPermission } from "@/server/auth/policy";
import { getMerchantAccess, requireUser } from "@/server/auth/session";

export default async function AdminHomePage() {
  const user = await requireUser();
  // A platform admin's home is the console, which lists every merchant with its state.
  if (user.isPlatformAdmin) redirect("/admin/platform");
  const merchants = await getMerchantAccess(user);

  return (
    <>
      <h1>Halo, {user.fullName}</h1>
      {merchants.length === 0 ? (
        <p className="admin-muted">
          Akun ini belum terhubung ke merchant mana pun. Minta pemilik merchant mengundang email {user.email}.
        </p>
      ) : (
        <section aria-labelledby="merchants-title">
          <h2 id="merchants-title">Merchant yang bisa Anda kelola</h2>
          <ul className="admin-list">
            {merchants.map((merchant) => (
              <li key={merchant.merchantId}>
                <strong>
                  {hasPermission(merchant, "menu.read") ? (
                    <Link href={`/admin/m/${merchant.merchantSlug}/menu`}>Menu {merchant.merchantName}</Link>
                  ) : (
                    merchant.merchantName
                  )}
                </strong>
                <Link href={`/admin/m/${merchant.merchantSlug}/setup`}>Langkah awal</Link>
                <span className="admin-muted">
                  {merchant.roleName ?? "Admin platform"} · {merchant.permissions.size} izin
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
