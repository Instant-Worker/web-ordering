import { appManifest } from "@/lib/pwa-manifest";

export function GET() {
  return Response.json(appManifest("Servana Studio", "/admin", "/admin"), { headers: { "content-type": "application/manifest+json" } });
}
