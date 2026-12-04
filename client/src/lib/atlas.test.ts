// Every number on the atlas must match a verified row of the public ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const atlas = JSON.parse(fs.readFileSync(path.join(root, 'client/src/data/atlas.json'), 'utf8'));
const csv = fs.readFileSync(path.join(root, 'data/atlas-sources.csv'), 'utf8');

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some(Boolean));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const ledger = parseCsv(csv);
const verifiedUrls = new Set(ledger.filter((r) => r.status === 'verified').map((r) => r.primary_source_url));

test('ledger parses with the expected columns', () => {
  assert.ok(ledger.length >= 10);
  assert.ok('primary_source_url' in ledger[0] && 'status' in ledger[0]);
});

test('every atlas figure cites a verified ledger row', () => {
  for (const p of atlas.verified) {
    assert.ok(verifiedUrls.has(p.sourceUrl), `${p.label}: ${p.sourceUrl} is not a verified ledger row`);
    for (const a of p.also) assert.ok(verifiedUrls.has(a.sourceUrl), `${p.label} / ${a.label}: not a verified ledger row`);
    assert.ok(p.amount > 0 && ['USD', 'CAD'].includes(p.currency) && p.period && p.definition, `${p.label}: incomplete`);
  }
});

test('places without a verified record carry no number', () => {
  for (const p of atlas.compiling) assert.equal(p.amount, undefined, `${p.label} must not show an estimate`);
});

test('every jurisdiction from the original atlas is still on the map', () => {
  const ids = new Set([...atlas.verified, ...atlas.compiling].map((p: { id: string }) => p.id));
  const states = ['AL','AK','AZ','AR','CO','CT','DE','FL','GA','HI','ID','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NC','ND','OH','OK','OR','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];
  const cities = ['NYC','CHI','LAX','PHL','TOR','EDM','VAN','MTL','CAL','OTT','WPG','QUE','HAM','HAL'];
  for (const id of [...states, ...cities]) assert.ok(ids.has(id), `${id} missing`);
});
