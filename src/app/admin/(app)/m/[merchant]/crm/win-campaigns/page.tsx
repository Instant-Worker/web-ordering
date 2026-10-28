import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { loadMenuIndex, loadStoreNames } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { ensureProgram } from "@/server/crm/program";
import { getVoucherProgram, listVoucherPrograms } from "@/server/crm/vouchers";
import {
  bpToPercentText,
  DRAW_WINDOW_HOURS,
  listWinCampaigns,
  prizeBlocker,
  winCampaignState,
  type WinCampaignState,
  type WinCampaignSummary,
} from "@/server/crm/win-campaigns";
import { saveWinCampaignAction } from "../actions";
import { EmptyCard } from "../_ui/EmptyCard";
import { formatDate, formatIdr, formatNumber } from "../_ui/format";

export const metadata = { title: "Kartu gosok & hadiah · Servana Studio" };

const KIND_LABEL = { direct: "Langsung menang", scratch: "Gosok & menang" } as const;

const STATE: Record<WinCampaignState, { label: string; tone: string }> = {
  live: { label: "Berjalan", tone: "good" },
  scheduled: { label: "Belum mulai", tone: "accent" },
  ended: { label: "Selesai", tone: "" },
  inactive: { label: "Nonaktif", tone: "" },
  quota_full: { label: "Kuota habis", tone: "warn" },
  prize_blocked: { label: "Hadiah tidak bisa diberikan", tone: "bad" },
};

const dateInput = (date: Date | null) =>
  date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : "";

interface Option {
  id: string;
  name: string;
}

function CampaignForm({
  slug,
  campaign,
  stores,
  dishes,
  vouchers,
  disabled,
  stamps,
}: {
  slug: string;
  campaign: WinCampaignSummary | null;
  stores: [string, string][];
  dishes: Option[];
  vouchers: (Option & { isActive: boolean })[];
  disabled: boolean;
  /** A points prize cannot be given with a stamp card (`prizeBlocker`): not offered there (#601 sweep). */
  stamps: boolean;
}) {
  const c = campaign;
  return (
    <ActionForm action={saveWinCampaignAction.bind(null, slug)} className="admin-form" resetOnSave={!c}>
      <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0 }} className="crm-grid">
        {c && <input type="hidden" name="id" value={c.id} />}
        <div className="crm-fields">
          <label>
            <span>Nama kartu</span>
            <input name="name" defaultValue={c?.name ?? ""} maxLength={80} required placeholder="Contoh: Gosok & Menang Oktober" />
          </label>
          <label>
            <span>Jenis</span>
            <select name="kind" defaultValue={c?.kind ?? "scratch"}>
              <option value="scratch">{KIND_LABEL.scratch}</option>
              <option value="direct">{KIND_LABEL.direct}</option>
            </select>
          </label>
          <label>
            <span>Mulai</span>
            <input type="date" name="startsAt" required defaultValue={dateInput(c?.startsAt ?? null)} />
          </label>
          <label>
            <span>Berakhir</span>
            <input type="date" name="endsAt" required defaultValue={dateInput(c?.endsAt ?? null)} />
          </label>
          <label>
            <span>Syarat pesanan</span>
            <select name="conditionType" defaultValue={c?.conditionType ?? "min_spend"}>
              <option value="min_spend">Minimal belanja</option>
              <option value="dish">Pesan menu tertentu</option>
            </select>
          </label>
          <label>
            <span>
              Minimal belanja (Rp) <small>dari subtotal, untuk syarat minimal belanja</small>
            </span>
            <input name="minSpend" inputMode="numeric" defaultValue={c && c.conditionType === "min_spend" ? c.minSpend : ""} placeholder="75000" />
          </label>
          <label>
            <span>
              Menu syarat <small>untuk syarat menu tertentu</small>
            </span>
            <select name="conditionDishId" defaultValue={c?.conditionDishId ?? ""}>
              <option value="">-</option>
              {dishes.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Hadiah</span>
            <select name="prizeType" defaultValue={c?.prizeType ?? "voucher"}>
              <option value="voucher">Voucher CRM</option>
              {/* A saved points prize stays visible, so the blocker above it makes sense. */}
              {(!stamps || c?.prizeType === "points") && <option value="points">Poin</option>}
            </select>
          </label>
          <label>
            <span>
              Voucher hadiah <small>untuk hadiah voucher</small>
            </span>
            <select name="voucherProgramId" defaultValue={c?.voucherProgramId ?? ""}>
              <option value="">-</option>
              {vouchers.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.isActive ? "" : " (nonaktif)"}
                </option>
              ))}
            </select>
          </label>
          {stamps && c?.prizeType !== "points" ? (
            <input type="hidden" name="prizePoints" value={c?.prizePoints ?? ""} />
          ) : (
            <label>
              <span>
                Poin hadiah <small>untuk hadiah poin</small>
              </span>
              <input name="prizePoints" inputMode="numeric" defaultValue={c?.prizePoints ?? ""} placeholder="50" />
            </label>
          )}
          <label>
            <span>
              Kuota hadiah <small>total pemenang</small>
            </span>
            <input name="quotaTotal" inputMode="numeric" required defaultValue={c?.quotaTotal ?? ""} placeholder="100" />
          </label>
          <label>
            <span>
              Peluang menang (%) <small>0,01 sampai 100</small>
            </span>
            <input name="winChance" inputMode="decimal" required defaultValue={c ? bpToPercentText(c.winChanceBp) : ""} placeholder="25" />
          </label>
        </div>
        {stores.length > 1 && (
          <fieldset className="crm-choices">
            <legend>Cabang (kosong = semua cabang)</legend>
            {stores.map(([id, name]) => (
              <label key={id}>
                <input type="checkbox" name="storeIds" value={id} defaultChecked={c?.storeIds?.includes(id)} /> {name}
              </label>
            ))}
          </fieldset>
        )}
        <label className="admin-check">
          <input type="checkbox" name="isActive" defaultChecked={c?.isActive ?? true} /> Aktif
        </label>
        {!disabled && <SubmitButton>{c ? "Simpan kartu" : "Buat kartu"}</SubmitButton>}
      </fieldset>
    </ActionForm>
  );
}

