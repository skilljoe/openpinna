import { recipientRoute } from "../_lib/governance-route.js";
import { openDisclosure } from "../_lib/governance.js";

// POST /api/disclosure/open: what a disclosure link contains (logged).
export const POST = recipientRoute(openDisclosure);
