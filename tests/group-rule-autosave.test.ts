// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionForm } from "@/components/admin/ActionForm";
import { AutoSaveForm, AutoSaveProvider } from "@/components/admin/AutoSave";
import { SelectionRuleFields } from "@/components/admin/SelectionRuleFields";
import type { ActionState } from "@/components/admin/action-state";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/admin/m/cafe/menu/1",
  // A save's own errors here are plain ones; Next.js's navigation signals do not occur.
  unstable_rethrow: () => {},
}));

/*
 * #268: picking "Wajib pilih beberapa" in a group's rule, then typing the counts, is one change. The
 * item editor's form saves itself, so the default counts the radio fills in ("1 sampai 2") must not
 * be sent on the way, nor a half-typed count: only the rule as it stands when focus leaves it. And a
 * save that lost its connection goes again by itself once the browser is back online.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

const sent: string[] = [];
const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

async function render(action: (state: ActionState, data: FormData) => Promise<ActionState>, min = 1, max = 1) {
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
          { action, delay: 20, "aria-label": "Grup Level pedas" } as Parameters<typeof AutoSaveForm>[0],
          createElement(SelectionRuleFields, { min, max }),
          createElement("input", { name: "name", defaultValue: "Level pedas" }),
        ),
        createElement("button", { type: "button", id: "outside" }, "Di luar"),
      ),
    );
  });
}

const recording = async (_state: ActionState, data: FormData): Promise<ActionState> => {
  sent.push(`${data.get("minSelect")}-${data.get("maxSelect")}`);
  named.push(String(data.get("name")));
  return {};
};
const named: string[] = [];

function field(label: string): HTMLInputElement {
  const found = Array.from(host.querySelectorAll("label")).find((element) => element.textContent?.trim().startsWith(label));
  return (found?.querySelector("input") ?? found?.control) as HTMLInputElement;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** A finger on a choice: a pointer down, then the click. */
async function tap(input: HTMLInputElement) {
  await act(async () => {
    input.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    input.click();
  });
}

async function leaveTheRule() {
  await act(async () => {
    host.querySelector<HTMLButtonElement>("#outside")!.focus();
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  sent.length = 0;
  named.length = 0;
  vi.unstubAllGlobals();
});

describe("a group's rule in a form that saves itself", () => {
  it("sends a rule with counts once, as typed, when focus leaves the rule, and never the radio's default counts", async () => {
    await render(recording);
    await tap(field("Wajib pilih beberapa"));
    // The counts take focus, so a tap on the radio's label still ends in a blur that commits.
    expect(document.activeElement).toBe(field("Paling sedikit"));
    await wait(80);
    await type(field("Paling banyak"), "3");
    await wait(80);
    await type(field("Paling sedikit"), "3");
    await wait(80);
    expect(sent).toEqual([]);
    expect(host.textContent).toContain("Disimpan setelah jumlahnya selesai diisi.");

    await leaveTheRule();
    await wait(80);
    expect(sent).toEqual(["3-3"]);
    expect(host.textContent).not.toContain("Disimpan setelah jumlahnya selesai diisi.");
  });

  // #449: a count out of range is named in Studio's words and never saved, and "Yang tamu lihat" does
  // not describe a pulled-in number the person did not type.
  it("names a count out of range, saves nothing while it stands, and saves once it is fixed", async () => {
    await render(recording, 1, 3);
    await type(field("Paling banyak"), "51");
    await leaveTheRule();
    await wait(80);
    expect(sent).toEqual([]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Paling banyak 50. Belum disimpan.");
    expect(host.textContent).not.toContain("Yang tamu lihat");
    expect(field("Paling banyak").getAttribute("aria-invalid")).toBe("true");

    await type(field("Paling banyak"), "2");
    await type(field("Paling sedikit"), "3");
    await leaveTheRule();
    await wait(80);
    expect(sent).toEqual([]);
    expect(host.textContent).toContain("Paling sedikit tidak boleh lebih dari paling banyak.");

    await type(field("Paling sedikit"), "2");
    await leaveTheRule();
    await wait(80);
    expect(sent).toEqual(["2-2"]);
    expect(host.textContent).toContain("Yang tamu lihat");
  });

  it("sends a rule without counts at once", async () => {
    await render(recording, 1, 3);
    await tap(field("Boleh dilewati, pilih satu"));
    await wait(80);
    expect(sent).toEqual(["0-1"]);
  });

  it("tries a save that lost its connection again by itself when the browser is back online", async () => {
    let online = false;
    const flaky = async (state: ActionState, data: FormData) => {
      sent.push(`${data.get("minSelect")}-${data.get("maxSelect")}`);
      if (!online) throw new TypeError("Failed to fetch");
      return recording(state, data).then(() => ({}));
    };
    await render(flaky);
    await tap(field("Boleh dilewati, pilih satu"));
    await wait(80);
    expect(sent).toEqual(["0-1"]);
    expect(host.textContent).toContain("koneksi terputus");

    online = true;
    await act(async () => void window.dispatchEvent(new Event("online")));
    await wait(80);
    expect(sent.slice(0, 2)).toEqual(["0-1", "0-1"]);
    expect(host.textContent).not.toContain("koneksi terputus");
    // Saved now: the browser coming online again sends nothing more.
    const after = sent.length;
    await act(async () => void window.dispatchEvent(new Event("online")));
    await wait(80);
    expect(sent.length).toBe(after);
  });
});

// Hermes review 5563772376: leaving while the rule is still being filled in, with no blur first (a
// phone's back gesture or a link tap), or switching apps, must not drop it.
describe("leaving a group's rule before it is committed", () => {
  async function pickThreeOfThree() {
    const before = sent.length;
    await tap(field("Wajib pilih beberapa"));
    await type(field("Paling banyak"), "3");
    await type(field("Paling sedikit"), "3");
    await wait(80);
    // Still being filled in: nothing about the rule is sent yet.
    expect(sent.length).toBe(before);
  }

  it("A: sends the rule as it stands when the form unmounts without a blur", async () => {
    await render(recording);
    await pickThreeOfThree();
    await act(async () => root?.unmount());
    root = null;
    await wait(80);
    expect(sent).toEqual(["3-3"]);
  });

  it("B: after a name edit saved, the rule left pending is sent too, so the last write has both", async () => {
    await render(recording);
    await type(host.querySelector<HTMLInputElement>('input[name="name"]')!, "Level pedas baru");
    await wait(80);
    expect(sent).toEqual(["1-1"]);
    await pickThreeOfThree();
    await act(async () => root?.unmount());
    root = null;
    await wait(80);
    expect(sent.at(-1)).toBe("3-3");
    expect(named.at(-1)).toBe("Level pedas baru");
  });

  it("C: a blur and the unmount in the same tick send the rule once", async () => {
    await render(recording);
    await pickThreeOfThree();
    await act(async () => {
      host.querySelector<HTMLButtonElement>("#outside")!.focus();
      root?.unmount();
    });
    root = null;
    await wait(80);
    expect(sent).toEqual(["3-3"]);
  });

  it("E: commits the rule when the page is hidden (app switch, phone back), and sends it once", async () => {
    await render(recording);
    await pickThreeOfThree();
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    try {
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pagehide"));
      });
      await wait(80);
      expect(sent).toEqual(["3-3"]);
      await act(async () => root?.unmount());
      root = null;
      await wait(80);
      expect(sent).toEqual(["3-3"]);
    } finally {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    }
  });
});

