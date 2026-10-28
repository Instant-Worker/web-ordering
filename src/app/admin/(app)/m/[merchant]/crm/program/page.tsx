import type { Metadata } from "next";
import { programTabLabel } from "@/lib/studio/crm-tabs";
import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { crmDb } from "@/server/crm/db";
import { promoCapDays } from "@/server/crm/messaging";
import {
  modeLockedMessage,
  PROMO_CAP_MAX_DAYS,
  PROMO_CAP_MIN_DAYS,
  listTiers,
  modeSwitchState,
  promoCapForForm,
  pointsForSpend,
  readSavedProgram,
} from "@/server/crm/program";
import { loyaltyWords } from "@/server/crm/labels";
import { getVoucherProgram } from "@/server/crm/vouchers";
import { ensureMerchantProgram, loadMenuIndex, loadRewardBlocks } from "@/server/crm-bridge";
import { listWinCampaigns } from "@/server/crm/win-campaigns";
import { saveProgramAction, saveTiersAction } from "../actions";
import { formatIdr, formatNumber } from "../_ui/format";
import { PointsReward } from "../_ui/PointsReward";
import { StarterPack, StarterRuns } from "../_ui/StarterPack";
import { advancedOpen } from "../_lib/program-links";
import { loadRewardCard } from "../_lib/reward";
import { loadStarterCard, loadStarterHistory } from "../_lib/starter";

/** The browser title follows the tab's name in the programme's mode (PM CRM on #604). */
export async function generateMetadata({ params }: { params: Promise<{ merchant: string }> }): Promise<Metadata> {
  const { access } = await requireCrmAccess((await params).merchant);
  const { mode } = await ensureMerchantProgram(getDb(), access.merchantId);
  return { title: `${programTabLabel(mode)} · Servana Studio` };
}

/**
 * Poin & hadiah (#400, design v47): the points rule first, then vouchers as the main reward. Levels
 * and scratch cards fold into "Hadiah lainnya", open for a merchant that already uses them.
 * "Minimal poin ditukar" and "Maksimal dibayar poin" are hidden until guests can pay with points;
 * their saved values travel with the form unchanged.
 */
