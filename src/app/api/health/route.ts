import { sql } from "kysely";
import { getDb } from "@/server/db/client";
import { captureServerError } from "@/server/telemetry/posthog";

// An external uptime checker can verify both the app process and its database connection here. `commit` names the build that
// answers (set at image build by scripts/deploy-coolify.sh); it is left out when the image was built another way.
const COMMIT = /^[0-9a-f]{7,40}$/.exec(process.env.APP_COMMIT ?? "")?.[0];
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await getDb().selectNoFrom(sql<number>`1`.as("ready")).executeTakeFirst();
    return Response.json(COMMIT ? { status: "ok", commit: COMMIT } : { status: "ok" });
  } catch (error) {
    captureServerError(error, { service: "platform", tags: { check: "health" } });
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}
