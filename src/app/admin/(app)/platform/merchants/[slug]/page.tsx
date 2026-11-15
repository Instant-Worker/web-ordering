import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink, History, MessageCircle, MonitorSmartphone, Plus, Store, UserPlus, Users } from "lucide-react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { InviteLinkForm } from "@/components/admin/InviteLink";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getQuotaStatus } from "@/server/order/wa/quota-status";
import { getWebQuotaStatus } from "@/server/robot/web-quota";
import { openQuotaRequest } from "@/server/robot/quota";
import { effectiveRateBps, formatRate, jakartaDate, listCommission } from "@/server/platform/commission";
import { listPlatformActivity } from "@/server/platform/audit";
import { MERCHANT_STATUSES, STORE_PLAN_LABEL, getPlatformMerchant } from "@/server/platform/merchants";
import { takeawayOrderUrl } from "@/server/stores/qr";
import { CHANNEL_NAMES } from "../../../m/[merchant]/stores/labels";
import {
  cancelCommissionAction,
  createStoreAction,
  decideCommissionAction,
  proposeCommissionAction,
  inviteOwnerAction,
  adjustWebAiQuotaAction,
  merchantStatusAction,
  renameMerchantAction,
  resetWaAiQuotaAction,
  storeActiveAction,
  agentSwitchAction,
  storePlanAction,
} from "../../actions";
import { MERCHANT_STATUS_LABEL, MERCHANT_STATUS_TONE, formatAgo, formatDate, formatDateTime } from "../../format";

const MEMBER_STATUS = { active: "Aktif", invited: "Diundang", disabled: "Nonaktif" } as const;

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return { title: `${slug} · Konsol platform` };
}

