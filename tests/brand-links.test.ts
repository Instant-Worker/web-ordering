import { describe, expect, it } from "vitest";
import { brandLinks } from "@/lib/brand/links";

const none = { instagram: null, tiktok: null, whatsapp: null, websiteUrl: null, mapsUrl: null };

describe("brandLinks", () => {
  it("builds guest links in a fixed order from what Studio stores", () => {
    const links = brandLinks({
      instagram: "nostro.cafe",
      tiktok: "nostrocafe",
      whatsapp: "6281234567890",
      websiteUrl: "https://www.nostro.id/",
      mapsUrl: "https://maps.app.goo.gl/abc123",
    });
    expect(links).toEqual([
      { kind: "instagram", href: "https://www.instagram.com/nostro.cafe/", label: "@nostro.cafe" },
      { kind: "tiktok", href: "https://www.tiktok.com/@nostrocafe", label: "@nostrocafe" },
      { kind: "whatsapp", href: "https://wa.me/6281234567890", label: "+6281234567890" },
      { kind: "website", href: "https://www.nostro.id/", label: "nostro.id" },
      { kind: "maps", href: "https://maps.app.goo.gl/abc123", label: "maps.app.goo.gl" },
    ]);
  });

  it("returns nothing when the merchant set no links", () => {
    expect(brandLinks(none)).toEqual([]);
  });

  it("drops values that would make a broken or unsafe link", () => {
    expect(
      brandLinks({
        instagram: "@nostro",
        tiktok: "nostro/../evil",
        whatsapp: "081234567890",
        websiteUrl: "javascript:alert(1)",
        mapsUrl: "http://maps.example.com",
      }),
    ).toEqual([]);
  });
});
