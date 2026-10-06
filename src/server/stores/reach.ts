import "server-only";
import { cache } from "react";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "./access";

/**
 * `accessibleStoreIds` once per request: the merchant layout and the page under it (reports, the home
 * page's performance card) both need it, and should not read the same rows twice.
 */
export const storeReach = cache((merchantId: string, membershipId: string | null) => accessibleStoreIds(getDb(), merchantId, membershipId));
