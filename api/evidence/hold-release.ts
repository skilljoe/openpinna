import { memberRoute } from "../_lib/governance-route.js";
import { releaseHold } from "../_lib/governance.js";

// POST /api/evidence/hold-release: release a legal hold (admins), then unlock files no other hold covers.
export const POST = memberRoute(releaseHold);
