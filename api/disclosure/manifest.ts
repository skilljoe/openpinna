import { recipientRoute } from "../_lib/governance-route.js";
import { disclosureManifest } from "../_lib/governance.js";

// POST /api/disclosure/manifest: the signed verification manifest for a disclosure (logged).
export const POST = recipientRoute(disclosureManifest);