export default async function PlatformMerchantPage({ params }: { params: Promise<{ slug: string }> }) {
  const admin = await requirePlatformPermission("platform.merchants.read");
  // Support reads this page; the buttons that change things show only to roles whose server check would pass.
  const canManage = hasPlatformPermission(admin.platformRole, "platform.merchants.manage");
  const canSettings = hasPlatformPermission(admin.platformRole, "platform.settings.manage");
  // The rate is seen by owner and finance only (ADR-114).
  const canSeeRate = hasPlatformPermission(admin.platformRole, "platform.finance.read");
  const canPropose = hasPlatformPermission(admin.platformRole, "platform.finance.manage");
  const canDecide = hasPlatformPermission(admin.platformRole, "platform.finance.approve");
  const { slug } = await params;
  const db = getDb();
  const merchant = await getPlatformMerchant(db, slug);
  if (!merchant) notFound();
  const activity = await listPlatformActivity(db, { merchantId: merchant.id, limit: 8 });
  const [quota, quotaRequest, webQuota, webRequest] = await Promise.all([
    getQuotaStatus(db, merchant.id),
    openQuotaRequest(db, merchant.id),
    getWebQuotaStatus(db, merchant.id),
    openQuotaRequest(db, merchant.id, "web"),
  ]);
  const today = jakartaDate(new Date());
  const [rate, agreements] = canSeeRate ? await Promise.all([effectiveRateBps(db, merchant.id, today), listCommission(db, merchant.id)]) : [null, []];
  const studio = `/admin/m/${merchant.slug}`;
  const stopping = merchant.status === "active";

  return (
    <>
      <Link href="/admin/platform/merchants" className="platform-back">
        <ArrowLeft size={16} aria-hidden="true" /> Semua merchant
      </Link>
      <header className="studio-page-head platform-merchant-title">
        <p className="studio-eyebrow">Merchant · /{merchant.slug}</p>
        <h1>
          {merchant.name}{" "}
          <span className="studio-chip studio-chip-lg" data-tone={MERCHANT_STATUS_TONE[merchant.status]}>
            {MERCHANT_STATUS_LABEL[merchant.status]}
          </span>
        </h1>
        <p>
          Bergabung {formatDate(merchant.createdAt)}.{" "}
          {merchant.status !== "active" &&
            "Staf merchant ini tidak bisa masuk ke Studio dan Counter, dan tamu tidak bisa memesan. Anda tetap bisa membukanya."}
        </p>
        <div className="platform-actions">
          <Link href={studio} className="admin-button">
            <ExternalLink size={16} aria-hidden="true" /> Masuk ke Studio
          </Link>
          <Link href={`${studio}/staff`} className="admin-button admin-button-quiet">
            <Users size={16} aria-hidden="true" /> Staf dan peran
          </Link>
          <Link href={`/admin/platform/merchants/${merchant.slug}/whatsapp`} className="admin-button admin-button-quiet">
            <MessageCircle size={16} aria-hidden="true" /> Penyiapan WhatsApp
          </Link>
          <a href={`/order/${encodeURIComponent(merchant.slug)}`} className="admin-button admin-button-quiet" target="_blank" rel="noreferrer">
            <ExternalLink size={16} aria-hidden="true" /> Halaman tamu
          </a>
        </div>
      </header>

      {merchant.statusReason && (
        <p className="studio-callout">
          Alasan {merchant.status === "suspended" ? "ditangguhkan" : "ditutup"}: {merchant.statusReason}
          {merchant.statusChangedAt && ` (${formatDateTime(merchant.statusChangedAt)})`}
        </p>
      )}

      <section className="studio-section" aria-labelledby="agent-title">
        <header>
          <div>
            <h2 id="agent-title">Asisten (agent)</h2>
            <p>
              Saklar pusat. Asisten berjalan bila saklar ini dan saklar merchant di Studio sama-sama aktif, dan merchant punya toko Emas.
              Saklar merchant: {merchant.agentStudioEnabled ? "aktif" : "nonaktif"}.
            </p>
          </div>
        </header>
        <p className="studio-card-meta">
          <span className="studio-chip" data-tone={merchant.agentAdminEnabled ? "success" : "warning"}>
            {merchant.agentAdminEnabled ? "Aktif dari pusat" : "Dimatikan dari pusat"}
          </span>
        </p>
        {canManage && (
          <ActionForm
            action={agentSwitchAction.bind(null, merchant.id, !merchant.agentAdminEnabled)}
            confirm={merchant.agentAdminEnabled ? `Matikan asisten untuk ${merchant.name}? Staf tidak bisa menyalakannya lagi dari Studio.` : undefined}
            announceSaved={false}
            className="platform-inline-form"
          >
            <SubmitButton variant={merchant.agentAdminEnabled ? "danger" : "primary"}>{merchant.agentAdminEnabled ? "Matikan dari pusat" : "Nyalakan dari pusat"}</SubmitButton>
          </ActionForm>
        )}
      </section>

      <section className="studio-section" aria-labelledby="stores-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Store size={20} />
          </span>
          <div>
            <h2 id="stores-title">Toko</h2>
            <p>Buka toko di Studio untuk mengatur cara pesan, jam buka, meja, perangkat Counter dan pengaturannya.</p>
          </div>
        </header>
        <ul className="platform-stores">
          {merchant.stores.map((store) => (
            <li key={store.id} className="studio-card" data-inactive={!store.isActive}>
              <div className="studio-card-top">
                <h3>{store.name}</h3>
                <span className="studio-chip" data-tone={store.plan === "emas" ? "primary" : undefined}>
                  {STORE_PLAN_LABEL[store.plan]}
                </span>
                {!store.isActive ? (
                  <span className="studio-chip">Nonaktif</span>
                ) : store.isPaused ? (
                  <span className="studio-chip" data-tone="warning">
                    Dijeda
                  </span>
                ) : (
                  <span className="studio-chip" data-tone="success">
                    Aktif
                  </span>
                )}
              </div>
              <p className="studio-card-meta">
                <span>Kode {store.code}</span>
                {store.address && <span>{store.address}</span>}
              </p>
              <p className="studio-card-meta">
                {store.channels.length
                  ? store.channels.map((channel) => (
                      <span key={channel} className="studio-chip" data-tone="primary">
                        {CHANNEL_NAMES[channel] ?? channel}
                      </span>
                    ))
                  : "Belum ada cara pesan aktif"}
              </p>
              <p className="studio-card-meta">
                <span>{store.tableCount} meja</span>
                <span>{store.deviceCount} perangkat</span>
                <span>{store.orders7d} pesanan 7 hari</span>
              </p>
              <div className="platform-actions">
                <Link href={`${studio}/stores/${store.id}`} className="admin-button admin-button-quiet">
                  <ExternalLink size={16} aria-hidden="true" /> Buka toko
                </Link>
                <Link href={`${studio}/stores/${store.id}/devices`} className="admin-button admin-button-quiet">
                  <MonitorSmartphone size={16} aria-hidden="true" /> Perangkat Counter
                </Link>
                {store.isActive && store.channels.includes("takeaway") && (
                  <a
                    href={takeawayOrderUrl("", merchant.slug, store.code)}
                    className="admin-button admin-button-quiet"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Pesan bawa pulang
                  </a>
                )}
{canManage && (
                <ActionForm
                  action={storePlanAction.bind(null, merchant.id, store.id, store.plan === "emas" ? "silver" : "emas")}
                  confirm={store.plan === "emas" ? `Turunkan ${store.name} ke Silver? Asisten (agent) berhenti untuk merchant ini kalau tidak ada toko Emas lain.` : undefined}
                  announceSaved={false}
                  className="platform-inline-form"
                >
                  <SubmitButton variant={store.plan === "emas" ? "danger" : "primary"}>{store.plan === "emas" ? "Turunkan ke Silver" : "Jadikan Emas"}</SubmitButton>
                </ActionForm>
)}
{canManage && (
                <ActionForm
                  action={storeActiveAction.bind(null, merchant.id, store.id, !store.isActive)}
                  confirm={store.isActive ? `Nonaktifkan ${store.name}? Tamu dan Counter di toko ini berhenti menerima pesanan.` : undefined}
                  announceSaved={false}
                  className="platform-inline-form"
                >
                  <SubmitButton variant={store.isActive ? "danger" : "primary"}>{store.isActive ? "Nonaktifkan" : "Aktifkan"}</SubmitButton>
                </ActionForm>

)}              </div>
            </li>
          ))}
        </ul>

{canManage && (
        <details className="studio-add-sheet platform-add">
          <summary className="admin-button admin-button-quiet">
            <Plus size={16} aria-hidden="true" /> Tambah toko
          </summary>
          <ActionForm action={createStoreAction.bind(null, merchant.id)} className="admin-form studio-form-grid" resetOnSave>
            <label>
              Nama toko
              <input name="name" required maxLength={120} />
            </label>
            <label>
              Kode toko
              <input name="code" required maxLength={32} pattern="[A-Za-z0-9_\-]{1,32}" style={{ textTransform: "uppercase" }} />
              <small className="admin-muted">Dipakai di link bawa pulang dan laporan.</small>
            </label>
            <label>
              Alamat
              <input name="address" maxLength={300} />
            </label>
            <label>
              Telepon
              <input name="phone" type="tel" inputMode="tel" maxLength={20} />
            </label>
            <input type="hidden" name="timezone" value="Asia/Jakarta" />
            <div className="studio-form-actions">
              <SubmitButton>Tambah toko</SubmitButton>
            </div>
          </ActionForm>
        </details>

)}      </section>

      <section className="studio-section" aria-labelledby="people-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <UserPlus size={20} />
          </span>
          <div>
            <h2 id="people-title">Pemilik dan staf</h2>
            <p>Undang pemilik baru di sini. Staf lain diatur pemilik di Studio, menu Staf.</p>
          </div>
        </header>
        {merchant.members.length === 0 ? (
          <p className="studio-empty">Belum ada yang bergabung. Kirim link pemilik di bawah.</p>
        ) : (
          <ul className="platform-people">
            {merchant.members.map((member) => (
              <li key={member.userId}>
                <span>
                  <strong>{member.fullName}</strong>
                  <span className="admin-muted">{member.email}</span>
                </span>
                <span className="studio-chip" data-tone={member.isOwner ? "primary" : undefined}>
                  {member.roleName}
                </span>
                <span className="studio-chip" data-tone={member.status === "active" && !member.userDisabled ? "success" : "warning"}>
                  {member.userDisabled ? "Akun nonaktif" : MEMBER_STATUS[member.status]}
                </span>
                <Link href={`/admin/platform/people?q=${encodeURIComponent(member.email)}`} className="platform-link">
                  Akun
                </Link>
              </li>
            ))}
          </ul>
        )}
        {merchant.openInvites.length > 0 && (
          <>
            <h3 className="studio-subhead platform-subhead">Undangan yang belum diterima</h3>
            <ul className="platform-people">
              {merchant.openInvites.map((invite) => (
                <li key={invite.id}>
                  <span>
                    <strong>{invite.email}</strong>
                    <span className="admin-muted">
                      {invite.expired ? "Kedaluwarsa" : "Berlaku sampai"} {formatDateTime(invite.expiresAt)}
                    </span>
                  </span>
                  <span className="studio-chip">{invite.roleName}</span>
                </li>
              ))}
            </ul>
          </>
        )}
{canManage && (
        <InviteLinkForm
          action={inviteOwnerAction.bind(null, merchant.id)}
          submitLabel="Buat link pemilik"
          merchantName={merchant.name}
          kind="owner"
          variant="quiet"
          resetOnSave
          aria-label="Undang pemilik"
        >
          <div className="studio-form-grid">
            <label>
              Email pemilik
              <input name="email" type="email" required maxLength={320} autoComplete="off" />
            </label>
            <label>
              Nama (opsional)
              <input name="fullName" maxLength={120} autoComplete="off" />
            </label>
          </div>
        </InviteLinkForm>

)}      </section>

      {rate && (
        <section className="studio-section" aria-labelledby="commission-title">
          <header>
            <div>
              <h2 id="commission-title">Komisi</h2>
              <p>
                Berlaku sekarang: <strong>{formatRate(rate.rateBps)}</strong> {rate.agreed ? "(perjanjian)" : "(tarif standar platform)"}. Dihitung dari pembayaran online yang berhasil dan hanya ditagih ke toko; tamu tidak
                melihatnya. Satu orang mengusulkan, orang lain menyetujui (owner boleh menyetujui usulannya sendiri, dan itu dicatat); tarif baru berlaku mulai tanggal yang dipilih, tidak mundur.
              </p>
            </div>
          </header>
          <ul className="platform-people">
            {agreements.map((agreement) => (
              <li key={agreement.id}>
                <span>
                  <strong>
                    {formatRate(agreement.rate_bps)} · mulai {formatDate(new Date(`${agreement.effective_from}T00:00:00+07:00`))}
                  </strong>
                  <span className="admin-muted">
                    Diusulkan {agreement.proposed_name} {formatDateTime(agreement.proposed_at)}
                    {agreement.decided_name && agreement.status !== "cancelled" ? ` · diputuskan ${agreement.decided_name}` : ""}
                    {agreement.note ? ` · ${agreement.note}` : ""}
                    {agreement.decision_note ? ` · ${agreement.decision_note}` : ""}
                  </span>
                </span>
                <span className="studio-chip" data-tone={agreement.status === "proposed" ? "warning" : undefined}>
                  {{ proposed: "Menunggu persetujuan", approved: "Disetujui", rejected: "Ditolak", cancelled: "Ditarik" }[agreement.status]}
                </span>
                {agreement.status === "proposed" && canDecide && (agreement.proposed_by !== admin.userId || admin.platformRole === "owner") && (
                  <ActionForm action={decideCommissionAction.bind(null, agreement.id)} className="platform-inline-form">
                    <label>
                      <span className="admin-visually-hidden">Catatan keputusan</span>
                      <input name="decisionNote" placeholder={agreement.proposed_by === admin.userId ? "Catatan (opsional). Keputusan ini dicatat «satu orang»." : "Catatan (opsional)"} maxLength={500} />
                    </label>
                    <SubmitButton name="intent" value="approve">Setujui</SubmitButton>
                    <SubmitButton name="intent" value="reject" variant="quiet">Tolak</SubmitButton>
                  </ActionForm>
                )}
                {agreement.status === "proposed" && canPropose && agreement.proposed_by === admin.userId && (
                  <ActionForm action={cancelCommissionAction.bind(null, agreement.id)} announceSaved={false} className="platform-inline-form">
                    <SubmitButton variant="quiet">Tarik usulan</SubmitButton>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
          {canPropose && (
            <ActionForm action={proposeCommissionAction.bind(null, merchant.id)} className="admin-form platform-stack" confirmIf={{ field: "rate", pattern: "^0+([.,]0*)?$", message: "Tarif 0% berarti merchant ini tidak ditagih komisi sama sekali. Tetap usulkan?" }}>
              <ActionField name="rate" label="Tarif usulan (%)" hint="Misalnya 2 atau 1,5. Tidak boleh melebihi batas atas di Konfigurasi." inputMode="decimal" autoComplete="off" required />
              <ActionField name="effectiveFrom" label="Berlaku mulai" hint="Hari ini atau sesudahnya." type="date" min={today} defaultValue={today} required />
              <ActionField name="note" label="Catatan perjanjian (opsional)" hint="Misalnya kesepakatan atau nomor dokumen." maxLength={500} autoComplete="off" />
              <SubmitButton>Usulkan tarif</SubmitButton>
            </ActionForm>
          )}
        </section>
      )}

      {canSettings && (
        <>
      <section className="studio-section" aria-labelledby="quota-title">
        <header>
          <div>
            <h2 id="quota-title">Kuota balasan AI order WhatsApp</h2>
            <p>
              Terpakai {quota.used.toLocaleString("id-ID")} dari {quota.quota.toLocaleString("id-ID")} bulan ini ({quota.percent}%). Reset mengosongkan pemakaian bulan ini dan
              membuka lagi pemberitahuan 80%. Tercatat di Aktivitas.
            </p>
            {quotaRequest && (
              <p role="status">
                <strong>Merchant meminta tambah kuota</strong> ({quotaRequest.toLocaleDateString("id-ID", { day: "numeric", month: "long", timeZone: "Asia/Jakarta" })}). Isi kuota baru di bawah, permintaan ditutup saat reset.
              </p>
            )}
          </div>
        </header>
        <ActionForm
          action={resetWaAiQuotaAction.bind(null, merchant.id)}
          confirm={`Reset kuota balasan AI ${merchant.name}? Pemakaian bulan ini kembali ke nol.`}
          className="admin-form platform-stack"
        >
          <ActionField name="quota" label="Kuota baru (opsional)" hint="Kosongkan untuk memakai kuota sekarang." inputMode="numeric" autoComplete="off" />
          <SubmitButton variant="danger">Reset kuota</SubmitButton>
        </ActionForm>
      </section>

      <section className="studio-section" aria-labelledby="web-quota-title">
        <header>
          <div>
            <h2 id="web-quota-title">Kuota balasan AI chat web</h2>
            <p>
              Terpakai {webQuota.used.toLocaleString("id-ID")} dari {webQuota.quota.toLocaleString("id-ID")} bulan ini ({webQuota.percent}%). Kolam ini terpisah dari
              WhatsApp. Naikkan kuota, kosongkan pemakaian, atau keduanya; alasannya tercatat di Aktivitas.
            </p>
            {webRequest && (
              <p role="status">
                <strong>Merchant meminta tambah kuota web</strong> ({webRequest.toLocaleDateString("id-ID", { day: "numeric", month: "long", timeZone: "Asia/Jakarta" })}).
                Permintaan ditutup saat kuota diubah di bawah.
              </p>
            )}
          </div>
        </header>
        <ActionForm
          action={adjustWebAiQuotaAction.bind(null, merchant.id)}
          confirm={`Ubah kuota balasan AI chat web ${merchant.name}?`}
          className="admin-form platform-stack"
        >
          <ActionField name="quota" label="Kuota baru (opsional)" hint="Kosongkan untuk memakai kuota sekarang." inputMode="numeric" autoComplete="off" />
          <label>
            <input type="checkbox" name="resetUsed" /> Kosongkan pemakaian bulan ini (kolam dan semua cabang)
          </label>
          <ActionField name="reason" label="Alasan" hint="Wajib. Dibaca tim lain di Aktivitas." autoComplete="off" maxLength={500} required />
          <SubmitButton variant="danger">Simpan kuota web</SubmitButton>
        </ActionForm>
      </section>
        </>
      )}

      {canManage && (
      <section className="studio-section" aria-labelledby="status-title">
        <header>
          <div>
            <h2 id="status-title">Nama dan status</h2>
            <p>
              Menangguhkan atau menutup merchant menghentikan akses stafnya ke Studio dan Counter serta pesanan tamu. Data tetap ada dan
              merchant bisa diaktifkan lagi kapan saja.
            </p>
          </div>
        </header>
        <div className="platform-two">
          <ActionForm action={renameMerchantAction.bind(null, merchant.id)} className="admin-form platform-stack">
            <label>
              Nama merchant
              <input name="name" required maxLength={120} defaultValue={merchant.name} />
            </label>
            <small className="admin-muted">Alamat link /{merchant.slug} tidak berubah, supaya QR yang sudah dicetak tetap bekerja.</small>
            <div className="studio-form-actions">
              <SubmitButton variant="quiet">Simpan nama</SubmitButton>
            </div>
          </ActionForm>
          <ActionForm
            action={merchantStatusAction.bind(null, merchant.id)}
            className="admin-form platform-stack"
            confirm={stopping ? `Hentikan ${merchant.name}? Stafnya langsung keluar dari Counter dan tamu tidak bisa memesan.` : undefined}
          >
            <label>
              Status
              <select name="status" defaultValue={merchant.status}>
                {MERCHANT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {MERCHANT_STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Alasan (wajib jika ditangguhkan atau ditutup)
              <input name="reason" maxLength={300} defaultValue={merchant.statusReason ?? ""} />
            </label>
            <div className="studio-form-actions">
              <SubmitButton variant={stopping ? "danger" : "primary"}>Simpan status</SubmitButton>
            </div>
          </ActionForm>
        </div>
      </section>
      )}

      <section className="studio-section" aria-labelledby="activity-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <History size={20} />
          </span>
          <div>
            <h2 id="activity-title">Aktivitas admin platform</h2>
            <p>Perubahan di dalam Studio merchant juga tercatat di riwayat pengaturan merchant ini.</p>
          </div>
        </header>
        {activity.length === 0 ? (
          <p className="studio-empty">Belum ada aktivitas admin platform di merchant ini.</p>
        ) : (
          <ol className="platform-activity">
            {activity.map((item) => (
              <li key={item.id}>
                <span>
                  <strong>{item.label}</strong>
                  {item.storeName && ` · ${item.storeName}`}
                </span>
                <span className="admin-muted">
                  {item.actorName ?? "Skrip"} · <time dateTime={item.createdAt.toISOString()}>{formatAgo(item.createdAt)}</time>
                </span>
              </li>
            ))}
          </ol>
        )}
        <Link href={`/admin/platform/activity?merchant=${encodeURIComponent(merchant.slug)}`} className="platform-link">
          Lihat semua aktivitas
        </Link>
      </section>
    </>
  );
}
