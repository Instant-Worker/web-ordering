import { advanceResponse } from "@/server/kds/screen-http";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return advanceResponse(request);
}
