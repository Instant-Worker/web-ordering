import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { counterLivePort } from "./src/lib/counter/live-port";
import { handleSourceMapUploadError } from "./src/lib/telemetry/source-map-upload";

/**
 * Where dish photos are served from (see readS3Config), so guest pages can resize them for each
 * screen. Read when the app is built: set STORAGE_PUBLIC_BASE_URL in the build environment too.
 */
function photoOrigin(): URL | null {
  const endpoint = process.env.STORAGE_S3_ENDPOINT?.trim();
  const bucket = process.env.STORAGE_S3_BUCKET?.trim();
  const base = process.env.STORAGE_PUBLIC_BASE_URL?.trim() || (endpoint && bucket ? `${endpoint.replace(/\/+$/, "")}/${bucket}` : "");
  if (!base) return null;
  try {
    return new URL(`${base.replace(/\/+$/, "")}/**`);
  } catch {
    return null;
  }
}

const photos = photoOrigin();

const nextConfig: NextConfig = {
  output: "standalone",
  // The menu book fonts are read from disk at run time (ROB-14); the file tracer cannot see a path built with process.cwd().
  outputFileTracingIncludes: {
    "/api/internal/crm/tick": ["./src/server/order/wa/fonts/*.woff"],
    "/admin/m/\\[merchant\\]/kak-servi": ["./src/server/order/wa/fonts/*.woff"],
  },
  images: {
    remotePatterns: photos ? [photos] : [],
    // Local development serves photos from a bucket on localhost, which Next refuses by default.
    dangerouslyAllowLocalIP: process.env.NODE_ENV === "development",
  },
  // The Counter live socket (ADR-027): Next proxies the WebSocket upgrade to the live server that
  // src/instrumentation.ts starts in this process. Before the filesystem, so the API catch-all route never sees it.
  async rewrites() {
    return {
      beforeFiles: [{ source: "/api/counter/v1/live", destination: `http://127.0.0.1:${counterLivePort()}/live` }],
      afterFiles: [],
      fallback: [],
    };
  },
  experimental: {
    serverActions: {
      // AI menu import (10 MB of photos/PDFs, see MENU_FILES_MAX_BYTES) and dish photos (up to 10 MB each)
      // are checked by the actions themselves, which answer with a sentence. The body limit sits above
      // them so that a photo straight from a 50 MP phone camera (about 24 MB) reaches that check
      // instead of failing in the framework with a 500 and no message (#263).
      bodySizeLimit: "32mb",
    },
  },
};

/*
 * Sentry (docs/TELEMETRY.md). Servana's Sentry account is org `pt-mitra-harmoni-solusidno`, project
 * `servana` on sentry.io; SENTRY_ORG and SENTRY_PROJECT override them. Source maps are uploaded only
 * when SENTRY_AUTH_TOKEN is set in the build environment (or in a git-ignored .env.sentry-build-plugin);
 * otherwise the build makes no network calls to Sentry. Uploaded maps are deleted from the output so
 * browsers never receive them.
 */
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim() || undefined;

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG?.trim() || "pt-mitra-harmoni-solusidno",
  project: process.env.SENTRY_PROJECT?.trim() || "servana",
  authToken: sentryAuthToken,
  silent: !process.env.CI,
  telemetry: false,
  widenClientFileUpload: true,
  // No tunnelRoute: its rewrite forwards to any Sentry org. src/app/monitoring/route.ts forwards to ours only.
  sourcemaps: { disable: !sentryAuthToken, deleteSourcemapsAfterUpload: true },
  // A rejected token fails the build; a Sentry outage only warns (src/lib/telemetry/source-map-upload.ts).
  errorHandler: handleSourceMapUploadError,
});
