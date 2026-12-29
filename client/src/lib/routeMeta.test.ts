// Keeps the information pages, structured data and sitemap dates in step with content/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allRoutes, headTags, jsonLd, metaFor, type SeoConfig } from './routeMeta.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const seo: SeoConfig = JSON.parse(fs.readFileSync(path.join(root, 'content/seo.json'), 'utf8'));
seo.faq = JSON.parse(fs.readFileSync(path.join(root, 'content/faq.json'), 'utf8'));
const INFO = ['/platform', '/pilot', '/compare/axon-policy-chat', '/data/toronto', '/data/police-officers'];

test('every information page has a Markdown file, a title, a description and a date', () => {
  const slugs = fs.readdirSync(path.join(root, 'content/pages')).map((f) => /^slug:\s*(.+)$/m.exec(fs.readFileSync(path.join(root, 'content/pages', f), 'utf8'))?.[1].trim());
  for (const route of INFO) {
    const meta = metaFor(route, seo, []);
    assert.ok(meta, route);
    assert.ok(meta.title && meta.description && meta.updated, `${route} metadata`);
    assert.ok(slugs.includes(route.slice(1)), `${route} has content/pages/*.md with that slug`);
    assert.ok(allRoutes(seo, []).includes(route), `${route} is prerendered`);
  }
});

test('every public route has a real date for the sitemap', () => {
  for (const route of Object.keys(seo.routes).filter((r) => !r.startsWith('/evidence'))) assert.match(seo.routes[route].updated ?? '', /^\d{4}-\d{2}-\d{2}$/, route);
});

test('home publishes the organization and its FAQ; about publishes the founder', () => {
  const home = jsonLd(metaFor('/', seo, [])!, seo) as { '@type': string; mainEntity?: unknown[] }[];
  assert.deepEqual(home.map((d) => d['@type']), ['Organization', 'FAQPage']);
  assert.equal(home[1].mainEntity?.length, seo.faq!.items.length);
  assert.deepEqual((jsonLd(metaFor('/about', seo, [])!, seo) as { '@type': string }[]).map((d) => d['@type']), ['Person']);
  assert.ok(headTags(metaFor('/', seo, [])!, seo).includes('"FAQPage"'));
});

test('no structured data or page claims a legal form for OpenPinna', () => {
  const text = [fs.readFileSync(path.join(root, 'content/seo.json'), 'utf8'), ...fs.readdirSync(path.join(root, 'content/pages')).map((f) => fs.readFileSync(path.join(root, 'content/pages', f), 'utf8'))].join('\n');
  assert.doesNotMatch(text, /OpenPinna (Inc|Corp|Ltd|Limited)\b|incorporated/i);
});

test('a Journal essay is an Article with its dates', () => {
  const article = { slug: 'x', title: 'T', description: 'D', published: '2026-12-04', updated: '2026-12-05', author: 'OpenPinna' };
  const meta = metaFor('/journal/x', seo, [article])!;
  assert.equal(meta.updated, '2026-12-05');
  const [ld] = jsonLd(meta, seo) as { '@type': string; datePublished: string; author: { '@type': string } }[];
  assert.equal(ld['@type'], 'Article');
  assert.equal(ld.datePublished, '2026-12-04');
  assert.equal(ld.author['@type'], 'Organization');
});
