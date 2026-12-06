// Chain-of-custody and manifest verification, shared by the browser workspace, the /verify page,
// the API (manifest signing) and the offline command-line verifier (tools/verify-manifest.ts).
// It has no dependencies beyond the standard Web Crypto API, so the same code runs everywhere.
//
// Custody hashes are recomputed exactly as the database computes them:
//   Version 1: private.custody_hash_input (supabase/migrations/20261204010000_custody_hash_canonical.sql)
//   Version 2: private.custody_hash_input_v2 (supabase/migrations/20261205000100_evidence_core.sql),
//              which adds the chain position, a named system actor and the file's SHA-256, and
//              length-prefixes the note so no note can shift the fields after it.

export type HashableEntry = {
  evidence_id: string;
  actor_id: string | null;
  action: string;
  note: string | null;
  prev_hash: string | null;
  hash_signature: string;
  created_at: string;
  hash_version?: number | null;
  chain_index?: number | null;
  actor_label?: string | null;
  file_sha256?: string | null;
};

// Turns any Postgres/PostgREST timestamptz text into the fixed form the database hashes:
// UTC, microsecond precision, e.g. 2026-12-04T15:04:05.123456Z.
export function canonicalTimestamp(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value.trim());
  if (!m) throw new Error(`Unrecognized timestamp: ${value}`);
  const [, y, mo, d, h, mi, s, frac = "", zone] = m;
  let offsetMinutes = 0;
  if (zone !== "Z") {
    const sign = zone[0] === "-" ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || "0"));
  }
  const utcMs = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) - offsetMinutes * 60_000;
  return `${new Date(utcMs).toISOString().slice(0, 19)}.${frac.padEnd(6, "0")}Z`;
}

const utf8 = (s: string) => new TextEncoder().encode(s);

export function hashInput(e: HashableEntry): string {
  if ((e.hash_version ?? 1) >= 2) {
    const note = e.note ?? "";
    return ["v2", e.prev_hash ?? "", e.evidence_id, String(e.chain_index ?? 0), e.actor_id ?? "", e.actor_label ?? "", e.action,
      `${utf8(note).length}:${note}`, e.file_sha256 ?? "", canonicalTimestamp(e.created_at)].join("|");
  }
  return [e.prev_hash ?? "", e.evidence_id, e.actor_id ?? "", e.action, e.note ?? "", canonicalTimestamp(e.created_at)].join("|");
}

export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(text: string | Uint8Array): Promise<string> {
  const data = typeof text === "string" ? utf8(text) : text;
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource)));
}

export type LinkCheck = { linked: boolean; hashMatches: boolean };

// For each entry, in chain order (chain_index, which equals sequence order for version 1): does it
// point at the previous entry, and does its stored hash equal the hash recomputed from its own
// fields? A change to any field, or a removed or reordered event, makes one of these false.
export async function verifyEntries(entries: HashableEntry[]): Promise<LinkCheck[]> {
  return Promise.all(entries.map(async (e, i) => ({
    linked: (i === 0 ? e.prev_hash === null : e.prev_hash === entries[i - 1].hash_signature)
      && (e.chain_index == null || e.chain_index === i),
    hashMatches: (await sha256Hex(hashInput(e))) === e.hash_signature,
  })));
}

// Verification manifests ----------------------------------------------------------------------
// A manifest lists items with their verified SHA-256 and complete custody chain. The API signs it
// with Ed25519 over canonicalJson(manifest without "signature").
//   openpinna-manifest/1: phase 2.
//   openpinna-manifest/2: each item also lists its rendered redacted copies; in a disclosure manifest
//   each item says which file the recipient received (disclosed_file): the original, or a redacted
//   copy with the specification it was rendered from.

