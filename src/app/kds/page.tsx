import { cookies } from "next/headers";
import "@/components/kds/kds.css";
import { PairForm, ScreenBoard } from "@/components/kds/ScreenBoard";
import { brandCssVars } from "@/lib/brand/palette";
import { getStoreBrand } from "@/server/brand/read";
import { getDb } from "@/server/db/client";
import { loadBoardData } from "@/server/kds/board";
import { KDS_COOKIE, authenticateScreen } from "@/server/kds/screens";

export const metadata = { title: "Layar dapur · Servana", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/*
 * The kitchen screen: a tablet pairs once with a code from Studio (Dapur), then opens straight onto the
 * board of its store after every reload or restart. No staff sign-in; the cookie holds the screen's token.
 */
export default async function KitchenScreenPage() {
  const token = (await cookies()).get(KDS_COOKIE)?.value;
  const screen = await authenticateScreen(getDb(), token);

  if (!screen) {
    return (
      <main className="kds-pair">
        <h1>Pasang layar dapur</h1>
        {token && <p role="status">Layar ini sudah tidak terdaftar. Minta kode baru di Studio, menu Dapur.</p>}
        <p>
          Di Studio, buka menu Dapur, pilih cabang, lalu buat layar baru. Masukkan kode 8 karakter yang tampil di sana. Cukup sekali; sesudah itu tablet ini langsung
          membuka layar dapur.
        </p>
        <PairForm />
      </main>
    );
  }

  const [initial, brand] = await Promise.all([
    loadBoardData(getDb(), screen.merchantId, screen.storeId),
    getStoreBrand(getDb(), screen.merchantId, screen.storeId),
  ]);
  return <ScreenBoard initial={initial} storeName={screen.storeName} brandVars={brand ? brandCssVars(brand.palette) : undefined} />;
}
