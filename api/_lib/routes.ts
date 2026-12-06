// Every evidence and disclosure endpoint, by name. The Hobby plan allows 12 functions per
// deployment, so /api/evidence/* and /api/disclosure/* are each served by one function
// (api/evidence/[action].ts, api/disclosure/[action].ts) that looks the action up here.
// URLs and behaviour are the same as one file per endpoint.
import { accessFile, awsStorage, cancelUpload, completeUpload, objectStoreFromS3, s3FromEnv, serveEvidence, signParts, startUpload, verifyNow, workerFromEnv } from "./evidence.js";
import { processJob } from "../../shared/integrity-core.js";
import { derivativeLink, viewerLinks } from "./review.js";
import {
  carryOutDisposal, disclosureFile, disclosureManifest, exportManifest, openDisclosure, placeHold, releaseHold, retryHolds, serveRecipient,
  serviceFromEnv, signerFromEnv, type GovernanceDeps, type RecipientDeps, type Service, type Signer,
} from "./governance.js";

type Handler = (request: Request) => Promise<Response> | Response;
const env = process.env;

// One evidence service connection, signer and integrity-check connection per instance.
let service: Service | null | undefined;
let signer: Signer | null | undefined;
let worker: ReturnType<typeof workerFromEnv> | undefined;
const lazyService = () => (service === undefined ? (service = serviceFromEnv(env)) : service);
const lazySigner = () => (signer === undefined ? (signer = signerFromEnv(env)) : signer);

function memberRoute(handler: (deps: GovernanceDeps, body: Record<string, unknown>) => Promise<unknown>): Handler {
  return (request) => serveEvidence(request, env, (deps, body) => handler({ ...deps, service: lazyService(), signer: lazySigner() }, body));
}
function recipientRoute(handler: (deps: RecipientDeps, body: Record<string, unknown>) => Promise<unknown>): Handler {
  return (request) => serveRecipient(request, () => ({ service: lazyService(), storage: awsStorage(s3FromEnv(env)), signer: lazySigner() }), handler);
}

// GET /api/evidence/signing-key: the public key that signs verification manifests, so anyone can
// compare a manifest's key id with the one this deployment publishes.
function signingKey(): Response {
  const headers = { "content-type": "application/json", "cache-control": "public, max-age=300" };
  try {
    const s = lazySigner();
    if (!s) return new Response(JSON.stringify({ error: "Manifest signing is not configured on this deployment." }), { status: 404, headers });
    return new Response(JSON.stringify({ alg: "Ed25519", key_id: s.keyId, public_key: s.publicKey }), { status: 200, headers });
  } catch {
    return new Response(JSON.stringify({ error: "Manifest signing is misconfigured." }), { status: 503, headers });
  }
}

// POST /api/evidence/verify: the immediate integrity check for files up to EVIDENCE_INLINE_VERIFY_MAX_BYTES.
const verify: Handler = (request) => serveEvidence(request, env, (deps, body) => {
  if (worker === undefined) worker = workerFromEnv(env);
  return verifyNow({
    ...deps,
    worker,
    objects: objectStoreFromS3(s3FromEnv(env)),
    check: processJob,
    inlineMaxBytes: Number(env.EVIDENCE_INLINE_VERIFY_MAX_BYTES || 1024 ** 3),
    budgetMs: Number(env.EVIDENCE_INLINE_VERIFY_BUDGET_MS || 45_000),
  }, body);
});

export const evidenceRoutes: Record<string, { GET?: Handler; POST?: Handler }> = {
  "upload-start": { POST: (r) => serveEvidence(r, env, startUpload) },      // creates the record and its first custody event
  "upload-parts": { POST: (r) => serveEvidence(r, env, signParts) },        // 15-minute part upload links
  "upload-complete": { POST: (r) => serveEvidence(r, env, completeUpload) },
  "upload-cancel": { POST: (r) => serveEvidence(r, env, cancelUpload) },
  "verify": { POST: verify },
  "access": { POST: (r) => serveEvidence(r, env, accessFile) },             // recorded VIEW / DOWNLOAD, 5-minute link
  "hold-place": { POST: memberRoute(placeHold) },
  "hold-release": { POST: memberRoute(releaseHold) },
  "hold-sync": { POST: memberRoute(retryHolds) },
  "dispose": { POST: memberRoute(carryOutDisposal) },
  "manifest": { POST: memberRoute(exportManifest) },
  "signing-key": { GET: signingKey },
  "viewer": { POST: (r) => serveEvidence(r, env, viewerLinks) },          // recorded VIEW, 1-hour playback links
  "derivative": { POST: (r) => serveEvidence(r, env, derivativeLink) },   // recorded view / download of a redacted copy
};

export const disclosureRoutes: Record<string, { GET?: Handler; POST?: Handler }> = {
  "open": { POST: recipientRoute(openDisclosure) },
  "file": { POST: recipientRoute(disclosureFile) },
  "manifest": { POST: recipientRoute(disclosureManifest) },
};

// Dispatches on the last path segment and the method; anything else is a JSON 404 or 405.
export function dispatch(routes: Record<string, { GET?: Handler; POST?: Handler }>, method: "GET" | "POST") {
  return async (request: Request): Promise<Response> => {
    const action = new URL(request.url).pathname.replace(/\/+$/, "").split("/").pop() ?? "";
    const route = Object.hasOwn(routes, action) ? routes[action] : undefined;
    const headers = { "content-type": "application/json", "cache-control": "no-store" };
    if (!route) return new Response(JSON.stringify({ error: "Not found." }), { status: 404, headers });
    const handler = route[method];
    if (!handler) return new Response(JSON.stringify({ error: "Method not allowed." }), { status: 405, headers: { ...headers, allow: Object.keys(route).join(", ") } });
    return handler(request);
  };
}
