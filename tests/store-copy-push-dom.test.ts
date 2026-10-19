// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StoreCopyPush } from "@/components/admin/StoreCopyPush";
import type { GroupPreview, TargetPreview, TargetResult } from "@/server/stores/duplicate";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

/*
 * "Salin ke cabang" in a DOM, through check → copy → undo (review 5565509382 of #214): the check step
 * names the copied and the skipped stores in separate lists, and a refused undo reads as a failure in
 * both the icon and the text, never as the green check of a done one.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = { id: "s0", name: "Nostro Kemang" };
const TARGETS = [
  { id: "t1", name: "Nostro Bintaro", code: "BTR" },
  { id: "t2", name: "Nostro Depok", code: "DPK" },
  { id: "t3", name: "Nostro Bogor", code: "BGR" },
  { id: "t4", name: "Nostro Serpong", code: "SRP" },
];

const group = (over: Partial<GroupPreview>): GroupPreview => ({
  group: "hours",
  label: "Jam buka",
  money: false,
  changed: false,
  before: ["Senin: 08.00–22.00"],
  after: ["Senin: 08.00–22.00"],
  problem: null,
  ...over,
});
const preview = (targetStoreId: string, groups: GroupPreview[]): TargetPreview => ({
  targetStoreId,
  preview: {
    source: { id: SOURCE.id, name: SOURCE.name },
    target: { id: targetStoreId, name: targetStoreId },
    groups,
    kept: [],
    fingerprint: `fp-${targetStoreId}`,
  } as unknown as NonNullable<TargetPreview["preview"]>,
});

const PREVIEWS: TargetPreview[] = [
  // Bintaro: a price changes, so it is copied and the money notice names it.
  preview("t1", [group({ group: "prices", label: "Harga", money: true, changed: true, before: ["Latte: Rp30.000"], after: ["Latte: Rp32.000"] })]),
  // Depok: one group would break a rule there, so the whole store is refused.
  preview("t2", [group({ changed: true, after: ["Senin: 07.00–22.00"] }), group({ group: "charges", label: "Pajak dan biaya", money: true, changed: true, problem: "Pajak ganda." })]),
  // Bogor: nothing differs.
  preview("t3", [group({})]),
  // Serpong: the hours change.
  preview("t4", [group({ changed: true, after: ["Senin: 07.00–22.00"] })]),
];

let root: Root | null = null;
let host: HTMLElement;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});

const click = (el: Element | null | undefined) => act(async () => void (el as HTMLElement).click());
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const item = (name: string) => [...host.querySelectorAll("li.cabang-push-done")].find((li) => li.textContent?.includes(name))!;

async function renderPush(undoAction: (state: object, data: FormData) => Promise<{ error?: string }>, previews: TargetPreview[] = PREVIEWS) {
  const results: TargetResult[] = [
    { targetStoreId: "t1", status: "copied", changed: ["prices"], copyId: "c1" },
    { targetStoreId: "t4", status: "copied", changed: ["hours"], copyId: "c4" },
  ];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(StoreCopyPush, {
        source: SOURCE,
        sources: [SOURCE],
        targets: TARGETS,
        groups: [
          { id: "hours", label: "Jam buka", help: "", blocked: null },
          { id: "prices", label: "Harga", help: "", blocked: null },
        ],
        neverCopied: "",
        menuShared: "",
        perCall: 25,
        sourceHrefBase: "/salin?dari=",
        doneHref: "/stores",
        previewAction: async () => ({ previews }),
        copyAction: async () => ({ results }),
        undoAction: undoAction as never,
      }),
    );
  });
  // Pick every target, then check.
  await act(async () => {
    const all = host.querySelector<HTMLInputElement>(".cabang-push-all input")!;
    all.click();
  });
  await act(async () => void host.querySelector("form")!.requestSubmit());
}

describe("Salin ke cabang in a DOM (#160, review of #214)", () => {
  it("names the copied, refused and unchanged stores in separate lists, and the money notice only copied ones", async () => {
    await renderPush(async () => ({}));
    const list = (name: string) => host.querySelector(`[data-list="${name}"]`)?.textContent;
    expect(list("copied")).toBe("Disalin ke 2 cabang: Bintaro, Serpong");
    // A store refused over a problem and one where nothing differs are told apart (review 5566208928 of #350).
    expect(list("refused")).toBe("Tidak bisa disalin (1): Depok");
    expect(list("unchanged")).toBe("Tidak ada perubahan (1): Bogor");
    const notice = host.querySelector('.studio-notice[data-tone="warning"]')!.textContent!;
    expect(notice).toContain("berikutnya di Bintaro.");
    expect(notice).not.toContain("Depok");
    expect(button("Salin ke")?.textContent).toContain("Salin ke 2 cabang");
  });

  it("counts a store the server refused outright as refused, and names a store it cannot name by its id", async () => {
    await renderPush(async () => ({}), [PREVIEWS[0], { targetStoreId: "t9", error: "Cabang ini sudah tidak aktif." }, { targetStoreId: "t2", error: "Cabang tujuan tidak ditemukan." }]);
    const list = (name: string) => host.querySelector(`[data-list="${name}"]`)?.textContent;
    expect(list("refused")).toBe("Tidak bisa disalin (2): t9, Depok");
    expect(list("unchanged")).toBeUndefined();
  });

  it("shows one refused undo as a failure, in the icon and the text, beside a done one", async () => {
    await renderPush(async (_state, data) => (data.get("copyId") === "c4" ? { error: "Jam buka Serpong sudah diubah sejak disalin." } : {}));
    await click(button("Salin ke 2 cabang"));
    expect(host.querySelector("h1")!.textContent).toBe("Pengaturan Kemang sudah dipakai di 2 cabang");
    await click(button("Batalkan penyalinan"));

    const done = item("Bintaro");
    expect(done.querySelector(".cabang-push-ok")!.getAttribute("data-status")).toBe("unchanged");
    expect(done.querySelector(".lucide-triangle-alert")).toBeNull();
    expect(done.textContent).toContain("Dibatalkan");

    const refused = item("Serpong");
    expect(refused.querySelector(".cabang-push-ok")!.getAttribute("data-status")).toBe("failed");
    expect(refused.querySelector(".lucide-triangle-alert")).not.toBeNull();
    expect(refused.querySelector(".lucide-check")).toBeNull();
    expect(refused.textContent).toContain("Tidak bisa dibatalkan: Jam buka Serpong sudah diubah sejak disalin.");

    // Not "all undone": the heading stays, and the button is there to try the refused one again.
    expect(host.querySelector("h1")!.textContent).not.toBe("Penyalinan dibatalkan");
    expect(button("Batalkan penyalinan")).toBeDefined();
  });
});
