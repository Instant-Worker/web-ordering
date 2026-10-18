"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { CloudOff } from "lucide-react";
import { dismissLeaveFailure, leaveFailures, subscribeLeaveFailures, type LeaveFailure } from "./leave-saves";

const none: LeaveFailure[] = [];

/**
 * On whatever Studio page staff went to: an edit sent as they left a form that saves itself, and
 * not saved (#257). Says which form, why, and links back to it.
 */
export function LeaveSaveNotice() {
  const failures = useSyncExternalStore(subscribeLeaveFailures, leaveFailures, () => none);
  if (failures.length === 0) return null;
  return (
    <div className="studio-leave-notices">
      {failures.map((failure) => (
        <div key={failure.id} className="studio-save-status" data-state="error" role="alert">
          <p>
            <CloudOff size={16} aria-hidden="true" /> Perubahan terakhir di {failure.what} belum tersimpan: {failure.message}
          </p>
          <Link className="admin-button admin-button-quiet" href={failure.href} onClick={() => dismissLeaveFailure(failure.id)}>
            Buka lagi
          </Link>
          <button type="button" className="admin-button admin-button-quiet" onClick={() => dismissLeaveFailure(failure.id)}>
            Tutup
          </button>
        </div>
      ))}
    </div>
  );
}
