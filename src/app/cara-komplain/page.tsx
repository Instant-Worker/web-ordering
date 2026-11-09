import type { Metadata } from "next";
import { connection } from "next/server";
import { LegalPage } from "@/components/marketing/LegalPage";
import { legalCopy } from "@/lib/marketing/legal";
import { siteMetadata } from "@/lib/marketing/metadata";

const copy = legalCopy.id.complaint;

export const metadata: Metadata = siteMetadata("id", { kind: "legal", doc: "complaint" }, copy.metaTitle, copy.metaDescription);

export default async function Page() {
  // The sales contact comes from the server's environment at request time, not from the build.
  await connection();
  return <LegalPage locale="id" doc="complaint" />;
}
