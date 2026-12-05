import { memberRoute } from "../_lib/governance-route.js";
import { exportManifest } from "../_lib/governance.js";

// POST /api/evidence/manifest: a signed verification manifest for a case (recorded as an export).
export const POST = memberRoute(exportManifest);
