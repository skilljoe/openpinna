import { disclosureRoutes, dispatch } from "../_lib/routes.js";

// /api/disclosure/<action>: the disclosure recipient endpoints in one function (see api/_lib/routes.ts).
export const GET = dispatch(disclosureRoutes, "GET");
export const POST = dispatch(disclosureRoutes, "POST");
