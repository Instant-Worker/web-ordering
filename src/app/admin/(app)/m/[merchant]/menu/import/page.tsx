import Link from "next/link";
import { getMenuAssistant } from "@/server/ai/anthropic";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import { extractMenuAction, importMenuAction } from "./actions";
import { MenuImport } from "./MenuImport";

export const metadata = { title: "Import menu · Servana Studio" };

export default async function MenuImportPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const context = await requireMerchant(slug);
  const { access } = context;
  const aiEnabled = getMenuAssistant() !== null && (await aiAssistEnabled(context));
  const menuHref = `/admin/m/${slug}/menu`;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> / <Link href={menuHref}>Menu {access.merchantName}</Link> /{" "}
        <span>Import</span>
      </nav>
      <h1>Import menu dari foto</h1>
      {!hasPermission(access, "menu.write") ? (
        <p className="admin-error">Akun Anda tidak punya izin mengubah menu.</p>
      ) : !aiEnabled ? (
        <p className="admin-warning">
          AI belum aktif di server ini, jadi menu belum bisa dibaca dari foto. <Link href={menuHref}>Masukkan menu secara
          manual</Link>.
        </p>
      ) : (
        <>
          <p className="admin-muted">
            Upload foto atau PDF menu yang sudah ada. AI menyalin dish, harga, dan pilihan yang tertulis. Periksa hasilnya
            sebelum disimpan. Dish tanpa harga disimpan nonaktif sampai Anda mengisi harganya.
          </p>
          <MenuImport
            extractAction={extractMenuAction.bind(null, slug)}
            importAction={importMenuAction.bind(null, slug)}
          />
        </>
      )}
    </>
  );
}