export default async function ProgramPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  // The programme row, created in the mode of the merchant's business type when there is none. The CRM
  // layout creates it too, but Next.js renders this page beside the layout, so on a first visit the page
  // would find no row and draw points for a cafe (#575). Created first, so the tiers below exist.
  const program = await ensureMerchantProgram(getDb(), access.merchantId);
  const [saved, tiers, winCampaigns, starter, pointsReward, runs, capDays, switchState, menu, rewardBlocks] = await Promise.all([
    readSavedProgram(crm, access.merchantId),
    listTiers(crm, access.merchantId),
    listWinCampaigns(crm, access.merchantId, storeScope),
    loadStarterCard(access, storeScope),
    loadRewardCard(access, storeScope),
    loadStarterHistory(access, storeScope),
    promoCapDays(crm, access.merchantId),
    modeSwitchState(crm, access.merchantId),
    loadMenuIndex(getDb(), access.merchantId),
    loadRewardBlocks(getDb(), access.merchantId),
  ]);
  const cap = promoCapForForm(capDays);
  // A stored cap the form would refuse opens the fold, so the owner sees the field and its note.
  const showAdvanced = advancedOpen(await searchParams) || cap.storedOutside;
  const words = loyaltyWords(program.mode);
  // The guest's button on the menu: "Stempel saya" for a stamp card (copy.loyalty.stamps.words.open, #573 U-C).
  // Inside the form it follows the mode picked there, saved or not (#587 item 7).
  const guestButton = <ByMode stamps="Stempel saya" points="Poin saya" />;
  const reward = program.stampRewardProgramId ? await getVoucherProgram(crm, access.merchantId, program.stampRewardProgramId) : null;
  const rewardName = menu.dishes.find((d) => d.id === reward?.freeDishId)?.name ?? null;
  // The saved reward stays pickable when it runs out, so the other rules still save (T-31).
  const rewardBlocked = program.mode === "stamps" && reward?.freeDishId ? (rewardBlocks.get(reward.freeDishId) ?? null) : null;
  const lockedReason = modeLockedMessage(switchState, program.mode);
  const locked = lockedReason !== null;
  // Points and levels apply at every store, so staff limited to some stores only view them.
  const canWrite = hasPermission(access, "crm.write") && !storeScope;
  const example = 75_000;
  const rows = [
    ...tiers.map((t) => ({ ...t, isNew: false })),
    {
      id: "",
      name: "",
      rank: tiers.length,
      minSpend: 0,
      earnMultiplier: 1,
      benefits: null,
      color: "#6b5ca5",
      isNew: true,
    },
  ];
  const base = `/admin/m/${slug}/crm`;

  return (
    // A wrapper for the mode CSS outside the rules form; `display: contents` keeps the layout (#599).
    <div className="crm-program-page">
      <header className="crm-head crm-rise">
        <div>
          <h1>{programTabLabel(program.mode)}</h1>
          <p className="admin-muted">
            {program.mode === "stamps"
              ? `Tamu pesan ${formatIdr(program.stampMinSpend)} → dapat 1 stempel; ${program.stampsPerCard} stempel → gratis ${rewardName ?? "1 item"}.`
              : `Tamu belanja ${formatIdr(example)} → dapat ${formatNumber(pointsForSpend(example, program.spendPerPoint))} poin.`}
          </p>
          {hasPermission(access, "promotion.manage") && (
            <p className="admin-muted">
              Mau diskon untuk semua tamu? Pakai <Link href={`/admin/m/${slug}/promotions`}>Promo</Link> di Menu.
            </p>
          )}
          {!saved && (
            <p className="admin-muted">
              Program belum disimpan. Angka di bawah adalah bawaannya, yang berlaku sejak pesanan pertama pelanggan terdaftar atau saat Anda menyimpan.
            </p>
          )}
          {storeScope && (
            <p className="admin-muted">Akun Anda hanya mengelola cabang tertentu. <ByMode stamps="Stempel" points="Poin dan level" /> berlaku untuk semua cabang, jadi hanya bisa dilihat.</p>
          )}
        </div>
        {/* Guests earn points only from a saved, active programme (ADR-035). The row CRM makes by itself is
            active by default and an undone starter pack leaves it so, which is why the badge read "Poin
            aktif" before anything started (#544 point 8). In stamp mode it says Stempel (#405). */}
        <span className="crm-status" data-tone={saved?.isActive ? "good" : "warn"}>
          {saved ? (saved.isActive ? `${words.title} aktif` : `${words.title} berhenti`) : `${words.title} belum dimulai`}
        </span>
      </header>

      <StarterPack slug={slug} card={starter} settingsHref="#aturan-poin" />
      <PointsReward slug={slug} canWrite={canWrite} card={pointsReward.card} existing={pointsReward.existing} vouchersHref={`${base}/vouchers`} />

      <section id="aturan-poin" className="crm-card crm-rise" style={{ "--i": 1 } as CSSProperties}>
        <header>
          <h2>Aturan program</h2>
        </header>
        <ActionForm action={saveProgramAction.bind(null, slug)} className="admin-form">
          <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0 }}>
            {/* Mode, item, Simpan: three clicks (#405). A locked switch sends no mode, so the saved one stays. */}
            <fieldset className="crm-mode" disabled={locked} aria-describedby={locked ? "mode-locked" : undefined}>
              <legend>Jenis program</legend>
              <label className="crm-mode-card">
                <input type="radio" name="mode" value="stamps" defaultChecked={program.mode === "stamps"} />
                <span>
                  <strong>Stempel (beli X gratis 1)</strong>
                  <small>1 stempel per pesanan. Kartu penuh, tamu dapat 1 item gratis.</small>
                </span>
              </label>
              <label className="crm-mode-card">
                <input type="radio" name="mode" value="points" defaultChecked={program.mode === "points"} />
                <span>
                  <strong>Poin (dari nilai belanja)</strong>
                  <small>Makin besar belanja, makin banyak poin.</small>
                </span>
              </label>
            </fieldset>
            {locked && (
              <p id="mode-locked" className="admin-warning">
                {lockedReason}
              </p>
            )}
            {/* Fields of the other mode are hidden by CSS, so none of them carries a browser check (#511 R2). */}
            <div className="crm-fields crm-stamps-only">
              <label>
                <span>Minimal belanja untuk 1 stempel (Rp)</span>
                <input name="stampMinSpend" inputMode="numeric" defaultValue={program.stampMinSpend} />
              </label>
              <label>
                <span>Stempel per kartu (3–20)</span>
                <input name="stampsPerCard" inputMode="numeric" defaultValue={program.stampsPerCard} />
              </label>
              <label>
                <span>Hadiah kartu penuh</span>
                <select name="stampRewardDishId" defaultValue={reward?.freeDishId ?? ""} aria-describedby={rewardBlocked ? "reward-blocked" : undefined}>
                  <option value="">Pilih item</option>
                  {menu.dishes.map((dish) => {
                    const blocked = rewardBlocks.get(dish.id);
                    return (
                      <option key={dish.id} value={dish.id} disabled={Boolean(blocked) && dish.id !== reward?.freeDishId}>
                        {blocked ? `${dish.name} (${blocked})` : dish.name}
                      </option>
                    );
                  })}
                </select>
              </label>
              {rewardBlocked && (
                <p id="reward-blocked" className="admin-warning">
                  Hadiah sedang habis: {rewardName ?? "item hadiah"} {rewardBlocked.charAt(0).toLowerCase() + rewardBlocked.slice(1)}. Kartu yang penuh di
                  cabang itu menunggu sampai item tersedia lagi, dan stempel tamu tetap. Pilih item lain atau isi stoknya.
                </p>
              )}
            </div>
            <div className="crm-fields">
              <label className="crm-points-only">
                <span>Setiap belanja (Rp) dapat 1 poin</span>
                <input name="spendPerPoint" inputMode="numeric" defaultValue={program.spendPerPoint} />
              </label>
              <label>
                <span>Poin atau stempel berlaku (bulan)</span>
                <input name="pointsExpiryMonths" inputMode="numeric" defaultValue={program.pointsExpiryMonths} required />
              </label>
            </div>
            {/* "Tambah hadiah" adds the first reward (#558); more of them, and changes, are made in Voucher (#587 item 7). */}
            <p className="admin-muted crm-points-only">
              Hadiah tambahan yang ditukar dengan poin dibuat di <Link href={`${base}/vouchers`}>Voucher</Link>: isi &ldquo;Tukar dengan poin&rdquo;.
            </p>
            <input type="hidden" name="minRedeemPoints" value={program.minRedeemPoints} />
            <input type="hidden" name="maxRedeemPercent" value={program.maxRedeemPercent} />
            <label className="admin-check">
              <input type="checkbox" name="redeemRequiresVerified" defaultChecked={program.redeemRequiresVerified} aria-describedby="redeem-verified-help" />{" "}
              {/* One text item: the label is a flex row, and loose pieces around the button name each got the gap (#638 item 4). */}
              <span>
                Wajib kode WhatsApp untuk masuk ke &ldquo;{guestButton}&rdquo;
              </span>
            </label>
            <p id="redeem-verified-help" className="admin-muted">
              Nyala: tamu memasukkan kode WhatsApp untuk masuk ke &ldquo;{guestButton}&rdquo;. Selama belum ada pengirim WhatsApp, tombol
              &ldquo;{guestButton}&rdquo; dan kolom voucher tidak tampil untuk tamu. Mati: tamu bisa mencatatkan nomor HP di &ldquo;{guestButton}&rdquo;
              tanpa kode. Apa pun setelan ini, <ByMode stamps="stempel" points="poin" /> dari pesanan masuk ke nomor HP yang ditulis di pesanan, dan{" "}
              <ByMode stamps="kartu stempel, voucher, serta riwayat stempel" points="saldo, level, voucher, serta riwayat poin" /> hanya bisa
              dilihat dan dipakai setelah nomor diverifikasi dengan kode WhatsApp.
            </p>
            {/* Not started yet: the switch stays out of sight and on, since saving these rules is what starts it. */}
            <label className="admin-check" hidden={!saved}>
              <input type="checkbox" name="isActive" defaultChecked={saved?.isActive ?? true} /> Program <ByMode stamps="stempel" points="poin" /> aktif
            </label>
            {/* Open when "Ubah di Poin & hadiah" on the promo screen asks for it (`promoCapHref`). */}
            <details className="crm-details" open={showAdvanced}>
              <summary>Pengaturan lanjutan</summary>
              <div className="crm-details-body">
                <div className="crm-fields">
                  {/* Points and levels only: a stamp card has neither (#588). Hidden by CSS, so no browser check (#511 R2). */}
                  <label className="crm-points-only">
                    <span>Perkiraan nilai 1 poin (untuk laporan, Rp)</span>
                    <input name="pointValue" inputMode="numeric" defaultValue={program.pointValue} />
                  </label>
                  <label className="crm-points-only">
                    <span>Level dihitung dari belanja (bulan terakhir)</span>
                    <input name="tierWindowMonths" inputMode="numeric" defaultValue={program.tierWindowMonths} />
                  </label>
                  <label id="promo-cap">
                    <span>Batas promo: 1 promo per pelanggan setiap (hari)</span>
                    <input
                      type="number"
                      name="promoCapDays"
                      min={PROMO_CAP_MIN_DAYS}
                      max={PROMO_CAP_MAX_DAYS}
                      step={1}
                      inputMode="numeric"
                      defaultValue={cap.days}
                      required
                      aria-describedby={cap.storedOutside ? "promo-cap-stored promo-cap-help" : "promo-cap-help"}
                    />
                  </label>
                </div>
                {cap.storedOutside && (
                  <p id="promo-cap-stored" className="admin-warning">
                    Batas promo yang tersimpan {formatNumber(capDays)} hari, di luar {PROMO_CAP_MIN_DAYS}–{PROMO_CAP_MAX_DAYS} hari. Kolom ini sudah diisi{" "}
                    {cap.days} hari. Tekan Simpan aturan untuk memakainya.
                  </p>
                )}
                <p id="promo-cap-help" className="admin-muted">
                  Pelanggan yang sudah menerima promo dalam jumlah hari ini dilewati saat promo berikutnya dikirim. Paling sedikit {PROMO_CAP_MIN_DAYS}{" "}
                  hari, supaya tamu tidak menerima lebih dari satu promo seminggu. Ucapan ulang tahun dan pesan akun, seperti <ByMode stamps="stempel" points="poin" /> akan hangus, tetap
                  terkirim.
                </p>
              </div>
            </details>
            {canWrite && (
              <SubmitButton>
                {saved ? (
                  "Simpan aturan"
                ) : (
                  // One whole label per mode: a loose word beside the button's flex gap read "program  stempel" (PM CRM on #601).
                  <ByMode stamps="Simpan dan mulai program stempel" points="Simpan dan mulai program poin" />
                )}
              </SubmitButton>
            )}
          </fieldset>
        </ActionForm>
      </section>

      <section className="crm-card crm-section crm-rise" style={{ "--i": 2 } as CSSProperties}>
        <header>
          <h2>Voucher: potongan untuk pelanggan tertentu</h2>
          <Link href={`${base}/vouchers`} className="admin-button admin-button-link">
            {canWrite ? "Atur voucher" : "Lihat voucher"}
          </Link>
        </header>
        <p className="admin-muted">
          {program.mode === "stamps" ? "Voucher sambutan dan hadiah ulang tahun." : "Voucher sambutan, hadiah ulang tahun, atau hadiah yang ditukar dengan poin."}
        </p>
      </section>

      {/* Folded by default (design v47); a merchant who uses levels or scratch cards opens it once. */}
      <details className="crm-card crm-section crm-rise crm-details" style={{ "--i": 3 } as CSSProperties}>
        <summary>
          <strong>Hadiah lainnya</strong>
          <span className="admin-muted">
            <ByMode stamps="Kartu gosok" points="Level pelanggan dan kartu gosok" />
          </span>
        </summary>
        <div className="crm-details-body">
          <section className="crm-section" aria-labelledby="judul-kartu-gosok">
            <header className="crm-head">
              <h3 id="judul-kartu-gosok">Kartu gosok: hadiah acak setelah pesanan dibayar</h3>
              <Link href={`${base}/win-campaigns`}>{winCampaigns.length ? "Lihat kartu gosok" : "Buat kartu gosok"}</Link>
            </header>
          </section>
          {/* A stamp card has no levels (ADR-075, #588). */}
          {/* Levels belong to points: hidden by CSS for a stamp card, saved or only picked (#599). */}
          {(
          <section className="crm-section crm-points-only" aria-labelledby="judul-level">
            <header>
              <h3 id="judul-level">Level pelanggan</h3>
              <span className="admin-muted">Level pertama mulai dari Rp0. Pelanggan langsung dipindah saat level diubah.</span>
            </header>
            {(
              <ActionForm action={saveTiersAction.bind(null, slug)} className="admin-form">
                <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0 }} className="crm-grid">
                  {rows.map((tier, index) => (
                    <div
                      key={tier.id || "new"}
                      className={`crm-details crm-rise${tier.isNew ? " crm-new" : ""}`}
                      style={{ "--i": index + 3, padding: 14 } as CSSProperties}
                    >
                      <input type="hidden" name="tierId" value={tier.id} />
                      {tier.isNew && (
                        <p
                          style={{
                            margin: "0 0 8px",
                            fontWeight: 700,
                            color: "var(--crm-accent)",
                          }}
                        >
                          Tambah level (isi nama untuk menambah)
                        </p>
                      )}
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
                          <span>{program.mode === "stamps" ? "Poin berlipat (×, hanya di mode poin)" : "Poin berlipat (×)"}</span>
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
                          <input type="checkbox" name="remove" value={index} /> Hapus level ini
                        </label>
                      )}
                    </div>
                  ))}
                  {canWrite && <SubmitButton>Simpan level</SubmitButton>}
                </fieldset>
              </ActionForm>
            )}
          </section>
          )}
        </div>
      </details>

      <StarterRuns slug={slug} runs={runs} />

      <p className="crm-section crm-rise" style={{ "--i": 4 } as CSSProperties}>
        <Link href={`${base}/reports/points`}>
          <ByMode stamps="Riwayat stempel" points="Riwayat poin" />
        </Link>
      </p>
    </div>
  );
}

/** Words that follow the mode picked in the rules form, saved or not: CSS shows one (crm.css, #587 item 7). */
function ByMode({ stamps, points }: { stamps: string; points: string }) {
  return (
    <>
      <span className="crm-stamps-only">{stamps}</span>
      <span className="crm-points-only">{points}</span>
    </>
  );
}
