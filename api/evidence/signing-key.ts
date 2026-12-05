import { currentSigner } from "../_lib/governance-route.js";

// GET /api/evidence/signing-key: the public key that signs verification manifests, so anyone can
// compare a manifest's key id with the one this deployment publishes.
export function GET(): Response {
  const headers = { "content-type": "application/json", "cache-control": "public, max-age=300" };
  try {
    const signer = currentSigner();
    if (!signer) return new Response(JSON.stringify({ error: "Manifest signing is not configured on this deployment." }), { status: 404, headers });
    return new Response(JSON.stringify({ alg: "Ed25519", key_id: signer.keyId, public_key: signer.publicKey }), { status: 200, headers });
  } catch {
    return new Response(JSON.stringify({ error: "Manifest signing is misconfigured." }), { status: 503, headers });
  }
}
