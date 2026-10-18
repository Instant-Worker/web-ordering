"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState, useSyncExternalStore } from "react";
import { CloudOff } from "lucide-react";
import { dismissLeaveFailure, failuresFor, leaveFailures, subscribeLeaveFailures, type LeaveFailure } from "./leave-saves";

const none: LeaveFailure[] = [];

/**
 * On whatever Studio page staff went to: an edit that did not save after they left a form that saves
 * itself (#257). Says which form and why. "Simpan lagi" sends the same values again, so nothing has
 * to be retyped; "Buka editor" goes back to the saved values. Inside a merchant's pages only that
 * merchant's notices show; on other Studio pages (the platform console) all of them do.
 */
export function LeaveSaveNotice() {
  const all = useSyncExternalStore(subscribeLeaveFailures, leaveFailures, () => none);
  const path = usePathname() ?? "";
  const failures = useMemo(() => failuresFor(all, path), [all, path]);
  const [retrying, setRetrying] = useState<number | null>(null);
  if (failures.length === 0) return null;
  return (
    <div className="studio-leave-notices">
      {failures.map((failure) => (
        <div key={failure.id} className="studio-save-status" data-state="error" role="alert">
          <p>
            <CloudOff size={16} aria-hidden="true" /> Perubahan terakhir di {failure.what} belum tersimpan: {failure.message}
          </p>
          <button
            type="button"
            className="admin-button admin-button-quiet"
            disabled={retrying === failure.id}
            onClick={async () => {
              setRetrying(failure.id);
              try {
                await failure.retry();
              } finally {
                setRetrying(null);
              }
            }}
          >
            {retrying === failure.id ? "Menyimpan…" : "Simpan lagi"}
          </button>
          <Link className="admin-button admin-button-quiet" href={failure.href} onClick={() => dismissLeaveFailure(failure.id)}>
            Buka editor
          </Link>
          <button type="button" className="admin-button admin-button-quiet" aria-label={`Tutup pesan ${failure.what}`} onClick={() => dismissLeaveFailure(failure.id)}>
            Tutup
          </button>
        </div>
      ))}
    </div>
  );
}