export type ManifestEvent = {
  chain_index: number;
  hash_version: number;
  action: string;
  actor_id: string | null;
  actor_label: string | null;
  actor_name?: string | null;
  note: string | null;
  file_sha256: string | null;
  prev_hash: string | null;
  hash_signature: string;
  created_at: string;
};
export type ManifestItem = {
  evidence_id: string;
  title: string;
  case_number: string | null;
  original_filename: string | null;
  mime_type: string | null;
  kind: string | null;
  size_bytes: number | null;
  captured_at: string | null;
  source_device: string | null;
  status: string;
  device_sha256: string;
  verified_sha256: string | null;
  verified_at: string | null;
  custody: ManifestEvent[];
  redacted_copies?: RedactedCopy[];
  disclosed_file?: DisclosedFile | null;
};
export type RedactedCopy = {
  derivative_id: string; redaction_id: string; title: string; sha256: string; size_bytes: number; mime_type: string;
  spec_sha256: string | null; rendered_at: string | null; disposed: boolean;
};
export type DisclosedFile =
  | { kind: "original"; sha256: string | null }
  | { kind: "redacted"; derivative_id: string; redaction_id: string; sha256: string; size_bytes: number; mime_type: string; filename: string;
      source_sha256: string; spec: unknown; spec_sha256: string | null; rendered_at: string | null };
export const MANIFEST_FORMATS = ["openpinna-manifest/1", "openpinna-manifest/2"] as const;
export type ManifestSignature = { alg: "Ed25519"; key_id: string; public_key: string; value: string };
export type Manifest = {
  format: (typeof MANIFEST_FORMATS)[number];
  generated_at: string;
  organization: string | null;
  case: { id: string; case_number: string; title: string } | null;
  disclosure: Record<string, unknown> | null;
  items: ManifestItem[];
  signature?: ManifestSignature | null;
};

// Canonical JSON (RFC 8785 style for the values a manifest holds): object keys sorted by code
// unit, no whitespace, strings and numbers as JSON.stringify writes them. Non-finite numbers and
// undefined values are refused, so two implementations cannot disagree on them.
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Manifests cannot contain non-finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  throw new Error(`Manifests cannot contain ${typeof value} values`);
}

export function signedBytes(manifest: Manifest): Uint8Array {
  const { signature: _ignored, ...body } = manifest;
  return utf8(canonicalJson(body));
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// Key id: the first 16 hex characters of the SHA-256 of the raw 32-byte public key.
export async function keyIdFor(publicKey: Uint8Array): Promise<string> {
  return (await sha256Hex(publicKey)).slice(0, 16);
}

export async function verifyEd25519(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  const key = await crypto.subtle.importKey("raw", publicKey as BufferSource, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "Ed25519" }, key, signature as BufferSource, message as BufferSource);
}

export type ItemReport = {
  evidence_id: string;
  title: string;
  filename: string | null;
  expected_sha256: string | null;
  // "redacted" when the recipient received a redacted copy; expected_sha256 is then the copy's.
  disclosed: "original" | "redacted";
  events: number;
  chain_intact: boolean;
  file: "match" | "differs" | "not checked";
  problems: string[];
};
export type ManifestReport = {
  ok: boolean;
  signature: "valid" | "invalid" | "unsigned";
  key_id: string | null;
  problems: string[];
  items: ItemReport[];
};

