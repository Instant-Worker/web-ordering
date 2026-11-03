import { describe, expect, it } from "vitest";
import { receiptNotFoundPage } from "@/lib/receipts/not-found-page";

describe("receipt 404 page (#725)", () => {
  const html = receiptNotFoundPage("nostro");

  it("is a branded Indonesian page with a language, a title and a way back to the menu", () => {
    expect(html).toContain('<html lang="id">');
    expect(html).toContain("<title>Struk tidak ditemukan</title>");
    expect(html).toContain('href="/order/nostro"');
    expect(html).toContain('name="viewport"');
  });

  it("never lets the slug break out of the link", () => {
    expect(receiptNotFoundPage('x"><script>')).not.toContain("<script>");
  });
});
