// Atlas data rules: official figures match a verified ledger row, every figure says what kind it is
// and where it comes from, every value the original live map showed is still there, and each
// marker shows the place's largest figure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
type Figure = { kind: string; amount: number; currency: string; period: string; measure: string; source: string; sourceUrl?: string; definition?: string; also?: { label: string; sourceUrl: string }[] };
type Place = { id: string; label: string; country: string; lat: number; lng: number; figures: Figure[] };
const atlas = JSON.parse(fs.readFileSync(path.join(root, 'client/src/data/atlas.json'), 'utf8')) as { places: Place[] };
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
const byId = new Map(atlas.places.map((p) => [p.id, p]));
const all = atlas.places.flatMap((p) => p.figures.map((f) => ({ p, f })));

test('ledger parses with the expected columns', () => {
  assert.ok(ledger.length >= 10);
  assert.ok('primary_source_url' in ledger[0] && 'status' in ledger[0]);
});

test('every figure is complete and labelled with its kind', () => {
  for (const { p, f } of all) {
    assert.ok(['official', 'reported', 'estimate'].includes(f.kind), `${p.label}: unknown kind ${f.kind}`);
    assert.ok(f.amount > 0 && ['USD', 'CAD'].includes(f.currency) && f.period && f.measure && f.source, `${p.label}: incomplete figure`);
  }
  for (const p of atlas.places) assert.ok(p.figures.length > 0 && Number.isFinite(p.lat) && Number.isFinite(p.lng), `${p.label}: no figure or position`);
});

test('every official figure cites a verified ledger row', () => {
  for (const { p, f } of all.filter((x) => x.f.kind === 'official')) {
    assert.ok(verifiedUrls.has(f.sourceUrl!), `${p.label}: ${f.sourceUrl} is not a verified ledger row`);
    assert.ok(f.definition, `${p.label}: official figure needs its definition`);
    for (const a of f.also ?? []) assert.ok(verifiedUrls.has(a.sourceUrl), `${p.label} / ${a.label}: not a verified ledger row`);
  }
});

test('every reported figure links to where it was reported', () => {
  for (const { p, f } of all.filter((x) => x.f.kind === 'reported')) assert.match(f.sourceUrl ?? f.source, /\S/, `${p.label}: reported figure needs a source`);
});

// The values the original live map showed, in millions, so none is lost.
const ORIGINAL: Record<string, number> = {
  NY: 1094.4, CA: 332.4, IL: 330, MD: 81.2, PA: 59.2, TX: 45, FL: 38.5, WA: 34.3, VA: 4.6, OH: 35.2, MI: 28.7, GA: 25.3, NJ: 22.8, NC: 18.5, MA: 15.2, CO: 12.8, AZ: 11.5, TN: 9.2, MO: 8.7, LA: 7.3, CT: 6.8, OR: 5.9, NV: 5.1, IN: 4.8, WI: 4.2, MN: 3.8, AL: 3.2, SC: 2.9, KY: 2.5, OK: 2.1, KS: 1.9, IA: 1.8, AR: 1.6, UT: 1.5, MS: 1.4, NE: 1.3, NM: 1.2, HI: 1.1, DE: 0.9, WV: 0.9, ME: 0.8, ID: 0.8, RI: 0.7, NH: 0.6, MT: 0.6, AK: 0.5, VT: 0.4, ND: 0.4, WY: 0.3, SD: 0.3,
  TOR: 30.633, EDM: 0.177, VAN: 1.0, MTL: 8.5, CAL: 1.4, OTT: 3.2, WPG: 0.9, QUE: 2.4, HAM: 0.8, HAL: 0.6, CHI: 360.25677556,
};

test('every value from the original live map is still shown', () => {
  for (const [id, millions] of Object.entries(ORIGINAL)) {
    const p = byId.get(id);
    assert.ok(p, `${id} missing`);
    assert.ok(p.figures.some((f) => Math.abs(f.amount - millions * 1e6) < 1), `${id}: original ${millions}M is gone`);
  }
});

test('each marker headline is the highest figure for the place', async () => {
  const { headlineFigure } = await import('./atlas.ts');
  for (const p of atlas.places) {
    const max = Math.max(...p.figures.map((f) => f.amount));
    assert.equal(headlineFigure(p as never).amount, max, `${p.label}: headline is not the highest figure`);
  }
});

test('every jurisdiction from the original atlas is on the map, plus many more places', () => {
  const cities = ['NYC', 'CHI', 'LAX', 'PHL', 'DCA', 'TOR', 'EDM', 'VAN', 'MTL', 'CAL', 'OTT', 'WPG', 'QUE', 'HAM', 'HAL'];
  for (const id of [...Object.keys(ORIGINAL), ...cities]) assert.ok(byId.has(id), `${id} missing`);
  assert.ok(atlas.places.length >= 85, `only ${atlas.places.length} places`);
});

test('marker codes are unique, so no two places look alike', () => {
  const codes = atlas.places.map((p) => (p as Place & { code: string }).code);
  assert.equal(new Set(codes).size, codes.length, 'duplicate marker code');
});

test('money reads in billions from a billion up, so no figure looks capped at 1000M', async () => {
  const { formatMoney } = await import('./atlas.ts');
  assert.equal(formatMoney(1_704_120_487, 'USD', false, true), '$1.70B');
  assert.equal(formatMoney(1_094_400_000, 'USD', false, true), '$1.09B');
  assert.equal(formatMoney(1_704_120_487, 'USD'), '$1.704B');
  assert.equal(formatMoney(999_600_000, 'USD', false, true), '$1.00B'); // would round to "1000M"
  assert.equal(formatMoney(999_900_000, 'USD'), '$999.9M');
  assert.equal(formatMoney(309_510_000, 'USD'), '$309.5M');
  assert.equal(formatMoney(45_000_000, 'USD', true, true), '~$45.0M');
  assert.equal(formatMoney(21_590_000, 'CAD'), 'C$21.59M');
  // Every figure on the map keeps its own value: the shown number, read back, is within half its last digit.
  for (const { p, f } of all) {
    const shown = formatMoney(f.amount, f.currency as 'USD' | 'CAD', false, true);
    const m = /([\d.]+)([MB])$/.exec(shown)!;
    const unit = m[2] === 'B' ? 1e9 : 1e6;
    const step = unit * 10 ** -(m[1].split('.')[1]?.length ?? 0);
    assert.ok(Math.abs(Number(m[1]) * unit - f.amount) <= step / 2 + 1, `${p.label}: ${shown} vs ${f.amount}`);
  }
});