export default async function WinCampaignsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const [campaigns, vouchers, loyalty, menu, storeNames] = await Promise.all([
    listWinCampaigns(crm, access.merchantId, storeScope),
    // Staff limited to some stores see the voucher programmes valid there, as on the other CRM pages.
    listVoucherPrograms(crm, access.merchantId, storeScope),
    ensureProgram(crm, access.merchantId),
    loadMenuIndex(getDb(), access.merchantId),
    loadStoreNames(getDb(), access.merchantId),
  ]);
  // Campaigns are the merchant's; staff limited to some stores see the ones that run there.
  const canWrite = hasPermission(access, "crm.write") && !storeScope;
  const stores = [...storeNames.entries()];
  const dishName = new Map(menu.dishes.map((d) => [d.id, d.name]));
  const voucherById = new Map<string, { id: string; name: string; isActive: boolean; endsAt: Date | null }>(vouchers.map((v) => [v.id, v]));
  // A campaign listed here runs at the staff member's stores, and its guests there see its prize, so
  // its own voucher is named even when the programme is set for other stores.
  const missing = [...new Set(campaigns.flatMap((c) => (c.voucherProgramId && !voucherById.has(c.voucherProgramId) ? [c.voucherProgramId] : [])))];
  for (const program of await Promise.all(missing.map((id) => getVoucherProgram(crm, access.merchantId, id)))) {
    if (program) voucherById.set(program.id, program);
  }
  const now = new Date();

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Kartu gosok & hadiah</h1>
          <p className="admin-muted">
            Setelah pesanan dari HP tamu (web atau QR meja) dibayar dan memenuhi syarat, tamu melihat hasilnya langsung atau menggosok kartu. Hasil
            diundi di server, sekali per pesanan, sampai kuota hadiah habis. Pesanan bisa ikut sampai {DRAW_WINDOW_HOURS} jam setelah dibuat.
          </p>
          <p className="admin-muted">
            Hadiah masuk ke pelanggan lewat nomor HP pesanan. Tamu yang menang tanpa nomor HP diminta mengisinya untuk klaim; sampai itu hadiahnya
            tercatat belum diklaim.
          </p>
          {storeScope && (
            <p className="admin-muted">
              Akun Anda hanya mengelola cabang tertentu. Kartu gosok diatur untuk semua cabang, jadi hanya bisa dilihat. Yang tampil hanya kartu yang
              berjalan di cabang Anda.
            </p>
          )}
        </div>
      </header>

      {canWrite && (
        <details className="crm-details crm-new crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          <summary>+ Kartu baru</summary>
          <div className="crm-details-body">
            <CampaignForm slug={slug} campaign={null} stores={stores} dishes={menu.dishes} vouchers={vouchers} disabled={false} stamps={loyalty.mode === "stamps"} />
          </div>
        </details>
      )}

      {campaigns.length === 0 ? (
        <EmptyCard
          title="Belum ada kartu gosok atau hadiah"
          invite="Buat kartu gosok atau hadiah langsung untuk pesanan dengan minimal belanja atau menu tertentu."
          canAct={canWrite}
          className="crm-rise"
        />
      ) : (
        campaigns.map((c, i) => {
          const voucher = c.voucherProgramId ? (voucherById.get(c.voucherProgramId) ?? null) : null;
          const blocker = prizeBlocker(c, voucher, loyalty, now);
          const state = STATE[winCampaignState(c, blocker, now)];
          const condition =
            c.conditionType === "min_spend" ? `Belanja min. ${formatIdr(c.minSpend)}` : `Pesan ${dishName.get(c.conditionDishId!) ?? "menu yang tidak aktif lagi"}`;
          const prize = c.prizeType === "points" ? `${formatNumber(c.prizePoints!)} poin` : `Voucher ${voucher?.name ?? "yang tidak ditemukan"}`;
          const where = c.storeIds ? c.storeIds.map((id) => storeNames.get(id) ?? "cabang dihapus").join(", ") : "Semua cabang";
          return (
            <details key={c.id} className="crm-details crm-rise" style={{ "--i": i + 2 } as CSSProperties}>
              <summary>
                <span className="crm-summary-main">
                  <strong>{c.name}</strong>
                  <span className="crm-summary-meta">
                    <span>{KIND_LABEL[c.kind]}</span>
                    <span>{condition}</span>
                    <span>{prize}</span>
                    <span>Peluang {bpToPercentText(c.winChanceBp)}%</span>
                    <span>
                      {formatDate(c.startsAt)} s.d. {formatDate(c.endsAt)}
                    </span>
                    <span>{where}</span>
                  </span>
                </span>
                <span className="crm-summary-meta">
                  <span>
                    {formatNumber(c.prizesWon)} dari {formatNumber(c.quotaTotal)} hadiah · {formatNumber(c.draws)} pesanan ikut
                  </span>
                  {c.unclaimed > 0 && (
                    <span className="crm-status" data-tone="warn">
                      {formatNumber(c.unclaimed)} belum diklaim
                    </span>
                  )}
                  <span className="crm-status" data-tone={state.tone} title={blocker ?? undefined}>
                    {state.label}
                  </span>
                </span>
              </summary>
              <div className="crm-details-body">
                {blocker && <p className="crm-hint">{blocker} Tamu tidak melihat kartu ini sampai hadiahnya bisa diberikan.</p>}
                <CampaignForm
                  slug={slug}
                  campaign={c}
                  stores={stores}
                  dishes={menu.dishes}
                  vouchers={voucher && !vouchers.some((v) => v.id === voucher.id) ? [...vouchers, voucher] : vouchers}
                  disabled={!canWrite}
                  stamps={loyalty.mode === "stamps"}
                />
              </div>
            </details>
          );
        })
      )}
    </>
  );
}
