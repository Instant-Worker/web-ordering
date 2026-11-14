import Link from "next/link";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { ACTIVITY_PAGE_SIZE, FINANCE_ACTIONS, listPlatformActivity } from "@/server/platform/audit";
import { formatDateTime } from "../format";

export const metadata = { title: "Aktivitas · Konsol platform" };

/** A short, safe summary of an entry's detail: names and statuses, never tokens. */
/** `seeRate` is false for a role that may not read commission terms (ADR-114): admin sees that a rate changed, not the number or the commission amount. */
function describe(detail: Record<string, unknown> | null, seeRate: boolean): string | null {
  if (!detail) return null;
  const parts: string[] = [];
  if (typeof detail.from === "string" && typeof detail.to === "string") parts.push(`${detail.from} → ${detail.to}`);
  if (typeof detail.reason === "string" && detail.reason) parts.push(`alasan: ${detail.reason}`);
  if (typeof detail.email === "string") parts.push(detail.email);
  if (typeof detail.owner_email === "string") parts.push(`pemilik ${detail.owner_email}`);
  if (typeof detail.name === "string" && typeof detail.code === "string") parts.push(`${detail.name} (${detail.code})`);
  if (typeof detail.active === "boolean") parts.push(detail.active ? "diaktifkan" : "dinonaktifkan");
  if (seeRate && typeof detail.rateBps === "number") parts.push(`tarif ${detail.rateBps / 100}%`);
  if (detail.selfDecided === true) parts.push("diputuskan satu orang");
  if (typeof detail.effectiveFrom === "string") parts.push(`mulai ${detail.effectiveFrom}`);
  if (seeRate && typeof detail.month === "string" && typeof detail.commission === "number") parts.push(`${detail.month}: komisi Rp${detail.commission.toLocaleString("id-ID")}`);
  if (typeof detail.key === "string" && (seeRate || !detail.key.startsWith("commission_"))) parts.push(`${detail.key}: ${String(detail.from ?? "bawaan")} → ${String(detail.to ?? "bawaan")}`);
  if (typeof detail.sessions === "number") parts.push(`${detail.sessions} sesi ditutup`);
  return parts.length ? parts.join(" · ") : null;
}

export default async function PlatformActivityPage({ searchParams }: { searchParams: Promise<{ merchant?: string; before?: string; kind?: string }> }) {
  const admin = await requirePlatformPermission("platform.activity.read");
  const seeRate = hasPlatformPermission(admin.platformRole, "platform.finance.read");
  const params = await searchParams;
  const db = getDb();
  const merchant = params.merchant
    ? await db.selectFrom("merchants").select(["id", "name", "slug"]).where("slug", "=", params.merchant.slice(0, 60)).executeTakeFirst()
    : undefined;
  const financeOnly = params.kind === "finance";
  const items = await listPlatformActivity(db, { merchantId: merchant?.id, before: params.before, actions: financeOnly ? FINANCE_ACTIONS : undefined });
  const nextBefore = items.length === ACTIVITY_PAGE_SIZE ? items[items.length - 1].id : null;
  const query = [merchant ? `merchant=${encodeURIComponent(merchant.slug)}` : "", financeOnly ? "kind=finance" : ""].filter(Boolean).join("&");
  const base = query ? `/admin/platform/activity?${query}` : "/admin/platform/activity";

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>{merchant ? `Aktivitas di ${merchant.name}` : "Aktivitas admin platform"}</h1>
        <p>Setiap perubahan dari konsol ini tercatat: siapa, kapan, dan di merchant mana.</p>
        <Link href={financeOnly ? (merchant ? `/admin/platform/activity?merchant=${encodeURIComponent(merchant.slug)}` : "/admin/platform/activity") : `${base}${query ? "&" : "?"}kind=finance`} className="platform-link">
          {financeOnly ? "Semua aktivitas" : "Hanya keuangan"}
        </Link>
        {merchant && (
          <Link href="/admin/platform/activity" className="platform-link">
            Semua merchant
          </Link>
        )}
      </header>
      {items.length === 0 ? (
        <p className="studio-empty">Belum ada aktivitas.</p>
      ) : (
        <ol className="platform-activity platform-activity-full">
          {items.map((item) => {
            const summary = describe(item.detail, seeRate);
            return (
              <li key={item.id}>
                <time dateTime={item.createdAt.toISOString()}>{formatDateTime(item.createdAt)}</time>
                <span>
                  <strong>{item.label}</strong>
                  {item.merchantName && item.merchantSlug && (
                    <>
                      {" "}
                      di <Link href={`/admin/platform/merchants/${item.merchantSlug}`}>{item.merchantName}</Link>
                    </>
                  )}
                  {item.storeName && <> · {item.storeName}</>}
                  {item.targetName && (
                    <>
                      {" "}
                      untuk {item.targetName} ({item.targetEmail})
                    </>
                  )}
                </span>
                <span className="admin-muted">
                  oleh {item.actorName ?? "skrip"}
                  {summary && ` · ${summary}`}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <nav className="platform-pager" aria-label="Halaman aktivitas">
        {params.before && (
          <Link href={base} className="admin-button admin-button-quiet">
            Terbaru
          </Link>
        )}
        {nextBefore && (
          <Link href={`${base}${query ? "&" : "?"}before=${nextBefore}`} className="admin-button admin-button-quiet">
            Lebih lama
          </Link>
        )}
      </nav>
    </>
  );
}
