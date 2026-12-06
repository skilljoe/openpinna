// The evidence and disclosure endpoints are served by one function each; these tests keep the
// URLs working and keep the deployment under the Hobby plan's 12-function limit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { disclosureRoutes, dispatch, evidenceRoutes } from "./routes.js";

test("every endpoint the client calls is routed", () => {
  for (const name of ["upload-start", "upload-parts", "upload-complete", "upload-cancel", "verify", "access", "hold-place", "hold-release", "hold-sync", "dispose", "manifest", "viewer", "derivative"]) {
    assert.ok(evidenceRoutes[name]?.POST, `POST /api/evidence/${name}`);
  }
  assert.ok(evidenceRoutes["signing-key"]?.GET);
  for (const name of ["open", "file", "manifest"]) assert.ok(disclosureRoutes[name]?.POST, `POST /api/disclosure/${name}`);
});

test("unknown actions are 404, wrong methods 405, and prototype names are not actions", async () => {
  const post = dispatch(evidenceRoutes, "POST"), get = dispatch(evidenceRoutes, "GET");
  assert.equal((await post(new Request("https://x/api/evidence/nope", { method: "POST" }))).status, 404);
  assert.equal((await post(new Request("https://x/api/evidence/constructor", { method: "POST" }))).status, 404);
  const wrong = await get(new Request("https://x/api/evidence/dispose"));
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "POST");
  const key = await get(new Request("https://x/api/evidence/signing-key"));
  assert.ok([200, 404].includes(key.status));
});

test("the deployment stays within the Hobby plan's 12 functions", () => {
  const count = (dir: string): number => readdirSync(dir).reduce((n, name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name.startsWith("_") ? n : n + count(path);
    return /\.(ts|js|mjs)$/.test(name) && !/\.test\./.test(name) ? n + 1 : n;
  }, 0);
  const functions = count("api");
  assert.ok(functions <= 12, `${functions} functions in api/ (Hobby allows 12)`);
});
