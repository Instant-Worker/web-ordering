import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dismissLeaveFailure,
  failuresFor,
  holdsUnsentEdit,
  LEAVE_FAILURE_MS,
  leaveFailures,
  MAX_LEAVE_FAILURES,
  leaveKey,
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

  // Hermes review 5562522519, finding 1: the running save is refused after the editor is gone, and the
  // edit queued behind it then saves. The notice must not offer the older price again.
  it("drops a form's notice once a newer send of that form saves, so Simpan lagi never writes older values back", async () => {
    vi.useFakeTimers();
    const written: string[] = [];
    const refuse = (price: string) => async () => {
      written.push(price);
      return { error: "Harga belum bisa disimpan." };
    };
    const accept = (price: string) => async () => {
      written.push(price);
      return {};
    };
    const page = "/admin/m/cafe/menu/1";
    // 1-2. 27300 is saving, 27400 is typed and queued behind it; 3. staff leave the editor.
    // 4. the running 27300 is refused after the form is gone.
    await sendOnLeave(refuse("27300"), "Info dan harga", page);
    expect(leaveFailures()).toHaveLength(1);
    // 5. the queued 27400 is sent after it, and saves.
    await sendOnLeave(accept("27400"), "Info dan harga", page);
    // 6. no notice is left to press "Simpan lagi" on.
    expect(leaveFailures()).toEqual([]);
    expect(written).toEqual(["27300", "27400"]);
    // Another form's notice is not this form's: it stays.
    await sendOnLeave(refuse("Saus"), "Grup Saus", page);
    await sendOnLeave(accept("27500"), "Info dan harga", page);
    expect(leaveFailures().map((f) => f.what)).toEqual(["Grup Saus"]);
  });

  // Finding 2: two failures of one form are one notice, the newest, and its retry sends the newest values.
  it("keeps one notice per form, for its newest failed send", async () => {
    const written: string[] = [];
    const offline = (price: string) => async () => {
      written.push(price);
      throw new TypeError("Failed to fetch");
    };
    await sendOnLeave(offline("27300"), "Info dan harga", "/admin/m/cafe/menu/1");
    await sendOnLeave(async () => ({ error: "Isi harga." }), "Info dan harga", "/admin/m/cafe/menu/1");
    await sendOnLeave(offline("27400"), "Info dan harga", "/admin/m/cafe/menu/1");
    expect(leaveFailures().map((f) => [f.key, f.message])).toEqual([[leaveKey("/admin/m/cafe/menu/1", "Info dan harga"), "koneksi terputus."]]);
    await leaveFailures()[0].retry();
    expect(written).toEqual(["27300", "27400", "27400"]);
    expect(leaveFailures()).toHaveLength(1);
  });
});
