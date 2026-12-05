// Shared wiring for the governance routes: one evidence service connection and signer per instance.
import { awsStorage, s3FromEnv, serveEvidence } from "./evidence.js";
import { serveRecipient, serviceFromEnv, signerFromEnv, type GovernanceDeps, type RecipientDeps, type Service, type Signer } from "./governance.js";

let service: Service | null | undefined;
let signer: Signer | null | undefined;
const env = process.env;
const lazyService = () => (service === undefined ? (service = serviceFromEnv(env)) : service);
const lazySigner = () => (signer === undefined ? (signer = signerFromEnv(env)) : signer);

export function memberRoute(handler: (deps: GovernanceDeps, body: Record<string, unknown>) => Promise<unknown>) {
  return (request: Request) => serveEvidence(request, env, (deps, body) => handler({ ...deps, service: lazyService(), signer: lazySigner() }, body));
}

export function recipientRoute(handler: (deps: RecipientDeps, body: Record<string, unknown>) => Promise<unknown>) {
  return (request: Request) => serveRecipient(request, () => ({ service: lazyService(), storage: awsStorage(s3FromEnv(env)), signer: lazySigner() }), handler);
}

export const currentSigner = lazySigner;
