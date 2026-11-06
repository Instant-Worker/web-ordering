import { appManifest } from "@/lib/pwa-manifest";

export async function GET(_request: Request, { params }: { params: Promise<{ tenantSlug: string }> }) {
  const base = `/order/${encodeURIComponent((await params).tenantSlug)}`;
  return Response.json(appManifest("Servana", base, base), { headers: { "content-type": "application/manifest+json" } });
}
