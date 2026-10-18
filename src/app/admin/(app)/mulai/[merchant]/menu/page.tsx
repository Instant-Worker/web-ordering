import { Camera, FileSpreadsheet, PencilLine } from "lucide-react";
import Link from "next/link";
import { StepHeader } from "@/components/admin/onboarding/StepHeader";
import { getMenuAssistant } from "@/server/ai/anthropic";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import "../../../../onboarding.css";

export const metadata = { title: "Masukkan menu · Servana Studio" };

/**
 * Step 3 of sign-up (artboard on-3): how the menu comes in. The photo path needs AI on this server and
 * is hidden without it; a CSV file and typing it in always work. Skipping goes to Ringkasan.
 */
export default async function MenuStepPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const context = await requireMerchant(slug);
  const { access } = context;
  const aiEnabled = getMenuAssistant() !== null && (await aiAssistEnabled(context));
  const base = `/admin/m/${slug}`;
  const canWrite = hasPermission(access, "menu.write");

  return (
    <div className="onb">
      <StepHeader step={3} backHref={`/admin/mulai/${slug}`} backLabel="Kembali ke Ceritakan usaha" />
      <header className="onb-head">
        <h1>Masukkan menu</h1>
        <p>{aiEnabled ? "Tidak perlu mengetik ulang. Foto menu yang sudah ada sudah cukup." : "Pakai daftar menu yang sudah ada, atau ketik sendiri."}</p>
      </header>
      {canWrite ? (
        <ul className="onb-choices">
          {aiEnabled && (
            <li>
              <Link className="onb-choice" data-main href={`${base}/menu/import?dari=mulai`}>
                <span className="onb-choice-icon" aria-hidden="true">
                  <Camera size={22} />
                </span>
                <span className="onb-choice-text">
                  <span className="onb-choice-title">Foto atau PDF menu</span>
                  <span className="onb-choice-hint">AI membaca nama, harga, dan kategori. Hasilnya diperiksa dulu sebelum disimpan.</span>
                </span>
                <span className="onb-tag">Disarankan</span>
              </Link>
            </li>
          )}
          <li>
            <Link className="onb-choice" data-main={aiEnabled ? undefined : true} href={`${base}/menu/import?dari=mulai&sumber=csv`}>
              <span className="onb-choice-icon" aria-hidden="true">
                <FileSpreadsheet size={22} />
              </span>
              <span className="onb-choice-text">
                <span className="onb-choice-title">Impor dari Excel</span>
                <span className="onb-choice-hint">Simpan daftar menu sebagai CSV: nama, harga, kategori.</span>
              </span>
            </Link>
          </li>
          <li>
            <Link className="onb-choice" href={`${base}/menu`}>
              <span className="onb-choice-icon" aria-hidden="true">
                <PencilLine size={22} />
              </span>
              <span className="onb-choice-text">
                <span className="onb-choice-title">Ketik sendiri</span>
                <span className="onb-choice-hint">Cocok kalau menunya kurang dari 10 item</span>
              </span>
            </Link>
          </li>
        </ul>
      ) : (
        <p className="admin-warning">Akun Anda tidak punya izin mengubah menu. Minta pemilik usaha memasukkan menu.</p>
      )}
      <Link className="onb-skip" href={base}>
        Lewati, isi menu nanti
      </Link>
    </div>
  );
}
