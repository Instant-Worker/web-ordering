import { Check } from "lucide-react";
import Link from "next/link";
import type { MerchantAccess } from "@/server/auth/service";
import { hasPermission } from "@/server/auth/policy";
import type { Checklist, StepKey } from "@/server/onboarding/checklist";
import { deleteTestOrdersAction, hideSetupCardAction, startTestOrderAction, switchToPayPerOrderAction } from "./setup-actions";
import { CardVisibilityButton } from "./CardVisibilityButton";
import { SwitchPayButton } from "./SwitchPayButton";
import { TryAsGuestButton } from "./TryAsGuestButton";

interface StepView {
  title: string;
  tag?: string;
  hint?: string;
  action?: { href: string; label: string; main?: boolean };
  tone?: "suggested";
  extra?: React.ReactNode;
}

/** "Siap terima pesanan" (artboard on-5): the steps left before a first order, until all are done. */
export function SetupCard({
  slug,
  access,
  checklist,
  guestUrl,
  businessWide,
}: {
  slug: string;
  access: MerchantAccess;
  checklist: Checklist;
  guestUrl: string | null;
  /** Manages every store: only such an account may hide the card for the business (#332). */
  businessWide: boolean;
}) {
  const base = `/admin/m/${slug}`;
  const total = checklist.steps.length;
  const can = (permission: string) => hasPermission(access, permission);

  const view = (key: StepKey, done: boolean): StepView => {
    switch (key) {
      case "account":
        return done
          ? { title: "Akun dan cabang pertama" }
          : { title: "Ceritakan usaha Anda", hint: "Jenis usaha, jumlah cabang, dan nama cabang pertama", action: { href: `/admin/mulai/${slug}`, label: "Isi", main: true } };
      case "menu":
        return done
          ? { title: `Menu: ${checklist.dishCount} item` }
          : {
              title: "Masukkan menu",
              hint: "Dari foto, file Excel, atau ketik sendiri",
              action: can("menu.write") ? { href: `/admin/mulai/${slug}/menu`, label: "Masukkan", main: true } : undefined,
            };
      case "payment":
        if (done) {
          return checklist.counterChannels > 0 && can("payment.config") && can("store.write")
            ? {
                title: "QRIS tersambung",
                hint: "Tamu masih bayar di kasir. Ganti ke bayar tiap pesan supaya tamu bayar sendiri dari HP.",
                extra: <SwitchPayButton action={switchToPayPerOrderAction.bind(null, slug)} />,
              }
            : { title: "QRIS tersambung" };
        }
        if (checklist.gatewaySandbox) {
          return {
            title: "Sambungkan QRIS",
            tag: "akun masih mode uji coba",
            tone: "suggested",
            hint: "Kunci sandbox tidak menerima uang sungguhan. Simpan kunci production supaya tamu bisa bayar dari HP.",
            action: can("payment.config") ? { href: `${base}/payments`, label: "Ganti kunci", main: true } : undefined,
          };
        }
        return {
          title: "Sambungkan QRIS",
          tag: "disarankan",
          tone: "suggested",
          hint: "Tamu bisa bayar sendiri dari meja. Sampai tersambung, tamu bayar di kasir.",
          action: can("payment.config") ? { href: `${base}/payments`, label: "Sambungkan", main: true } : undefined,
        };
      case "brand":
        return done
          ? { title: "Logo dan warna" }
          : { title: "Logo dan 2 warna", hint: "Tampil di menu tamu dan struk", action: can("brand.manage") || can("store.write") ? { href: `${base}/brand`, label: "Atur" } : undefined };
      case "tables":
        return done
          ? { title: `QR meja: ${checklist.tableCount} meja` }
          : { title: "Cetak QR meja", hint: "Isi jumlah meja, QR langsung jadi", action: { href: `${base}/qr`, label: "Buat" } };
      case "try": {
        // Test orders stay on Counter for 24 hours; the owner can clear them sooner here (ADR-058).
        const clear =
          checklist.testOrders > 0 ? (
            <form action={deleteTestOrdersAction.bind(null, slug)}>
              <button type="submit" className="setup-go-quiet">
                Hapus {checklist.testOrders} pesanan uji
              </button>
            </form>
          ) : null;
        if (done) return { title: "Pesanan pertama sudah masuk", extra: clear };
        return {
          title: "Coba pesan sebagai tamu",
          hint: guestUrl ? "Pesanan uji tidak masuk laporan, stok, atau poin dan stempel pelanggan, dan terhapus sendiri setelah 24 jam" : "Alamat menu tamu belum diatur di server ini",
          extra: guestUrl ? <TryAsGuestButton action={startTestOrderAction.bind(null, slug)} /> : undefined,
        };
      }
    }
  };

  return (
    <section className="setup-card" aria-labelledby="setup-card-title">
      <div className="setup-card-head">
        <div className="setup-card-title">
          <h2 id="setup-card-title">Siap terima pesanan</h2>
          <span className="setup-card-count">
            {checklist.doneCount} dari {total}
          </span>
        </div>
        <div
          className="setup-card-bar"
          role="progressbar"
          aria-label="Langkah selesai"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={checklist.doneCount}
        >
          <span style={{ width: `${(checklist.doneCount / total) * 100}%` }} />
        </div>
      </div>
      <ol className="setup-steps">
        {checklist.steps.map((step) => {
          const v = view(step.key, step.done);
          return (
            <li key={step.key} className="setup-step" data-done={step.done || undefined} data-tone={!step.done ? v.tone : undefined}>
              <span className="setup-dot" aria-hidden="true">
                {step.done && <Check size={14} strokeWidth={3} />}
              </span>
              <span className="setup-step-text">
                <span className="setup-step-title">
                  {v.title}
                  {v.tag && <span className="setup-step-tag"> · {v.tag}</span>}
                  <span className="admin-visually-hidden">{step.done ? " (selesai)" : " (belum)"}</span>
                </span>
                {v.hint && <span className="setup-step-hint">{v.hint}</span>}
              </span>
              {v.action && (
                <Link className={v.action.main ? "setup-go" : "setup-go-quiet"} href={v.action.href}>
                  {v.action.label}
                </Link>
              )}
              {v.extra}
            </li>
          );
        })}
      </ol>
      <div className="setup-card-foot">
        <span>
          {businessWide
            ? "Kartu ini hilang sendiri setelah semua langkah selesai. Kalau disembunyikan, kartu hilang untuk semua staf dan bisa ditampilkan lagi dari Ringkasan."
            : "Kartu ini hilang sendiri setelah semua langkah selesai."}
        </span>
        {businessWide && <CardVisibilityButton action={hideSetupCardAction.bind(null, slug)} label="Sembunyikan" />}
      </div>
    </section>
  );
}
