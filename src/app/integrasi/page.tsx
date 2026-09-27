import type { Metadata } from "next";
import { IntegrationsPage } from "@/components/marketing/IntegrationsPage";
import { siteCopy } from "@/lib/marketing/content";
import { siteMetadata } from "@/lib/marketing/metadata";

const copy = siteCopy.id.integrations;

export const metadata: Metadata = siteMetadata("id", { kind: "integrations" }, copy.metaTitle, copy.metaDescription);

export default function Page() {
  return <IntegrationsPage locale="id" />;
}
