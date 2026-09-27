import type { Metadata } from "next";
import { IntegrationsPage } from "@/components/marketing/IntegrationsPage";
import { siteCopy } from "@/lib/marketing/content";
import { siteMetadata } from "@/lib/marketing/metadata";

const copy = siteCopy.en.integrations;

export const metadata: Metadata = siteMetadata("en", { kind: "integrations" }, copy.metaTitle, copy.metaDescription);

export default function Page() {
  return <IntegrationsPage locale="en" />;
}
