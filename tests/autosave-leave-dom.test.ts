// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutoSaveForm, AutoSaveProvider } from "@/components/admin/AutoSave";
import type { ActionState } from "@/components/admin/action-state";
import { dismissLeaveFailure, leaveFailures, leaveSaved } from "@/components/admin/leave-saves";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/admin/m/cafe/menu/1",
  unstable_rethrow: () => {},
}));

/*
 * #285: leaving the item editor right after a save was refused, or with a field the browser refuses,
 * loses the edit without a word. The editor's status line goes with the editor, so the page staff go
 * to says it instead (LeaveSaveNotice). Rendered in a DOM: the form, the save, the unmount.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

async function render(action: (state: ActionState, data: FormData) => Promise<ActionState>) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(
        AutoSaveProvider,
        { version: "1", undo: null, undoLabel: "" } as Parameters<typeof AutoSaveProvider>[0],
        createElement(
          AutoSaveForm,
          { action, delay: 20, "aria-label": "Info dan harga" } as Parameters<typeof AutoSaveForm>[0],
          // As in the item editor: the label points at the field by id, which a detached form no longer resolves.
          createElement("label", { htmlFor: "dish-price" }, "Harga jual (Rp)"),
          createElement("input", { id: "dish-price", name: "basePrice", required: true, defaultValue: "25000" }),
        ),
      ),
    );
  });
}

async function type(value: string) {
  const input = host.querySelector<HTMLInputElement>('input[name="basePrice"]')!;
  await act(async () => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function leave() {
  await act(async () => root?.unmount());
  root = null;
}

afterEach(async () => {
  await leave();
  host?.remove();
  for (const failure of leaveFailures()) dismissLeaveFailure(failure.id);
  for (const notice of leaveSaved()) dismissLeaveFailure(notice.id);
});

describe("leaving the item editor after its save was refused", () => {
  it("carries a refusal shown in the editor to the next page, with the same values to send again", async () => {
    const sent: string[] = [];
    await render(async (_state, data) => {
      sent.push(String(data.get("basePrice")));
      return { error: "Harga harus angka." };
    });
    await type("dua puluh");
    await wait(80);
    expect(sent).toEqual(["dua puluh"]);
    expect(host.textContent).toContain("Harga harus angka.");
    expect(leaveFailures()).toEqual([]);

    await leave();
    expect(leaveFailures().map((f) => [f.what, f.message, f.retry !== null])).toEqual([["Info dan harga", "Harga harus angka.", true]]);
    await leaveFailures()[0].retry!();
    expect(sent).toEqual(["dua puluh", "dua puluh"]);
  });

  // Hermes review 5563212300: typed back to the saved price, then left before the debounce, the
  // refusal no longer describes what the form holds.
  it("drops a refusal once the form is typed back to what is saved, even when left before the next save", async () => {
    const sent: string[] = [];
    await render(async (_state, data) => {
      sent.push(String(data.get("basePrice")));
      return { error: "Harga harus angka." };
    });
    await type("dua puluh");
    await wait(80);
    expect(sent).toEqual(["dua puluh"]);
    await type("25000");
    // Left inside the debounce: the save that would notice it is back to saved never runs.
    await leave();
    expect(sent).toEqual(["dua puluh"]);
    expect(leaveFailures()).toEqual([]);
  });

  it("says a field the browser refuses could not be sent, with nothing to send again", async () => {
    const sent: string[] = [];
    await render(async (_state, data) => {
      sent.push(String(data.get("basePrice")));
      return {};
    });
    await type("");
    await wait(80);
    expect(sent).toEqual([]);

    await leave();
    expect(leaveFailures().map((f) => [f.what, f.message, f.retry])).toEqual([["Info dan harga", "Harga jual (Rp) belum diisi.", null]]);
  });

  it("leaves nothing behind when the last save went through", async () => {
    await render(async () => ({}));
    await type("26000");
    await wait(80);
    await leave();
    expect(leaveFailures()).toEqual([]);
  });
});

/*
 * QA smoke of #515 (#422): change the name, then tap Menu. The tap blurs the field, whose change
 * event starts the save; the editor unmounts while it runs, so the save that leaves is that one.
 */
