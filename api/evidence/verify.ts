import { objectStoreFromS3, s3FromEnv, serveEvidence, verifyNow, workerFromEnv } from "../_lib/evidence.js";
import { processJob } from "../../shared/integrity-core.js";

// POST /api/evidence/verify: run the independent integrity check for a just-completed upload
// at once (files up to EVIDENCE_INLINE_VERIFY_MAX_BYTES, default 1 GiB). Larger files, and any
// deployment without INTEGRITY_DATABASE_URL, wait for the long-running worker.
export const config = { maxDuration: 60 };

let worker: ReturnType<typeof workerFromEnv> | undefined;

export function POST(request: Request): Promise<Response> {
  const env = process.env;
  return serveEvidence(request, env, (deps, body) => {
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
}
