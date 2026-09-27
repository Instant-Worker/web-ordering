import type { Metadata } from "next";
import { HomePage } from "@/components/marketing/HomePage";
import { siteCopy } from "@/lib/marketing/content";
import { siteMetadata } from "@/lib/marketing/metadata";

const copy = siteCopy.en.home;

export const metadata: Metadata = siteMetadata("en", { kind: "home" }, copy.metaTitle, copy.metaDescription);

export default function Page() {
  return <HomePage locale="en" />;
}
