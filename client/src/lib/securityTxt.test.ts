// security.txt (RFC 9116) must name a contact and carry an Expires date in the future. When this
// test starts failing, set a new Expires date, at most a year ahead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const file = path.join(import.meta.dirname, '../../public/.well-known/security.txt');

test('security.txt names the security contact and has not expired', () => {
  const txt = fs.readFileSync(file, 'utf8');
  assert.match(txt, /^Contact: mailto:security@openpinna\.ca$/m);
  const expires = /^Expires: (.+)$/m.exec(txt)?.[1];
  assert.ok(expires && Date.parse(expires) > Date.now(), 'security.txt has expired');
});
