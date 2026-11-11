import { sql } from "kysely";
import { getDb } from "@/server/db/client";
import { captureServerError } from "@/server/telemetry/posthog";

// An external uptime checker can verify both the app process and its database connection here.
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await getDb().selectNoFrom(sql<number>`1`.as("ready")).executeTakeFirst();
    return Response.json({ status: "ok" });
  } catch (error) {
    captureServerError(error, { service: "platform", tags: { check: "health" } });
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}