describe("leaving the item editor while its save is running", () => {
  async function commit(value: string) {
    const input = host.querySelector<HTMLInputElement>('input[name="basePrice"]')!;
    await act(async () => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("says on the next page that the edit was saved", async () => {
    await render(() => new Promise((resolve) => setTimeout(() => resolve({}), 40)));
    await commit("26000");
    await wait(5);
    await leave();
    expect(leaveSaved()).toEqual([]);
    await wait(80);
    expect(leaveSaved().map((notice) => notice.what)).toEqual(["Info dan harga"]);
    expect(leaveFailures()).toEqual([]);
  });

  it("says the refusal instead when that save is refused", async () => {
    await render(() => new Promise((resolve) => setTimeout(() => resolve({ error: "Harga harus angka." }), 40)));
    await commit("dua puluh");
    await wait(5);
    await leave();
    await wait(80);
    expect(leaveSaved()).toEqual([]);
    expect(leaveFailures().map((f) => f.message)).toEqual(["Harga harus angka."]);
  });

  it("says nothing when the save finished before leaving: the editor already showed it", async () => {
    await render(async () => ({}));
    await commit("26000");
    await wait(30);
    await leave();
    await wait(30);
    expect(leaveSaved()).toEqual([]);
  });
});

/*
 * QA smoke of #533 (#422): in the running app the router holds the navigation until the save's server
 * action answers, so the editor is still mounted when the save succeeds, and unmounts only after.
 * The tap on the link is what says the person is leaving.
 */
describe("leaving the item editor by a link while the router waits for its save", () => {
  function link(href: string, target?: string) {
    const a = document.createElement("a");
    a.href = href;
    if (target) a.target = target;
    a.textContent = "Menu";
    // As Next's Link does: the router navigates, not the browser.
    a.addEventListener("click", (event) => event.preventDefault());
    document.body.append(a);
    return a;
  }
  async function commit(value: string) {
    const input = host.querySelector<HTMLInputElement>('input[name="basePrice"]')!;
    await act(async () => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  const tap = (a: HTMLAnchorElement) => act(async () => void a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
  const slowSave = () => render(() => new Promise((resolve) => setTimeout(() => resolve({}), 40)));

  it("says on the next page that the edit was saved, though the save answered before the editor closed", async () => {
    await slowSave();
    const menu = link("/admin/m/cafe/menu");
    await commit("26000");
    await tap(menu);
    await wait(80);
    // The save answered; the editor is still here, as the router has not moved yet.
    expect(host.querySelector("form")).not.toBeNull();
    expect(leaveSaved().map((notice) => notice.what)).toEqual(["Info dan harga"]);
    await leave();
    expect(leaveSaved().map((notice) => notice.what)).toEqual(["Info dan harga"]);
    menu.remove();
  });

  it("says it after Back too", async () => {
    await slowSave();
    await commit("26000");
    await act(async () => void window.dispatchEvent(new PopStateEvent("popstate")));
    await wait(80);
    expect(leaveSaved().map((notice) => notice.what)).toEqual(["Info dan harga"]);
  });

  it("says nothing when staying: no link, a link to this page, or one that opens a new tab", async () => {
    await slowSave();
    const here = link(window.location.pathname + window.location.search);
    const tab = link("/admin/m/cafe/menu", "_blank");
    await commit("26000");
    await wait(80);
    await commit("27000");
    await tap(here);
    await wait(80);
    await commit("28000");
    await tap(tab);
    await wait(80);
    expect(leaveSaved()).toEqual([]);
    here.remove();
    tab.remove();
  });
});

