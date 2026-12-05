import { recipientRoute } from "../_lib/governance-route.js";
import { disclosureFile } from "../_lib/governance.js";

// POST /api/disclosure/file: a 5-minute link to one disclosed original (logged and in custody).
export const POST = recipientRoute(disclosureFile);
