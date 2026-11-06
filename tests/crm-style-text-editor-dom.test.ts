// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StyleTextEditor, type EditorResult, type EditorText } from "@/app/admin/(app)/m/[merchant]/crm/_ui/StyleTextEditor";

/*
 * #539: Studio › Kirim pesan › Isi pesan (pm-4, pm-5). Rendered in a DOM: the chips, the autosave,
 * the refused variable, the reset with its undo, the email preview and a system text.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DEFAULT = "Selamat ulang tahun, Kak {{nama}}! Salam hangat dari {{cabang}}. {{hadiah}}. Semoga harinya seru 🎉";
const MINE = "Selamat ulang tahun, Kak {{nama}}! Tim kami ikut senang. {{hadiah}}. Ditunggu di {{cabang}} ya 🎉";

const SAVED_AT = "2026-10-21T10:00:00.000Z";

function text(overrides: Partial<EditorText> = {}): EditorText {
  return {
    key: "promo.birthday.santai",
    channel: "whatsapp",
    subject: null,
    body: DEFAULT,
    defaultSubject: null,
    defaultBody: DEFAULT,
    edited: false,
    updatedAt: SAVED_AT,
    ...overrides,
  };
}

const sample = {
  values: { nama: "Rani", cabang: "Nostro Cafe" },
  rewardWhatsApp: "Gunakan kode *K7PQ* untuk potongan Rp10.000, berlaku sampai 31 Oktober 2026",
  rewardEmail: "Gunakan kode K7PQ untuk potongan Rp10.000, berlaku sampai 31 Oktober 2026",
  receipt: { orderNo: "A-012", branch: "Nostro Cafe", lines: [{ name: "Contoh menu 1", qty: 1, lineTotal: 40_000, depth: 0 }], subtotal: 40_000, discount: 0, total: 40_000, link: "https://contoh.example/order/nostro/s/CONTOH123" },
  code: "K7PQ",
  summary: "Potongan Rp10.000",
  orderUrl: "https://contoh.example/pesan",
  place: null,
  footer: { identity: ["Nostro Cafe"], reason: "Anda menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.", unsubscribePage: "https://contoh.example/berhenti" },
  accountFooter: { identity: ["Nostro Cafe"], reason: "Email ini dikirim karena Anda pelanggan Nostro Cafe.", unsubscribePage: null },
};
const brand = { name: "Nostro Cafe", logoUrl: null, primary: "#b44e2b", primaryText: "#9a3f20", instagram: null, tiktok: null, whatsapp: null, websiteUrl: null, mapsUrl: null };

let root: Root | null = null;
let host: HTMLElement;
const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

async function render(texts: EditorText[], save = vi.fn(), reset = vi.fn(), canEdit = true, draftKey?: string, more: Record<string, unknown> = {}) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(StyleTextEditor, {
        texts,
        systemTexts: [{ id: "otp", label: "Kode verifikasi", body: "*482913* adalah kode verifikasi.", note: "Teks ini sama untuk semua merchant." }],
        canEdit,
        brand,
        sample,
        save,
        reset,
        delay: 10,
        draftKey,
        ...more,
      }),
    );
  });
  return { save, reset };
}

const area = () => host.querySelector<HTMLTextAreaElement>("textarea");
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name);

async function type(value: string, caret?: number) {
  const el = area()!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(el, value);
    if (caret !== undefined) el.setSelectionRange(caret, caret);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});

describe("Isi pesan editor (#539)", () => {
  it("saves an edit by itself after a pause, and shows it in the WhatsApp preview", async () => {
    const save = vi.fn(async (input: { key: string; channel: string; body: string }): Promise<EditorResult> => ({ text: text({ body: input.body, edited: true }) }));
    // Fake timers: a busy CI worker can spend longer than the pause between typing and the first
    // check, so real timers made "not yet saved" a race (CI on 1523e9e9).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await render([text()], save);
      await type(MINE);
      await act(async () => void vi.advanceTimersByTime(9));
      expect(save).not.toHaveBeenCalled();
      await act(async () => void vi.advanceTimersByTime(1));
    } finally {
      vi.useRealTimers();
    }
    await wait(0);
    expect(save).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE });
    expect(host.textContent).toContain("Tersimpan otomatis");
    expect(host.querySelector(".crm-template-preview")!.textContent).toContain("Tim kami ikut senang");
    expect(host.querySelector(".crm-template-preview strong")!.textContent).toBe("K7PQ");
    expect(host.textContent).toContain("diubah");
  });

  it("refuses an unknown variable without saving, and says the last valid text is kept", async () => {
    const { save } = await render([text()]);
    await type("Selamat ulang tahun, Kak {{nama}}! Pakai sebelum {{tanggal_habis}} ya.");
    await wait(30);
    expect(save).not.toHaveBeenCalled();
    expect(area()!.getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector('[role="status"]')!.textContent).toBe(
      '"tanggal habis" tidak dikenal. Pakai tombol di bawah, misalnya "Berlaku sampai". Teks belum disimpan; pesan tetap memakai versi terakhir yang benar.',
    );
  });

  it("inserts a chip's variable at the cursor", async () => {
    const save = vi.fn(async (input: { body: string }): Promise<EditorResult> => ({ text: text({ body: input.body, edited: true }) }));
    await render([text()], save);
    await type("Halo Kak , ada kabar.", 9);
    await act(async () => button("Sisipkan Nama tamu")!.click());
    expect(area()!.value).toBe("Halo Kak {{nama}}, ada kabar.");
  });

  it("resets to the first text and undoes the reset", async () => {
    const save = vi.fn(async (input: { body: string }): Promise<EditorResult> => ({ text: text({ body: input.body, edited: true }) }));
    const reset = vi.fn(async (): Promise<EditorResult> => ({ text: text(), previous: { subject: null, body: MINE } }));
    await render([text({ body: MINE, edited: true })], save, reset);
    await act(async () => button("Kembalikan ke teks awal")!.click());
    expect(reset).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "whatsapp" });
    expect(area()!.value).toBe(DEFAULT);
    expect(host.textContent).toContain("Teks awal dipakai lagi.");
    await act(async () => button("Urungkan")!.click());
    expect(save).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE });
    expect(area()!.value).toBe(MINE);
  });

  it("edits a WhatsApp text and its email twin, with the email preview", async () => {
    await render([text(), text({ channel: "email", subject: "Selamat ulang tahun, {{nama}}", defaultSubject: "Selamat ulang tahun, {{nama}}" })]);
    expect(area()).not.toBeNull();
    expect(host.textContent).not.toContain("Dikunci");
    await act(async () => button("Email")!.click());
    expect(area()).not.toBeNull();
    expect(host.querySelector("iframe")!.getAttribute("title")).toBe("Pratinjau email");
    expect(host.querySelector("iframe")!.getAttribute("srcdoc")).toContain("Selamat ulang tahun, Rani");
  });

  it("shows a system text read-only", async () => {
    await render([text()]);
    const item = [...host.querySelectorAll(".crm-texts-item")].find((b) => b.textContent === "Kode verifikasi") as HTMLButtonElement;
    await act(async () => item.click());
    expect(area()).toBeNull();
    expect(host.textContent).toContain("Teks sistem, tidak bisa diubah.");
    expect(host.querySelector(".crm-texts-readonly strong")!.textContent).toBe("482913");
  });

  it("shows text without an editor to staff who may only look", async () => {
    await render([text()], vi.fn(), vi.fn(), false);
    expect(area()).toBeNull();
    expect(host.textContent).toContain("Akun Anda hanya bisa melihat isi pesan.");
  });

  describe("a text typed less than a pause ago (QA smoke of #555)", () => {
    const saving = () => vi.fn(async (input: { key: string; channel: string; body: string }): Promise<EditorResult> => ({ text: text({ body: input.body, edited: true }) }));

    it("saves at once when the owner picks another style", async () => {
      const save = saving();
      await render([text(), text({ key: "promo.birthday.formal" })], save);
      await type(MINE);
      await act(async () => button("Formal")!.click());
      expect(save).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE });
      await wait(30);
      expect(save).toHaveBeenCalledTimes(1);
    });

    it("saves when the page is hidden or left, and when the editor goes away", async () => {
      const save = saving();
      await render([text()], save);
      await type(MINE);
      await act(async () => void window.dispatchEvent(new Event("pagehide")));
      expect(save).toHaveBeenCalledTimes(1);
      await type(`${MINE} Sampai jumpa.`);
      await act(async () => root?.unmount());
      root = null;
      expect(save).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenLastCalledWith({ key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: `${MINE} Sampai jumpa.` });
    });

    it("keeps the words and says so when the save on the way out is refused (#555 review)", async () => {
      const save = vi.fn(async (): Promise<EditorResult> => ({ error: "Dikunci karena teks ini sudah didaftarkan ke penyedia WhatsApp." }));
      await render([text(), text({ key: "promo.birthday.formal" })], save);
      await type(MINE);
      await act(async () => button("Formal")!.click());
      await wait(0);
      expect(save).toHaveBeenCalledTimes(1);
      await act(async () => button("Santai")!.click());
      expect(area()!.value).toBe(MINE);
      expect(host.textContent).toContain("Dikunci karena teks ini sudah didaftarkan ke penyedia WhatsApp.");
    });

    it("keeps the words when the save on the way out cannot reach the server, and drops them once a save lands", async () => {
      let fail = true;
      const save = vi.fn(async (input: { body: string }): Promise<EditorResult> => {
        if (fail) throw new Error("offline");
        return { text: text({ body: input.body, edited: true }) };
      });
      await render([text(), text({ key: "promo.birthday.formal" })], save);
      await type(MINE);
      await act(async () => button("Formal")!.click());
      await wait(0);
      await act(async () => button("Santai")!.click());
      expect(area()!.value).toBe(MINE);
      expect(host.textContent).toContain("Belum tersimpan");
      fail = false;
      await type(`${MINE} Sampai jumpa.`);
      await wait(30);
      await act(async () => button("Formal")!.click());
      await act(async () => button("Santai")!.click());
      expect(area()!.value).toBe(`${MINE} Sampai jumpa.`);
      expect(host.textContent).not.toContain("Belum tersimpan");
    });

    it("keeps the typed words in the browser until the server has them, so a reload in the pause loses nothing (#583)", async () => {
      localStorage.clear();
      let answer: (value: EditorResult) => void = () => {};
      const save = vi.fn((input: { body: string }) => new Promise<EditorResult>((resolve) => (answer = () => resolve({ text: text({ body: input.body, edited: true }) }))));
      await render([text()], save, vi.fn(), true, "crm-texts:kedai");
      await type(MINE);
      // With the saved version it was typed on, so a newer save from another device is not overwritten (#599).
      expect(JSON.parse(localStorage.getItem("crm-texts:kedai")!)).toEqual({ "whatsapp:promo.birthday.santai": { key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE, base: SAVED_AT } });
      // The reload: the page goes before the save is answered.
      await act(async () => void window.dispatchEvent(new Event("pagehide")));
      expect(localStorage.getItem("crm-texts:kedai")).not.toBeNull();
      await act(async () => answer({}));
      expect(localStorage.getItem("crm-texts:kedai")).toBeNull();
    });

    it("saves and shows words a reload left in the browser", async () => {
      localStorage.setItem("crm-texts:kedai", JSON.stringify({ "whatsapp:promo.birthday.santai": { key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE, base: SAVED_AT } }));
      const save = saving();
      await render([text()], save, vi.fn(), true, "crm-texts:kedai");
      await wait(0);
      expect(save).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE });
      expect(area()!.value).toBe(MINE);
      expect(localStorage.getItem("crm-texts:kedai")).toBeNull();
    });

    describe("a draft older than a save from another device (#599 S3)", () => {
      const NEWER = "Teks baru dari HP B untuk {{nama}}.";
      const stale = () =>
        localStorage.setItem("crm-texts:kedai", JSON.stringify({ "whatsapp:promo.birthday.santai": { key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE, base: SAVED_AT } }));
      const newer = () => text({ body: NEWER, edited: true, updatedAt: "2026-10-21T11:00:00.000Z" });

      it("does not send it, keeps the newer text, and asks which one to keep", async () => {
        stale();
        const save = saving();
        await render([newer()], save, vi.fn(), true, "crm-texts:kedai");
        await wait(0);
        expect(save).not.toHaveBeenCalled();
        expect(area()!.value).toBe(NEWER);
        expect(host.querySelector(".crm-texts-conflict")!.textContent).toContain("Teks ini diubah di perangkat lain setelah Anda mengetik di browser ini.");
        expect(host.querySelector(".crm-texts-conflict")!.textContent).toContain("Tim kami ikut senang");
        expect(localStorage.getItem("crm-texts:kedai")).not.toBeNull();
      });

      it("saves the browser's words only when the owner picks them", async () => {
        stale();
        const save = saving();
        await render([newer()], save, vi.fn(), true, "crm-texts:kedai");
        await wait(0);
        await act(async () => button("Pakai teks dari browser ini")!.click());
        await wait(0);
        expect(save).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE });
        expect(area()!.value).toBe(MINE);
        expect(host.querySelector(".crm-texts-conflict")).toBeNull();
        expect(localStorage.getItem("crm-texts:kedai")).toBeNull();
      });

      it("drops the browser's words when the owner keeps the saved text", async () => {
        stale();
        const save = saving();
        await render([newer()], save, vi.fn(), true, "crm-texts:kedai");
        await wait(0);
        await act(async () => button("Pakai teks tersimpan")!.click());
        expect(save).not.toHaveBeenCalled();
        expect(area()!.value).toBe(NEWER);
        expect(host.querySelector(".crm-texts-conflict")).toBeNull();
        expect(localStorage.getItem("crm-texts:kedai")).toBeNull();
      });

      it("drops a draft whose words are already saved, old format or new, without asking (QA on #600)", async () => {
        for (const base of [undefined, SAVED_AT]) {
          localStorage.setItem("crm-texts:kedai", JSON.stringify({ "whatsapp:promo.birthday.santai": { key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: NEWER, ...(base ? { base } : {}) } }));
          const save = saving();
          await render([newer()], save, vi.fn(), true, "crm-texts:kedai");
          await wait(0);
          expect(save, String(base)).not.toHaveBeenCalled();
          expect(host.querySelector(".crm-texts-conflict"), String(base)).toBeNull();
          expect(localStorage.getItem("crm-texts:kedai"), String(base)).toBeNull();
          await act(async () => root?.unmount());
          root = null;
          host.remove();
        }
      });

      it("marks a waiting draft in the list, the picker and the channel, and shows an email draft's subject (QA on #600)", async () => {
        localStorage.setItem(
          "crm-texts:kedai",
          JSON.stringify({ "email:promo.birthday.santai": { key: "promo.birthday.santai", channel: "email", subject: "Subjek dari browser ini", body: MINE, base: SAVED_AT } }),
        );
        const save = saving();
        const email = text({ channel: "email", subject: "Subjek tersimpan", body: NEWER, edited: true, updatedAt: "2026-10-21T11:00:00.000Z" });
        await render([text(), email], save, vi.fn(), true, "crm-texts:kedai");
        await wait(0);
        // The WhatsApp text is open: no question here, but the list, the picker and "Email" say a draft waits.
        expect(host.querySelector(".crm-texts-conflict")).toBeNull();
        const item = [...host.querySelectorAll(".crm-texts-item")].find((b) => b.getAttribute("aria-current") === "true")!;
        expect(item.textContent).toContain("draf menunggu");
        expect([...host.querySelectorAll("option")].some((o) => o.textContent?.includes("(draf menunggu)"))).toBe(true);
        const emailButton = [...host.querySelectorAll<HTMLButtonElement>(".crm-seg button")].find((b) => b.textContent?.startsWith("Email"))!;
        // A space before the mark: the button's name reads "Email draf", not "Emaildraf" (Hermes on #609).
        expect(emailButton.textContent).toBe("Email draf");
        expect(item.textContent).toMatch(/ draf menunggu$/);
        expect([...host.querySelectorAll<HTMLButtonElement>(".crm-seg button")].find((b) => b.textContent?.startsWith("WhatsApp"))!.textContent).toBe("WhatsApp");
        await act(async () => emailButton.click());
        const box = host.querySelector(".crm-texts-conflict")!;
        expect(box.textContent).toContain("Subjek: Subjek dari browser ini");
        expect(box.textContent).toContain("Tim kami ikut senang");
        // Answered, the marks go.
        await act(async () => button("Pakai teks tersimpan")!.click());
        expect(host.textContent).not.toContain("draf menunggu");
        expect(save).not.toHaveBeenCalled();
      });

      it("treats a draft from before this check, with no saved version, as a question too", async () => {
        localStorage.setItem("crm-texts:kedai", JSON.stringify({ "whatsapp:promo.birthday.santai": { key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE } }));
        const save = saving();
        await render([newer()], save, vi.fn(), true, "crm-texts:kedai");
        await wait(0);
        expect(save).not.toHaveBeenCalled();
        expect(host.querySelector(".crm-texts-conflict")).not.toBeNull();
        localStorage.clear();
      });
    });

    it("leaves a stored draft alone for staff who may only look", async () => {
      localStorage.setItem("crm-texts:kedai", JSON.stringify({ "whatsapp:promo.birthday.santai": { key: "promo.birthday.santai", channel: "whatsapp", subject: null, body: MINE } }));
      const save = saving();
      await render([text()], save, vi.fn(), false, "crm-texts:kedai");
      await wait(0);
      expect(save).not.toHaveBeenCalled();
      localStorage.clear();
    });

    it("does not save a refused text on the way out", async () => {
      const save = saving();
      await render([text()], save);
      await type("Halo {{nama}}, pakai sebelum {{tanggal_habis}} ya.");
      await act(async () => void window.dispatchEvent(new Event("pagehide")));
      expect(save).not.toHaveBeenCalled();
    });
  });

  it("puts focus back on the text after a reset and after its undo", async () => {
    const save = vi.fn(async (input: { body: string }): Promise<EditorResult> => ({ text: text({ body: input.body, edited: true }) }));
    const reset = vi.fn(async (): Promise<EditorResult> => ({ text: text(), previous: { subject: null, body: MINE } }));
    await render([text({ body: MINE, edited: true })], save, reset);
    await act(async () => button("Kembalikan ke teks awal")!.click());
    await wait(30);
    expect(document.activeElement).toBe(area());
    await act(async () => button("Urungkan")!.click());
    await wait(30);
    expect(document.activeElement).toBe(area());
  });

  it("gives an automatic message's email preview the customer reason, never the promo one", async () => {
    const auto = (channel: "whatsapp" | "email") =>
      text({ key: "auto.first_order.santai", channel, subject: channel === "email" ? "Makasih sudah pesan di {{cabang}}" : null, body: "Halo Kak {{nama}}, makasih sudah pesan di {{cabang}}." });
    await render([text(), text({ channel: "email", subject: "Selamat", defaultSubject: "Selamat" }), auto("whatsapp"), auto("email")]);
    const item = [...host.querySelectorAll(".crm-texts-item")].find((b) => b.textContent === "Setelah pesanan pertama") as HTMLButtonElement;
    await act(async () => item.click());
    await act(async () => button("Email")!.click());
    const html = host.querySelector("iframe")!.getAttribute("srcdoc")!;
    expect(html).toContain("Email ini dikirim karena Anda pelanggan Nostro Cafe.");
    expect(html).not.toMatch(/promo/i);
  });
});

describe("a promo subject that names a reward (#676)", () => {
  const email = (subject: string, over: Partial<EditorText> = {}) => text({ channel: "email", subject, defaultSubject: "Kabar dari {{cabang}}", ...over });
  const subjectInput = () => host.querySelector<HTMLInputElement>("input")!;
  async function typeSubject(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(subjectInput(), value);
      subjectInput().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const lock = () => host.querySelector(".crm-texts-lock")?.textContent ?? "";

  it("warns while the owner types it, names the word, and does not save", async () => {
    const save = vi.fn(async (input: { subject: string | null; body: string }): Promise<EditorResult> => ({ text: email(input.subject ?? "", { body: input.body, edited: true }) }));
    await render([text(), email("Kabar dari {{cabang}}")], save);
    await act(async () => button("Email")!.click());
    await typeSubject("Gratis kopi buat {{nama}}");
    await wait(30);
    expect(save).not.toHaveBeenCalled();
    expect(subjectInput().getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector('[role="status"]')!.textContent).toContain("Subjek menyebut 'gratis'. Ganti kata itu.");
    // Fixing it clears the warning and saves.
    await typeSubject("Kabar untuk {{nama}}");
    await wait(30);
    expect(subjectInput().getAttribute("aria-invalid")).toBeNull();
    expect(save).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "email", subject: "Kabar untuk {{nama}}", body: DEFAULT });
  });

  it("names every word of a saved subject on opening (PM CRM, 29 Oct)", async () => {
    await render([text(), email("Diskon gratis buat {{nama}}")]);
    await act(async () => button("Email")!.click());
    expect(lock()).toContain("Subjek ini diganti saat dikirim karena menyebut 'diskon' dan 'gratis'.");
    expect(lock()).toContain("sampai kata-kata itu diganti.");
  });

  it("says on opening that a subject saved before the rule is replaced when it is sent", async () => {
    await render([text(), email("Diskon buat {{nama}}")]);
    await act(async () => button("Email")!.click());
    expect(lock()).toContain("Subjek ini diganti saat dikirim karena menyebut 'diskon'.");
    expect(lock()).toContain("subjek seperti 'Kabar dari Nostro Cafe'");
    expect(lock()).toContain("mengikuti cabang terakhir pelanggan");
    expect(subjectInput().getAttribute("aria-invalid")).toBeNull();
  });

  it("says nothing about a clean subject, or about an account email that may say it", async () => {
    await render([
      text(),
      email("Kabar dari {{cabang}}"),
      text({ key: "auto.tier_upgraded.santai", channel: "email", subject: "Hadiah level baru, {{nama}}", defaultSubject: "Hadiah level baru, {{nama}}", body: "Halo {{nama}}." }),
    ]);
    await act(async () => button("Email")!.click());
    expect(lock()).toBe("");
    const item = [...host.querySelectorAll(".crm-texts-item")].find((b) => b.textContent?.includes("naik level") || b.textContent?.includes("level"));
    if (item) await act(async () => (item as HTMLButtonElement).click());
    expect(lock()).toBe("");
  });
});

describe("Kirim pesan wires the browser copy per merchant (#583)", () => {
  it("passes a draft key with the merchant's slug", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/messages/page.tsx", "utf8")).toContain("draftKey={`crm-texts:${slug}`}");
  });
});

describe("WhatsApp belum tersambung and Kirim tes (#539 PR 2, teks-pesan: OpenWA saja)", () => {
  const targets = { email: "rani@contoh.test", whatsapp: "+6281234567890" };
  const testButton = () => button("Kirim tes") as HTMLButtonElement | undefined;
  const reason = () => host.querySelector("#" + CSS.escape(testButton()!.getAttribute("aria-describedby")!.split(" ")[0]))?.textContent ?? "";

  it("keeps the text editable while WhatsApp is not connected, and holds Kirim tes with the reason", async () => {
    const sendTest = vi.fn();
    await render([text()], vi.fn(), vi.fn(), true, undefined, { offChannels: ["whatsapp"], sendTest, testTargets: targets });
    expect(host.querySelector('[role="note"]')!.textContent).toBe("WhatsApp belum tersambung. Teks tetap bisa diubah dan disimpan. Kirim tes bisa dipakai setelah tersambung.");
    expect(area()).not.toBeNull();
    expect(testButton()!.disabled).toBe(true);
    expect(reason()).toBe("Kirim tes menunggu sampai WhatsApp tersambung.");
    await act(async () => testButton()!.click());
    expect(sendTest).not.toHaveBeenCalled();
  });

  it("shows no such note on a connected channel", async () => {
    await render([text()], vi.fn(), vi.fn(), true, undefined, { offChannels: ["email"], sendTest: vi.fn(), testTargets: targets });
    expect(host.textContent).not.toContain("belum tersambung");
    expect(testButton()!.disabled).toBe(false);
  });

  it("sends the saved text to the person's own number and says where it went", async () => {
    const sendTest = vi.fn(async () => ({ sent: "Tes terkirim ke WhatsApp +6281234567890." }));
    await render([text()], vi.fn(), vi.fn(), true, undefined, { offChannels: [], sendTest, testTargets: targets });
    expect(reason()).toBe("Teks tersimpan dikirim ke WhatsApp +6281234567890 dengan contoh data.");
    await act(async () => testButton()!.click());
    await wait(0);
    expect(sendTest).toHaveBeenCalledWith({ key: "promo.birthday.santai", channel: "whatsapp", nonce: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/) });
    expect(host.textContent).toContain("Tes terkirim ke WhatsApp +6281234567890.");
  });

  it("sends a double click once, with one nonce, and a later click as a new test (Hermes on #594)", async () => {
    let answer: (value: { sent: string }) => void = () => {};
    const sendTest = vi.fn(() => new Promise<{ sent: string }>((resolve) => (answer = resolve)));
    await render([text()], vi.fn(), vi.fn(), true, undefined, { offChannels: [], sendTest, testTargets: targets });
    const first = testButton()!;
    // Two clicks in one tick: the button has not re-rendered as disabled yet.
    await act(async () => {
      first.click();
      first.click();
    });
    expect(sendTest).toHaveBeenCalledTimes(1);
    const nonce = (sendTest.mock.calls[0] as unknown as [{ nonce: string }])[0].nonce;
    await act(async () => answer({ sent: "Tes terkirim." }));
    await act(async () => testButton()!.click());
    expect(sendTest).toHaveBeenCalledTimes(2);
    expect((sendTest.mock.calls[1] as unknown as [{ nonce: string }])[0].nonce).not.toBe(nonce);
  });

  it("keeps the nonce of a send that did not answer, so trying again is the same test", async () => {
    const sendTest = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce({ sent: "Tes terkirim." });
    await render([text()], vi.fn(), vi.fn(), true, undefined, { offChannels: [], sendTest, testTargets: targets });
    await act(async () => testButton()!.click());
    await wait(0);
    expect(host.textContent).toContain("Periksa koneksi");
    await act(async () => testButton()!.click());
    await wait(0);
    const nonces = sendTest.mock.calls.map((call) => (call as [{ nonce: string }])[0].nonce);
    expect(nonces[1]).toBe(nonces[0]);
  });

  it("shows the refusal as written", async () => {
    const sendTest = vi.fn(async () => ({ error: "Sudah 10 tes dalam satu jam. Coba lagi nanti." }));
    await render([text()], vi.fn(), vi.fn(), true, undefined, { offChannels: [], sendTest, testTargets: targets });
    await act(async () => testButton()!.click());
    await wait(0);
    expect(host.querySelector(".crm-texts-test .admin-error")!.textContent).toBe("Sudah 10 tes dalam satu jam. Coba lagi nanti.");
  });

  it("waits for typed words to be saved, so the test is the text the customer gets", async () => {
    const save = vi.fn(async (input: { body: string }): Promise<EditorResult> => ({ text: text({ body: input.body, edited: true }) }));
    // Fake timers, as in the autosave test: the pause must not race a busy CI worker.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await render([text()], save, vi.fn(), true, undefined, { offChannels: [], sendTest: vi.fn(), testTargets: targets });
      await type(MINE);
      expect(testButton()!.disabled).toBe(true);
      expect(reason()).toBe("Tunggu sampai teks tersimpan.");
      await act(async () => void vi.advanceTimersByTime(10));
    } finally {
      vi.useRealTimers();
    }
    await wait(0);
    expect(save).toHaveBeenCalledTimes(1);
    expect(testButton()!.disabled).toBe(false);
  });

  it("asks for the person's own number before a WhatsApp test", async () => {
    await render([text()], vi.fn(), vi.fn(), true, undefined, { offChannels: [], sendTest: vi.fn(), testTargets: { email: "rani@contoh.test", whatsapp: null } });
    expect(testButton()!.disabled).toBe(true);
    expect(reason()).toBe("Tambahkan nomor WhatsApp Anda di Ringkasan harian dan setujui dulu, lalu tes dikirim ke sana.");
  });

  it("has no Kirim tes for an account that can only read", async () => {
    await render([text()], vi.fn(), vi.fn(), false, undefined, { offChannels: ["whatsapp"], sendTest: vi.fn(), testTargets: targets });
    expect(testButton()).toBeUndefined();
    expect(host.textContent).toContain("WhatsApp belum tersambung.");
  });
});

