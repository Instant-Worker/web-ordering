import type { Metadata } from "next";
import { connection } from "next/server";
import { DemoPage } from "@/components/marketing/DemoPage";
import { siteCopy } from "@/lib/marketing/content";
import { readSalesContact } from "@/lib/marketing/demo-request";
import { siteMetadata } from "@/lib/marketing/metadata";

const copy = siteCopy.en.demo;

export const metadata: Metadata = siteMetadata("en", { kind: "demo" }, copy.metaTitle, copy.metaDescription);

export default async function Page() {
  // The sales contact comes from the server's environment at request time, not from the build.
  await connection();
  return <DemoPage locale="en" contact={readSalesContact()} />;
}
