import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { ServanaLogo } from "@/components/brand/ServanaLogo";
import manifest from "@/app/manifest";
import { GET as adminManifest } from "@/app/admin/manifest.webmanifest/route";
import { GET as orderManifest } from "@/app/order/[tenantSlug]/manifest.webmanifest/route";

const svgs = [
  "public/brand/servana-horizontal-terang.svg",
  "public/brand/servana-horizontal-gelap.svg",
  "public/brand/servana-lambang-terang.svg",
  "public/brand/servana-lambang-gelap.svg",
  "src/app/icon.svg",
];
const pngs = ["public/brand/og.png", "public/icons/android-192.png", "public/icons/android-512.png", "public/icons/android-maskable-512.png", "src/app/apple-icon.png"];

describe("Servana logo assets (ORD2-17)", () => {
  it.each(svgs)("%s carries no metadata, script or external reference", (file) => {
    expect(readFileSync(file, "utf8")).not.toMatch(/c2pa|<metadata|<script|<image|href=|onload|<!--/i);
  });

  it.each(pngs)("%s carries no C2PA or XMP chunk", (file) => {
    expect(readFileSync(file).toString("latin1")).not.toMatch(/caBX|c2pa|jumbf|xmp/i);
  });

  it("keeps the tomato dot colour in every logo", () => {
    for (const file of svgs) expect(readFileSync(file, "utf8")).toContain("#D9532B");
  });

  it("names the logo Servana and picks the file by tone", () => {
    const light = renderToStaticMarkup(createElement(ServanaLogo, { height: 28 }));
    expect(light).toContain('alt="Servana"');
    expect(light).toContain("/brand/servana-horizontal-terang.svg");
    expect(renderToStaticMarkup(createElement(ServanaLogo, { kind: "lambang", tone: "gelap", height: 48 }))).toContain("/brand/servana-lambang-gelap.svg");
  });

  it("serves the favicon, iOS icon and manifest icons from files that exist", () => {
    expect(existsSync("src/app/favicon.ico")).toBe(true);
    const icons = manifest().icons ?? [];
    expect(icons.some((icon) => icon.purpose === "maskable")).toBe(true);
    for (const icon of icons) expect(existsSync(`public${icon.src}`)).toBe(true);
  });

  it("gives each app its own start page and scope", async () => {
    expect(manifest()).toMatchObject({ start_url: "/", scope: "/" });
    expect(await adminManifest().json()).toMatchObject({ start_url: "/admin", scope: "/admin" });
    const order = await orderManifest(new Request("http://x"), { params: Promise.resolve({ tenantSlug: "nostro" }) });
    expect(order.headers.get("content-type")).toBe("application/manifest+json");
    expect(await order.json()).toMatchObject({ start_url: "/order/nostro", scope: "/order/nostro" });
  });

  it("keeps 16, 32 and 48 px entries in favicon.ico", () => {
    const ico = readFileSync("src/app/favicon.ico");
    const count = ico.readUInt16LE(4);
    expect(Array.from({ length: count }, (_, i) => ico[6 + 16 * i])).toEqual([16, 32, 48]);
    expect(ico.toString("latin1")).not.toMatch(/c2pa|jumbf|xmp/i);
  });
});
