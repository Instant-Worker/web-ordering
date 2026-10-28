// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TemplateEditor } from "@/app/admin/(app)/m/[merchant]/crm/_ui/TemplateEditor";

/*
 * Kirim pesan › Isi pesan (the campaign form's text), #676: a promo email's subject that names a reward
 * is warned about while the owner types, with the word the server's refusal names. An account email may say it.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("server-only", () => ({}));

let root: Root | null = null;
let host: HTMLElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});

async function mount(purpose: "marketing" | "transactional", subject = "", seed = true) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // The page puts the purpose select in the same form, ahead of the editor.
  await act(async () =>
    root!.render(
      createElement(
        "form",
        null,
        createElement("select", { name: "purpose", defaultValue: purpose }, createElement("option", { value: "marketing" }, "Promo"), createElement("option", { value: "transactional" }, "Akun")),
        createElement(TemplateEditor, { variables: [{ key: "nama", label: "Nama tamu", example: "Rani" }], defaultBody: "Halo {{nama}}, ", defaultChannel: "email", defaultSubject: subject, ...(seed ? { defaultPurpose: purpose } : {}) }),
      ),
    ),
  );
}
const subject = () => host.querySelector<HTMLInputElement>('input[name="subject"]')!;
async function typeSubject(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(subject(), value);
    subject().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const warning = () => host.querySelector('[role="alert"]')?.textContent ?? null;

describe("the campaign form's subject (#676)", () => {
  it("warns while typing a promo subject that names a reward, and clears when it is fixed", async () => {
    await mount("marketing");
    await typeSubject("Diskon akhir pekan");
    expect(warning()).toBe("Subjek menyebut 'diskon'. Ganti kata itu.");
    expect(subject().getAttribute("aria-invalid")).toBe("true");
    expect(subject().getAttribute("aria-describedby")).toBe(host.querySelector('[role="alert"]')!.id);
    await typeSubject("Akhir pekan di Nostro");
    expect(warning()).toBeNull();
    expect(subject().getAttribute("aria-invalid")).toBeNull();
  });

  it("follows the form's purpose: an account email may say it, and switching back warns again", async () => {
    await mount("transactional");
    await typeSubject("Hadiah level baru");
    expect(warning()).toBeNull();
    const select = host.querySelector<HTMLSelectElement>('select[name="purpose"]')!;
    await act(async () => {
      select.value = "marketing";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(warning()).toBe("Subjek menyebut 'hadiah'. Ganti kata itu.");
  });

  it("knows the saved purpose on the first paint: an account template with a word in its subject shows no warning, a promo one does", async () => {
    await mount("transactional", "Hadiah level baru");
    expect(warning()).toBeNull();
    await act(async () => root?.unmount());
    host.remove();
    await mount("marketing", "Hadiah level baru");
    expect(warning()).toBe("Subjek menyebut 'hadiah'. Ganti kata itu.");
  });

  it("renders the first paint (the server's too) by the saved purpose, before any effect runs", () => {
    const html = (purpose: "marketing" | "transactional") =>
      renderToString(createElement(TemplateEditor, { variables: [], defaultBody: "Halo", defaultChannel: "email", defaultSubject: "Hadiah level baru", defaultPurpose: purpose }));
    expect(html("transactional")).not.toContain("Subjek menyebut");
    expect(html("marketing")).toContain("Subjek menyebut &#x27;hadiah&#x27;");
  });
});
