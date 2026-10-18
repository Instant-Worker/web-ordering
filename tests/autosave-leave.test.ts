import { describe, expect, it } from "vitest";
import { dismissLeaveFailure, holdsUnsentEdit, leaveFailures, sendOnLeave, subscribeLeaveFailures } from "@/components/admin/leave-saves";

// #257: an edit sent as staff leave a form that saves itself is never lost without a word.
describe("saves sent while leaving the item editor", () => {
  it("sends an edit still waiting, and one queued behind a running save, unless it is what was saved", () => {
    expect(holdsUnsentEdit(true, false, "b", "a")).toBe(true);
    // Typed while a save ran: the queued save has no timer, but it is still unsent.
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
      expect(leaveFailures().map(({ what, href, message }) => [what, href, message])).toEqual([
        ["Info dan harga", "/admin/m/cafe/menu/1", "Isi harga."],
        ["Servana Counter", "/admin/m/cafe/menu/2", "koneksi terputus."],
      ]);
      expect(told).toBe(2);

      for (const failure of leaveFailures()) dismissLeaveFailure(failure.id);
      expect(leaveFailures()).toEqual([]);
    } finally {
      stop();
    }
  });
});
