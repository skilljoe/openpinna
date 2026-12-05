import { memberRoute } from "../_lib/governance-route.js";
import { placeHold } from "../_lib/governance.js";

// POST /api/evidence/hold-place: place a legal hold on a case or item, then lock the stored files in storage.
export const POST = memberRoute(placeHold);
