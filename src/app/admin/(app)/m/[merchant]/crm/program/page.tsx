import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { crmDb } from "@/server/crm/db";
import { DEFAULT_PROGRAM, DEFAULT_TIERS, listTiers, pointsForSpend, readProgram } from "@/server/crm/program";
import { saveProgramAction, saveTiersAction } from "../actions";
import { formatIdr, formatNumber } from "../_ui/format";
import { StarterPack, StarterRuns } from "../_ui/StarterPack";
import { loadStarterCard, loadStarterHistory } from "../_lib/starter";

export const metadata = { title: "Poin dan tier · Servana Studio" };

export default async function ProgramPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  // Reading this page creates nothing: before the first save or the first member order there is no
  // programme row, and the form shows the defaults that row will get.
  const [stored, tiers, starter, runs] = await Promise.all([
    readProgram(crm, access.merchantId),
    listTiers(crm, access.merchantId),
    loadStarterCard(access, storeScope),
    loadStarterHistory(access, storeScope),
  ]);
  const program = stored ?? { merchantId: access.merchantId, ...DEFAULT_PROGRAM };
  // Points and tiers apply at every store, so staff limited to some stores only view them.
  const canWrite = hasPermission(access, "crm.write") && !storeScope;
  const example = 75_000;
  const rows = [...tiers.map((t) => ({ ...t, isNew: false })), { id: "", name: "", rank: tiers.length, minSpend: 0, earnMultiplier: 1, benefits: null, color: "#6b5ca5", isNew: true }];

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Poin dan tier</h1>
          <p className="admin-muted">
            Belanja {formatIdr(example)} memberi {formatNumber(pointsForSpend(example, program.spendPerPoint))} poin, senilai{" "}
            {formatIdr(pointsForSpend(example, program.spendPerPoint) * program.pointValue)} saat ditukar.
          </p>
          {!stored && (
            <p className="admin-muted">Program poin belum disimpan. Angka di bawah adalah bawaannya, yang berlaku sejak order member pertama atau saat Anda menyimpan.</p>
          )}
          {storeScope && <p className="admin-muted">Akun Anda hanya mengelola toko tertentu. Poin dan tier berlaku untuk semua toko, jadi hanya bisa dilihat.</p>}
        </div>
        <span className="crm-status" data-tone={program.isActive ? "good" : "warn"}>
          {program.isActive ? "Program aktif" : "Program berhenti"}
        </span>
      </header>

      <StarterPack slug={slug} card={starter} settingsHref="#aturan-poin" />

      <section id="aturan-poin" className="crm-card crm-rise" style={{ "--i": 1 } as CSSProperties}>
        <header>
          <h2>Aturan poin</h2>
        </header>
        <ActionForm action={saveProgramAction.bind(null, slug)} className="admin-form">
          <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0 }}>
            <div className="crm-fields">
              <label>
                <span>Belanja untuk 1 poin (Rp)</span>
                <input name="spendPerPoint" inputMode="numeric" defaultValue={program.spendPerPoint} required />
              </label>
              <label>
                <span>Nilai 1 poin saat ditukar (Rp)</span>
                <input name="pointValue" inputMode="numeric" defaultValue={program.pointValue} required />
              </label>
              <label>
                <span>Poin berlaku (bulan)</span>
                <input name="pointsExpiryMonths" inputMode="numeric" defaultValue={program.pointsExpiryMonths} required />
              </label>
              <label>
                <span>Minimal poin ditukar</span>
                <input name="minRedeemPoints" inputMode="numeric" defaultValue={program.minRedeemPoints} required />
              </label>
              <label>
                <span>Maksimal dibayar poin (% order)</span>
                <input name="maxRedeemPercent" inputMode="numeric" defaultValue={program.maxRedeemPercent} required />
              </label>
              <label>
                <span>Tier dihitung dari belanja (bulan terakhir)</span>
                <input name="tierWindowMonths" inputMode="numeric" defaultValue={program.tierWindowMonths} required />
              </label>
            </div>
            <label className="admin-check">
              <input type="checkbox" name="redeemRequiresVerified" defaultChecked={program.redeemRequiresVerified} aria-describedby="redeem-verified-help" />{" "}
              Wajib kode WhatsApp untuk masuk ke &ldquo;Poin saya&rdquo;
            </label>
            <p id="redeem-verified-help" className="admin-muted">
              Nyala: tamu memasukkan kode WhatsApp untuk masuk ke &ldquo;Poin saya&rdquo;. Selama toko belum punya pengirim WhatsApp, tombol
              &ldquo;Poin saya&rdquo; dan kolom voucher tidak tampil untuk tamu. Mati: tamu bisa mencatatkan nomor HP di &ldquo;Poin saya&rdquo;
              tanpa kode. Apa pun setelan ini, poin dari pesanan masuk ke nomor HP yang ditulis di pesanan, dan saldo, tier, voucher, serta
              riwayat poin hanya bisa dilihat dan dipakai setelah nomor diverifikasi dengan kode WhatsApp.
            </p>
            <label className="admin-check">
              <input type="checkbox" name="isActive" defaultChecked={program.isActive} /> Program poin aktif
            </label>
            {canWrite && <SubmitButton>Simpan aturan</SubmitButton>}
          </fieldset>
        </ActionForm>
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 2 } as CSSProperties}>
        <header>
          <h2>Tier</h2>
          <span className="admin-muted">Tier pertama mulai dari Rp0. Pelanggan langsung dipindah saat tier diubah.</span>
        </header>
        {!stored ? (
          <p className="crm-hint">
            Tier bawaan ({DEFAULT_TIERS.map((t) => t.name).join(", ")}) dibuat bersama program poin. Simpan aturan poin di atas dulu, lalu ubah tier di sini.
          </p>
        ) : (
        <ActionForm action={saveTiersAction.bind(null, slug)} className="admin-form">
          <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0 }} className="crm-grid">
            {rows.map((tier, index) => (
              <div
                key={tier.id || "new"}
                className={`crm-details crm-rise${tier.isNew ? " crm-new" : ""}`}
                style={{ "--i": index + 3, padding: 14 } as CSSProperties}
              >
                <input type="hidden" name="tierId" value={tier.id} />
                {tier.isNew && <p style={{ margin: "0 0 8px", fontWeight: 700, color: "var(--crm-accent)" }}>Tambah tier (isi nama untuk menambah)</p>}
                <div className="crm-fields">
                  <label>
                    <span>Nama</span>
                    <input name="name" defaultValue={tier.name} maxLength={40} />
                  </label>
                  <label>
                    <span>Minimal belanja (Rp)</span>
                    <input name="minSpend" inputMode="numeric" defaultValue={tier.isNew ? "" : tier.minSpend} />
                  </label>
                  <label>
                    <span>Pengali poin</span>
                    <input name="earnMultiplier" inputMode="decimal" defaultValue={tier.earnMultiplier} />
                  </label>
                  <label>
                    <span>Warna</span>
                    <input type="color" name="color" defaultValue={tier.color} />
                  </label>
                </div>
                <label style={{ display: "grid", gap: 4, marginTop: 10 }}>
                  <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>Keuntungan (tampil ke pelanggan)</span>
                  <input name="benefits" defaultValue={tier.benefits ?? ""} maxLength={300} placeholder="Contoh: gratis upsize tiap Jumat" />
                </label>
                {!tier.isNew && index > 0 && (
                  <label className="admin-check">
                    <input type="checkbox" name="remove" value={index} /> Hapus tier ini
                  </label>
                )}
              </div>
            ))}
            {canWrite && <SubmitButton>Simpan tier</SubmitButton>}
          </fieldset>
        </ActionForm>
        )}
      </section>

      <StarterRuns slug={slug} runs={runs} />
    </>
  );
}
