import { dispatch, evidenceRoutes } from "../_lib/routes.js";

// /api/evidence/<action>: every evidence endpoint in one function (see api/_lib/routes.ts).
export const config = { maxDuration: 60 };
export const GET = dispatch(evidenceRoutes, "GET");
export const POST = dispatch(evidenceRoutes, "POST");
