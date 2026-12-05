import { memberRoute } from "../_lib/governance-route.js";
import { retryHolds } from "../_lib/governance.js";

// POST /api/evidence/hold-sync: retry storage legal holds that are still pending.
export const POST = memberRoute(retryHolds);
