import { memberRoute } from "../_lib/governance-route.js";
import { carryOutDisposal } from "../_lib/governance.js";

// POST /api/evidence/dispose: carry out a disposal that two people approved (admins only).
export const POST = memberRoute(carryOutDisposal);
