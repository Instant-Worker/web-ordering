import Link from "next/link";
import { StepHeader } from "@/components/admin/onboarding/StepHeader";
import { getMenuAssistant } from "@/server/ai/anthropic";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import { extractMenuAction, importMenuAction, readCsvAction } from "./actions";
import { MenuImport } from "./MenuImport";
import "../../../../../onboarding.css";

export const metadata = { title: "Masukkan menu · Servana Studio" };

/**
 * Menu from a photo or PDF (AI, only when it is on here) or a CSV file, reviewed before saving. With
 * `?dari=mulai` it is step 3 of sign-up (artboards on-3, on-4) and saving opens Ringkasan.
 */
export default async function MenuImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ dari?: string; sumber?: string }>;
}) {
  const { merchant: slug } = await params;
  const { dari, sumber } = await searchParams;
  const context = await requireMerchant(slug);
  const { access } = context;
  const aiEnabled = getMenuAssistant() !== null && (await aiAssistEnabled(context));
  const menuHref = `/admin/m/${slug}/menu`;
  const onboarding = dari === "mulai";
  const source = sumber === "csv" || !aiEnabled ? "csv" : "photo";

  return (
    <>
      {onboarding ? (
        <div className="onb">
          <StepHeader step={3} backHref={`/admin/mulai/${slug}/menu`} backLabel="Kembali ke pilihan cara memasukkan menu" />
        </div>
      ) : (
        <nav aria-label="Lokasi" className="admin-breadcrumb">
          <Link href="/admin">Beranda</Link> / <Link href={menuHref}>Menu {access.merchantName}</Link> / <span>Masukkan menu</span>
        </nav>
      )}
      <h1>{source === "csv" ? "Masukkan menu dari file" : "Masukkan menu dari foto"}</h1>
      {!hasPermission(access, "menu.write") ? (
        <p className="admin-error">Akun Anda tidak punya izin mengubah menu.</p>
      ) : (
        <>
          <p className="admin-muted">
            {aiEnabled
              ? "Upload foto, PDF, atau file CSV menu yang sudah ada. Nama, harga, dan kategori disalin apa adanya. Periksa hasilnya sebelum disimpan."
              : "Upload file CSV menu yang sudah ada. Periksa hasilnya sebelum disimpan."}{" "}
            Item tanpa harga disimpan nonaktif sampai Anda mengisi harganya.
          </p>
          <MenuImport
            extractAction={aiEnabled ? extractMenuAction.bind(null, slug) : undefined}
            csvAction={readCsvAction.bind(null, slug)}
            importAction={importMenuAction.bind(null, slug)}
            next={onboarding ? "home" : undefined}
            source={source}
          />
          <p className="admin-muted">
            Lebih suka mengetik? <Link href={menuHref}>Tambah item satu per satu</Link>.
          </p>
        </>
      )}
    </>
  );
}
