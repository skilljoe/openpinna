// Offline verifier for OpenPinna verification manifests. Needs only Node.js 22 or later; it makes
// no network requests and trusts nothing from OpenPinna except what it can recompute.
//
//   node --experimental-strip-types tools/verify-manifest.ts manifest.json [file or folder ...]
//   node --experimental-strip-types tools/verify-manifest.ts manifest.json ./disclosure --key-id 1a2b3c4d5e6f7a8b
//
// It checks the Ed25519 signature, recomputes every custody hash and link, and, for each file you
// give it, compares its SHA-256 with the verified value. Files are matched to items by file name.
// Pass --key-id with the key id the publisher gave you through another channel (for example the
// value at https://openpinna.ca/api/evidence/signing-key) to confirm who signed the manifest.
// Exit code 0 means every check passed.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { verifyManifest, type Manifest } from "../shared/custody.ts";

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function listFiles(path: string): Promise<string[]> {
  const info = await stat(path);
  if (!info.isDirectory()) return [path];
  const out: string[] = [];
  for (const name of await readdir(path)) out.push(...(await listFiles(join(path, name))));
  return out;
}

async function main(argv: string[]): Promise<number> {
  const args = [...argv];
  const keyFlag = args.indexOf("--key-id");
  const expectedKey = keyFlag >= 0 ? args.splice(keyFlag, 2)[1] : null;
  const [manifestPath, ...paths] = args;
  if (!manifestPath) {
    console.error("Usage: node --experimental-strip-types tools/verify-manifest.ts manifest.json [file or folder ...] [--key-id <id>]");
    return 2;
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
  const byName = new Map<string, string[]>();
  for (const item of manifest.items ?? []) {
    const name = (item.disclosed_file?.kind === "redacted" ? item.disclosed_file.filename : item.original_filename) ?? "";
    byName.set(name, [...(byName.get(name) ?? []), item.evidence_id]);
  }
  const fileHashes: Record<string, string> = {};
  const unmatched: string[] = [];
  for (const p of paths) {
    for (const file of await listFiles(p)) {
      const ids = byName.get(basename(file));
      if (!ids?.length) { unmatched.push(file); continue; }
      const sha = await sha256File(file);
      for (const id of ids) fileHashes[id] = sha;
    }
  }

  const report = await verifyManifest(manifest, fileHashes);
  const keyOk = expectedKey ? report.key_id === expectedKey : null;
  const line = (ok: boolean, text: string) => console.log(`${ok ? "PASS" : "FAIL"}  ${text}`);
  console.log(`OpenPinna manifest: ${manifest.organization ?? "unknown organization"}, case ${manifest.case?.case_number ?? "?"}, generated ${manifest.generated_at}`);
  if (report.signature === "unsigned") console.log("NOTE  The manifest is not signed. Hashes and chains are still checked below.");
  else line(report.signature === "valid", `Signature (Ed25519, key id ${report.key_id ?? "unknown"})`);
  if (keyOk !== null) line(keyOk, `Signing key matches the key id you supplied (${expectedKey})`);
  for (const p of report.problems) line(false, p);
  for (const item of report.items) {
    line(item.chain_intact && item.problems.length === 0 && item.file !== "differs",
      `${item.title} (${item.filename ?? item.evidence_id}${item.disclosed === "redacted" ? ", redacted copy" : ""}): ${item.events} custody events, chain ${item.chain_intact ? "intact" : "BROKEN"}, file ${item.file}`);
    for (const p of item.problems) console.log(`        ${p}`);
  }
  for (const f of unmatched) console.log(`NOTE  ${f} is not named in this manifest and was not checked.`);
  const ok = report.ok && keyOk !== false;
  console.log(ok ? "\nAll checks passed." : "\nSome checks failed. Do not rely on this material until the differences are explained.");
  return ok ? 0 : 1;
}

main(process.argv.slice(2)).then((code) => process.exit(code), (error) => { console.error(error instanceof Error ? error.message : error); process.exit(2); });