// Checks a manifest without trusting OpenPinna: the signature (when present), every custody hash
// and link, and that the verified hash appears in the chain. When file hashes are supplied (by
// evidence id), each is compared with the verified SHA-256. A caller who has the publisher's key
// id from another source should compare it with report.key_id.
export async function verifyManifest(manifest: Manifest, fileHashes: Record<string, string> = {}): Promise<ManifestReport> {
  const problems: string[] = [];
  if (!MANIFEST_FORMATS.includes(manifest?.format)) problems.push("This is not an OpenPinna manifest (format openpinna-manifest/1 or /2).");
  let signature: ManifestReport["signature"] = "unsigned";
  let keyId: string | null = null;
  if (manifest?.signature) {
    try {
      const pub = fromBase64(manifest.signature.public_key);
      keyId = await keyIdFor(pub);
      const ok = manifest.signature.alg === "Ed25519" && keyId === manifest.signature.key_id
        && await verifyEd25519(pub, signedBytes(manifest), fromBase64(manifest.signature.value));
      signature = ok ? "valid" : "invalid";
    } catch {
      signature = "invalid";
    }
    if (signature === "invalid") problems.push("The signature does not match the manifest. It was changed after signing, or signed with another key.");
  }

  const items: ItemReport[] = [];
  for (const item of Array.isArray(manifest?.items) ? manifest.items : []) {
    const itemProblems: string[] = [];
    const entries: HashableEntry[] = (item.custody ?? []).map((e) => ({ ...e, evidence_id: item.evidence_id }));
    const checks = await verifyEntries(entries);
    checks.forEach((c, i) => {
      if (!c.linked) itemProblems.push(`Event ${i + 1} does not link to the event before it.`);
      if (!c.hashMatches) itemProblems.push(`Event ${i + 1} (${entries[i].action}) does not match its own hash.`);
    });
    const expected = item.verified_sha256;
    if (item.status === "verified" || item.status === "disposed") {
      if (!expected) itemProblems.push("No server-verified SHA-256 is recorded.");
      else if (!entries.some((e) => e.action === "HASH_VERIFIED" && e.file_sha256 === expected)) {
        itemProblems.push("The verified SHA-256 does not appear in a HASH_VERIFIED custody event.");
      }
    } else if (item.status === "mismatch") {
      itemProblems.push("The stored file did not match what the uploading device sent (recorded as HASH_MISMATCH).");
    }
    // A redacted copy must be accounted for in the original's own chain: a REDACTION_CREATED event,
    // written by the media worker from the verified original, naming this copy, its SHA-256 and the
    // SHA-256 of the specification, which must also match the specification in the manifest.
    let disclosedSha = expected;
    let filename = item.original_filename;
    const d = item.disclosed_file;
    if (d && d.kind === "redacted") {
      disclosedSha = d.sha256;
      filename = d.filename ?? filename;
      const note = `Redacted copy ${d.derivative_id} rendered from redaction ${d.redaction_id} (spec sha256 ${d.spec_sha256}): sha256 ${d.sha256}, `;
      const event = entries.find((e) => e.action === "REDACTION_CREATED" && (e.note ?? "").startsWith(note));
      if (!event) itemProblems.push("The redacted copy is not recorded in the item's chain of custody.");
      else {
        if (event.actor_label !== "system:media-worker") itemProblems.push("The redacted copy was not recorded by the OpenPinna media worker.");
        if (!expected || event.file_sha256 !== expected || d.source_sha256 !== expected) itemProblems.push("The redacted copy was not made from the verified original.");
      }
      let specHash: string | null = null;
      try { specHash = await sha256Hex(canonicalJson(d.spec)); } catch { specHash = null; }
      if (!d.spec_sha256 || specHash !== d.spec_sha256) itemProblems.push("The redaction specification in the manifest does not match its recorded SHA-256.");
    } else if (d && d.kind === "original" && d.sha256 !== expected) {
      itemProblems.push("The disclosed file's SHA-256 differs from the verified original's.");
    }
    let file: ItemReport["file"] = "not checked";
    const supplied = fileHashes[item.evidence_id];
    if (supplied) {
      file = disclosedSha && supplied.toLowerCase() === disclosedSha ? "match" : "differs";
      if (file === "differs") itemProblems.push(`The file supplied has SHA-256 ${supplied}, not ${disclosedSha ?? "a verified value"}.`);
    }
    items.push({
      evidence_id: item.evidence_id, title: item.title, filename, expected_sha256: disclosedSha, disclosed: d?.kind === "redacted" ? "redacted" : "original",
      events: entries.length, chain_intact: checks.every((c) => c.linked && c.hashMatches), file, problems: itemProblems,
    });
  }
  if (!items.length) problems.push("The manifest lists no items.");
  const ok = !problems.length && signature !== "invalid" && items.every((i) => i.chain_intact && i.file !== "differs" && (i.problems.length === 0));
  return { ok, signature, key_id: keyId, problems, items };
}