// Hermes review 5564196841: Enter in a count submits the form with focus still in the rule, so no
// blur commits it. Both forms the rule lives in must send the rule on the screen.
describe("submitting a group's rule with Enter, before it is committed", () => {
  async function pickThreeOfThreeAndSubmit() {
    await tap(field("Wajib pilih beberapa"));
    await type(field("Paling banyak"), "3");
    await type(field("Paling sedikit"), "3");
    // Enter in a count: the browser submits the form, and focus stays in the field.
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(field("Paling sedikit"));
    await wait(80);
  }

  it("the plain \"Tambah grup pilihan\" form sends the rule on the screen", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(
          ActionForm,
          { action: recording, "aria-label": "Tambah grup pilihan" } as Parameters<typeof ActionForm>[0],
          createElement("input", { name: "name", defaultValue: "Topping" }),
          createElement(SelectionRuleFields, {}),
        ),
      );
    });
    await pickThreeOfThreeAndSubmit();
    expect(sent).toEqual(["3-3"]);
  });

  it("the form that saves itself sends the rule on the screen, once, and only then says it is saved", async () => {
    await render(recording);
    await pickThreeOfThreeAndSubmit();
    expect(sent).toEqual(["3-3"]);
    expect(host.textContent).not.toContain("Disimpan setelah jumlahnya selesai diisi.");
    await leaveTheRule();
    await act(async () => root?.unmount());
    root = null;
    await wait(80);
    expect(sent).toEqual(["3-3"]);
  });
});

describe("the history row of a removed option", () => {
  it("names the option, and keeps the old wording for rows written before it had a name", async () => {
    const { describeHistoryRow } = await import("@/lib/menu/history");
    const removed = (oldValue: unknown) => describeHistoryRow({ id: "1", tableName: "customization_options", oldValue, newValue: null });
    expect(removed({ id: "o1", child_dish_id: "d1", name: "Pedas" })).toBe("Pedas dikeluarkan dari grup");
    expect(removed({ id: "o1", child_dish_id: "d1" })).toBe("Pilihan dikeluarkan");
  });
});
