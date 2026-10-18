import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dismissLeaveFailure,
  failuresFor,
  holdsUnsentEdit,
  LEAVE_FAILURE_MS,
  leaveFailures,
  MAX_LEAVE_FAILURES,
  merchantOfPath,
  recordLeaveFailure,
  sendOnLeave,
  subscribeLeaveFailures,
} from "@/components/admin/leave-saves";

// #257: an edit that does not save after staff left a form that saves itself is never lost without a word.
// The browser half (AutoSaveForm's unmount, the queued save, a save in flight) is e2e/studio-autosave.spec.ts.
const clear = () => {
  for (const failure of leaveFailures()) dismissLeaveFailure(failure.id);
};

describe("saves sent while leaving the item editor", () => {
  afterEach(() => {
    clear();
    vi.useRealTimers();
  });

  it("sends an edit still waiting, and one queued behind a running save, unless it is what was saved", () => {
    expect(holdsUnsentEdit(true, false, "b", "a")).toBe(true);
    expect(holdsUnsentEdit(false, true, "b", "a")).toBe(true);
    expect(holdsUnsentEdit(false, false, "b", "a")).toBe(false);
    expect(holdsUnsentEdit(true, true, "a", "a")).toBe(false);
    expect(holdsUnsentEdit(true, false, null, "a")).toBe(false);
  });

  it("keeps a refused or failed leave-save for the next page to show, and nothing for one that saved", async () => {
    let told = 0;
    const stop = subscribeLeaveFailures(() => told++);
    try {
      await sendOnLeave(async () => ({}), "Info dan harga", "/admin/m/cafe/menu/1");
      expect(leaveFailures()).toEqual([]);

      await sendOnLeave(async () => ({ error: "Isi harga." }), "Info dan harga", "/admin/m/cafe/menu/1");
      await sendOnLeave(() => Promise.reject(new TypeError("Failed to fetch")), "Servana Counter", "/admin/m/cafe/menu/2");
      // Next.js redirects by throwing; that is navigation, not a lost save.
      await sendOnLeave(() => Promise.reject(Object.assign(new Error("redirect"), { digest: "NEXT_REDIRECT;replace;/admin" })), "Grup", "/x");
      expect(leaveFailures().map(({ what, href, merchant, message }) => [what, href, merchant, message])).toEqual([
        ["Info dan harga", "/admin/m/cafe/menu/1", "cafe", "Isi harga."],
        ["Servana Counter", "/admin/m/cafe/menu/2", "cafe", "koneksi terputus."],
      ]);
      expect(told).toBe(2);
    } finally {
      stop();
    }
  });

  it("sends the same values again from the notice, and keeps the notice only if that fails too", async () => {
    const sent: string[] = [];
    let online = false;
    const send = async () => {
      sent.push("Rp28.000");
      if (!online) throw new TypeError("Failed to fetch");
      return {};
    };
    await sendOnLeave(send, "Info dan harga", "/admin/m/cafe/menu/1");
    await leaveFailures()[0].retry();
    expect(leaveFailures().map((f) => f.message)).toEqual(["koneksi terputus."]);
    online = true;
    await leaveFailures()[0].retry();
    expect(leaveFailures()).toEqual([]);
    expect(sent).toEqual(["Rp28.000", "Rp28.000", "Rp28.000"]);
  });

  it("shows a merchant's notices only on that merchant's pages, keeps the newest few, and lets them expire", () => {
    vi.useFakeTimers();
    const send = async () => ({});
    recordLeaveFailure(send, "Info dan harga", "/admin/m/kedai-a/menu/1", "koneksi terputus.");
    recordLeaveFailure(send, "Grup Saus", "/admin/m/kedai-b/menu/2", "koneksi terputus.");
    expect(merchantOfPath("/admin/m/kedai-a/orders?x=1")).toBe("kedai-a");
    expect(failuresFor(leaveFailures(), "/admin/m/kedai-a/orders").map((f) => f.what)).toEqual(["Info dan harga"]);
    // Outside a merchant's pages (the platform console) every notice shows.
    expect(failuresFor(leaveFailures(), "/admin/platform").map((f) => f.what)).toEqual(["Info dan harga", "Grup Saus"]);

    for (let i = 0; i < MAX_LEAVE_FAILURES + 2; i++) recordLeaveFailure(send, `Form ${i}`, "/admin/m/kedai-a/menu/1", "x");
    expect(leaveFailures().map((f) => f.what)).toEqual(Array.from({ length: MAX_LEAVE_FAILURES }, (_, i) => `Form ${i + 2}`));

    vi.advanceTimersByTime(LEAVE_FAILURE_MS);
    expect(leaveFailures()).toEqual([]);
  });
});
