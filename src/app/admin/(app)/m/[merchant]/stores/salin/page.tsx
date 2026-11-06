import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { StoreCopyPush } from "@/components/admin/StoreCopyPush";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { isUuid } from "@/server/menu/validation";
import { listStores } from "@/server/stores/config";
import { COPY_GROUPS, COPY_GROUP_INFO, MENU_SHARED, NEVER_COPIED, TARGETS_PER_CALL, copyGroupBlocked, listCopyHistory } from "@/server/stores/duplicate";
import { previewPushAction, pushCopyAction, undoCopyAction } from "./actions";
import "@/app/admin/cabang.css";

export const metadata = { title: "Salin ke cabang · Servana Studio" };

/** "Salin ke cabang lain" (ADR-059): push one store's setup to many, and the history to undo it. */
export default async function StoreCopyPage({ params, searchParams }: { params: Promise<{ merchant: string }>; searchParams: Promise<{ dari?: string | string[] }> }) {
  const { merchant: slug } = await params;
  const { dari } = await searchParams;
  const { access } = await requireMerchant(slug);
  const db = getDb();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const back = <Link href={`/admin/m/${slug}/stores`}>Kembali ke daftar cabang</Link>;
  if (!hasPermission(access, "store.write")) {
    return <p className="admin-error">Akun Anda tidak punya izin menyalin pengaturan cabang. {back}</p>;
  }
  // Only stores this staff member manages: limited staff copy from and into their own stores only.
  const [stores, history] = await Promise.all([listStores(db, access.merchantId, access.membershipId), listCopyHistory(db, actor)]);
  const wanted = typeof dari === "string" && isUuid(dari) ? dari : null;
  const source = stores.find((s) => s.id === wanted) ?? stores[0];
  const targets = stores.filter((s) => s.id !== source?.id);
  const can = (code: string) => hasPermission(access, code);
  // Each entry reads in its target branch's zone, so the clock does not change with the "Dari" branch.
  const whenIn = (at: Date, timeZone: string) =>
    new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);

  return (
    <div className="cabang-new">
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={`/admin/m/${slug}/stores`}>Cabang</Link>
        {source && (
          <>
            {" / "}
            <Link href={`/admin/m/${slug}/stores/${source.id}`}>{source.name}</Link>
          </>
        )}{" "}
        / <span>Salin ke cabang</span>
      </nav>

      {!source || !targets.length ? (
        <p className="admin-muted">Perlu minimal dua cabang yang Anda kelola untuk menyalin pengaturan. {back}</p>
      ) : (
        <StoreCopyPush
          key={source.id}
          source={{ id: source.id, name: source.name }}
          sources={stores.map((s) => ({ id: s.id, name: s.name }))}
          targets={targets.map((s) => ({ id: s.id, name: s.name, code: s.code }))}
          groups={COPY_GROUPS.map((id) => ({ id, label: COPY_GROUP_INFO[id].label, help: COPY_GROUP_INFO[id].help, blocked: copyGroupBlocked(id, can) }))}
          neverCopied={NEVER_COPIED}
          menuShared={MENU_SHARED}
          perCall={TARGETS_PER_CALL}
          sourceHrefBase={`/admin/m/${slug}/stores/salin?dari=`}
          doneHref={`/admin/m/${slug}/stores`}
          previewAction={previewPushAction.bind(null, slug)}
          copyAction={pushCopyAction.bind(null, slug)}
          undoAction={undoCopyAction.bind(null, slug)}
        />
      )}

      <section className="cabang-history" aria-labelledby="judul-riwayat">
        <h2 id="judul-riwayat">Riwayat penyalinan</h2>
        {!history.length ? (
          <p className="admin-muted">Belum ada penyalinan.</p>
        ) : (
          <ul className="cabang-push-list">
            {history.map((entry) => (
              <li key={entry.id} className="cabang-history-item">
                <div>
                  <strong>
                    {entry.source} ke {entry.target}
                  </strong>
                  <small>
                    {whenIn(entry.at, entry.timeZone)}
                    {entry.by ? ` · oleh ${entry.by}` : ""}
                  </small>
                  <small>
                    {entry.changes.map((c) => c.label).join(", ")}
                    {entry.changes.some((c) => c.kept.length) ? ` · ${entry.changes.reduce((n, c) => n + c.kept.length, 0)} dipertahankan` : ""}
                  </small>
                  {entry.undoneAt && <small>Dibatalkan {whenIn(entry.undoneAt, entry.timeZone)}</small>}
                </div>
                {entry.latest && (
                  <ActionForm
                    action={undoCopyAction.bind(null, slug)}
                    confirm={`Kembalikan ${entry.target} seperti sebelum disalin dari ${entry.source}?`}
                    aria-label={`Batalkan penyalinan ke ${entry.target}`}
                  >
                    <input type="hidden" name="copyId" value={entry.id} />
                    <SubmitButton variant="quiet">Batalkan penyalinan</SubmitButton>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
