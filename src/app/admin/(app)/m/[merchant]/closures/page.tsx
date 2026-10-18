import Link from "next/link";
import { CalendarX, PauseCircle } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listClosures, type ClosureEntry } from "@/server/stores/closures";
import { pauseAction, removeClosureAction } from "../stores/actions";

export const metadata = { title: "Tutup sementara · Servana Studio" };

const FILTERS = [
  { key: "semua", label: "Semua" },
  { key: "dijeda", label: "Dijeda" },
  { key: "terjadwal", label: "Tutup terjadwal" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];

const EMPTY: Record<Filter, string> = {
  semua: "Semua cabang menerima pesanan. Tidak ada jeda atau tanggal tutup yang akan datang.",
  dijeda: "Tidak ada cabang yang sedang dijeda.",
  terjadwal: "Tidak ada tanggal tutup hari ini atau yang akan datang.",
};

function formatDate(date: string): string {
  return new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

function formatUntil(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone }).format(date);
}

function matches(entry: ClosureEntry, filter: Filter): boolean {
  if (filter === "dijeda") return entry.kind === "paused";
  if (filter === "terjadwal") return entry.kind === "closed";
  return true;
}

export default async function ClosuresPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ filter?: string }>;
}) {
  const [{ merchant: slug }, query] = await Promise.all([params, searchParams]);
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat cabang {access.merchantName}.</p>;
  }
  const filter: Filter = FILTERS.some((f) => f.key === query.filter) ? (query.filter as Filter) : "semua";
  const canWrite = hasPermission(access, "store.write");
  const entries = await listClosures(getDb(), access.merchantId, access.membershipId);
  const shown = entries.filter((entry) => matches(entry, filter));
  const base = `/admin/m/${slug}/closures`;
  const stores = `/admin/m/${slug}/stores`;

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Hari ini</p>
        <h1>Tutup sementara</h1>
        <p>
          Cabang yang sedang dijeda dan tanggal tutup mulai hari ini, di semua cabang yang Anda kelola. Pesan untuk tamu tampil di menu online
          selama cabang dijeda atau tutup. Jeda dan tanggal tutup baru diatur di halaman <Link href={stores}>tiap cabang</Link>.
        </p>
      </header>

      <nav className="studio-segments studio-scope" aria-label="Saring tutup sementara">
        {FILTERS.map((f) => (
          <Link key={f.key} href={f.key === "semua" ? base : `${base}?filter=${f.key}`} aria-current={filter === f.key ? "page" : undefined}>
            <span>
              {f.label} <small className="studio-closure-count">{entries.filter((entry) => matches(entry, f.key)).length}</small>
            </span>
          </Link>
        ))}
      </nav>

      {shown.length === 0 ? (
        <p className="studio-empty">{EMPTY[filter]}</p>
      ) : (
        <ul className="studio-list" aria-label="Daftar tutup sementara">
          {shown.map((entry) => {
            const Icon = entry.kind === "paused" ? PauseCircle : CalendarX;
            const when =
              entry.kind === "paused"
                ? entry.until
                  ? `Dijeda sampai ${formatUntil(entry.until, entry.timezone)}`
                  : "Dijeda sampai dibuka lagi"
                : formatDate(entry.date);
            const href = `${stores}/${entry.storeId}#${entry.kind === "paused" ? "jeda" : "tutup"}`;
            return (
              <li key={entry.kind === "paused" ? `p-${entry.storeId}` : `c-${entry.storeId}-${entry.date}`}>
                <span className="studio-closure-main">
                  <span className="studio-icon-tile" aria-hidden="true">
                    <Icon size={20} />
                  </span>
                  <span className="studio-closure-text">
                    <span className="studio-closure-head">
                      <Link href={href}>
                        <strong>{entry.storeName}</strong>
                      </Link>
                      {entry.kind === "paused" ? (
                        <span className="studio-chip" data-tone="warning">Dijeda</span>
                      ) : entry.isToday ? (
                        <span className="studio-chip" data-tone="warning">Tutup hari ini</span>
                      ) : (
                        <span className="studio-chip">Tutup terjadwal</span>
                      )}
                    </span>
                    <span>{when}</span>
                    {entry.message ? (
                      <span className="studio-closure-message">Pesan untuk tamu: “{entry.message}”</span>
                    ) : (
                      <span className="admin-muted">Tanpa pesan untuk tamu</span>
                    )}
                    {entry.kind === "closed" && entry.reason && <span className="admin-muted">Catatan staf: {entry.reason}</span>}
                  </span>
                </span>
                {canWrite &&
                  (entry.kind === "paused" ? (
                    <ActionForm action={pauseAction.bind(null, slug)} className="studio-inline-form" announceSaved={false}>
                      <input type="hidden" name="storeId" value={entry.storeId} />
                      <SubmitButton name="pause" value="resume" aria-label={`Buka sekarang: ${entry.storeName}`}>
                        Buka sekarang
                      </SubmitButton>
                    </ActionForm>
                  ) : (
                    <ActionForm action={removeClosureAction.bind(null, slug)} className="studio-inline-form" announceSaved={false}>
                      <input type="hidden" name="storeId" value={entry.storeId} />
                      <input type="hidden" name="date" value={entry.date} />
                      <SubmitButton variant="quiet" aria-label={`Hapus tanggal tutup ${entry.storeName}, ${formatDate(entry.date)}`}>
                        Hapus
                      </SubmitButton>
                    </ActionForm>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
