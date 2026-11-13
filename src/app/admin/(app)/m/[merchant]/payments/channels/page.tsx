import Link from "next/link";
import { PayChannelEditor } from "@/components/admin/PayChannelEditor";
import { PayTabs } from "@/components/admin/PayTabs";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { availablePayChannels, listStorePayChannels } from "@/server/payments/pay-channels";
import { listStores } from "@/server/stores/config";
import { copyPayChannelsAction, savePayChannelsAction } from "./actions";

export const metadata = { title: "Channel pembayaran · Servana Studio" };

export default async function PayChannelsPage({ params, searchParams }: { params: Promise<{ merchant: string }>; searchParams: Promise<{ store?: string }> }) {
  const { merchant: slug } = await params;
  const { store: storeParam } = await searchParams;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "payment.config")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur pembayaran {access.merchantName}.</p>;
  }
  const db = getDb();
  const stores = (await listStores(db, access.merchantId, access.membershipId)).filter((s) => s.isActive);
  const store = stores.find((s) => s.id === storeParam) ?? stores[0];

  return (
    <>
      <header className="studio-page-head">
        <h1>Pembayaran</h1>
        <p>Channel pembayaran per toko</p>
      </header>
      <PayTabs slug={slug} current="channels" />
      {!store ? (
        <p className="admin-muted">Belum ada toko aktif.</p>
      ) : (
        <>
          {stores.length > 1 && (
            <nav className="studio-pay-tabs" aria-label="Pilih toko">
              {stores.map((s) => (
                <Link key={s.id} href={`/admin/m/${slug}/payments/channels?store=${s.id}`} aria-current={s.id === store.id ? "page" : undefined}>{s.name}</Link>
              ))}
            </nav>
          )}
          <p className="admin-muted">Atur cara bayar untuk {store.name}. Urutan teratas tampil pertama di layar tamu.</p>
          <PayChannelEditor
            key={store.id}
            saveAction={savePayChannelsAction.bind(null, slug)}
            copyAction={copyPayChannelsAction.bind(null, slug)}
            storeId={store.id}
            storeName={store.name}
            channels={await listStorePayChannels(db, access.merchantId, store.id)}
            available={[...(await availablePayChannels(db, access.merchantId))]}
            otherStores={stores.filter((s) => s.id !== store.id).map((s) => ({ id: s.id, name: s.name }))}
          />
        </>
      )}
    </>
  );
}
