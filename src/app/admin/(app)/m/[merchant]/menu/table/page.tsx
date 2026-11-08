import Link from "next/link";
import { BulkMenuTable } from "@/components/admin/BulkMenuTable";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listMenuTable } from "@/server/menu/bulk/table";
import { listAiSuggestions } from "@/server/menu/bulk/suggestions";
import { listBulkBatches } from "@/server/menu/bulk/undo";
import type { Actor } from "@/server/menu/service";
import "./bulk-menu.css";

export const metadata = { title: "Edit menu massal · Servana Studio" };

/** «Edit menu massal» (ORD2-09): the whole menu as a table, edited in place and reviewed before anything is saved. */
export default async function MenuTablePage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const context = await requireMerchant(slug);
  const { access } = context;
  const menuHref = `/admin/m/${slug}/menu`;
  const may = ["menu.write", "menu.price", "menu.availability"].some((p) => hasPermission(access, p));

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> / <Link href={menuHref}>Menu {access.merchantName}</Link> / <span>Edit massal</span>
      </nav>
      <h1>Edit menu massal</h1>
      {!may ? (
        <p className="admin-error">Akun Anda tidak punya izin mengubah menu.</p>
      ) : (
        <Loaded slug={slug} actor={{ merchantId: access.merchantId, membershipId: access.membershipId }} permissions={access.permissions} canUndo={hasPermission(access, "menu.write")} />
      )}
    </>
  );
}

async function Loaded({ slug, actor, permissions, canUndo }: { slug: string; actor: Actor; permissions: ReadonlySet<string>; canUndo: boolean }) {
  const db = getDb();
  const [table, history, suggestions] = await Promise.all([listMenuTable(db, actor, { permissions }), listBulkBatches(db, actor, { limit: 20 }), listAiSuggestions(db, actor)]);
  return <BulkMenuTable slug={slug} table={table} batches={history.entries} suggestions={suggestions} canUndo={canUndo} />;
}
