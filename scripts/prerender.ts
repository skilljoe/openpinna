// After `vite build` and the SSR build: writes dist/public/<route>/index.html for every route with
// that route's title, description, canonical URL and share tags, and, for public pages, the page
// itself rendered to HTML so its full text is readable without running scripts. Evidence System
// pages stay empty and render in the browser. Also writes sitemap.xml from the same route list.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { allRoutes, headTags, metaFor, type ArticleMeta, type SeoConfig } from '../client/src/lib/routeMeta.ts';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist/public');
const seo: SeoConfig = JSON.parse(fs.readFileSync(path.join(root, 'content/seo.json'), 'utf8'));
seo.faq = JSON.parse(fs.readFileSync(path.join(root, 'content/faq.json'), 'utf8'));
const articles: ArticleMeta[] = fs.readdirSync(path.join(root, 'content/journal')).filter((f) => f.endsWith('.md')).map((f) => {
  const raw = fs.readFileSync(path.join(root, 'content/journal', f), 'utf8');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] ?? '';
  const get = (k: string) => (new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm)?.[1] ?? '').replace(/^"(.*)"$/, '$1').trim();
  const opt = (k: string) => get(k) || undefined;
  return { slug: get('slug') || f.replace(/\.md$/, ''), title: get('title'), description: get('description'), published: opt('published'), updated: opt('updated'), author: opt('author') };
});

const template = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
if (!template.includes('<!-- route-head:start -->')) throw new Error('index.html is missing the route-head markers');
const ROOT_DIV = '<div id="root"></div>';
if (!template.includes(ROOT_DIV)) throw new Error('index.html is missing an empty root element');
// Preload the Daylight design's Latin web fonts (Fraunces headings, upright and italic, and Source Sans 3 text) so they usually render in their final font
// on first paint instead of swapping (and shifting) once the fonts arrive.
const fontFiles = fs.readdirSync(path.join(out, 'assets')).filter((f) => /^(source-sans-3-latin-wght-normal|fraunces-latin-wght-normal|fraunces-latin-wght-italic)-[\w-]+\.woff2$/.test(f));
if (fontFiles.length !== 3) throw new Error(`Expected 3 Latin font files to preload, found ${fontFiles.length}`);
const fontPreloads = fontFiles.map((f) => `<link rel="preload" href="/assets/${f}" as="font" type="font/woff2" crossorigin>`).join('\n');
const { render } = await import(pathToFileURL(path.join(root, 'dist/server/entry-server.js')).href) as { render: (url: string) => Promise<string> };

// Each public page is its own chunk (client/src/lib/pages.tsx). Preloading the route's chunk and
// the chunks it imports lets the browser fetch them alongside the main script, so hydration
// isn't held up by a second round trip. The manifest is only needed here, so it is not deployed.
type ManifestChunk = { file: string; imports?: string[]; isEntry?: boolean };
const manifestPath = path.join(out, '.vite/manifest.json');
const manifest: Record<string, ManifestChunk> = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
fs.rmSync(path.join(out, '.vite'), { recursive: true, force: true });
function pageModule(route: string): string | undefined {
  if (route === '/') return 'src/pages/Home.tsx';
  if (route === '/data') return 'src/pages/DataPage.tsx';
  if (route === '/about') return 'src/pages/AboutPage.tsx';
  if (route === '/journal' || route.startsWith('/journal/') || ['/privacy', '/terms', '/security', '/platform', '/pilot', '/compare/axon-policy-chat', '/data/toronto', '/data/police-officers'].includes(route)) return 'src/pages/ContentPages.tsx';
  return undefined;
}
function modulePreloads(route: string): string {
  const key = pageModule(route);
  if (!key) return '';
  if (!manifest[key]) throw new Error(`No chunk for ${key} in the Vite manifest`);
  const files = new Set<string>();
  const visit = (k: string) => {
    const chunk = manifest[k];
    if (!chunk || chunk.isEntry || files.has(chunk.file)) return;
    files.add(chunk.file);
    chunk.imports?.forEach(visit);
  };
  visit(key);
  return [...files].map((f) => `<link rel="modulepreload" crossorigin href="/${f}">`).join('\n');
}

const routes = allRoutes(seo, articles);
for (const route of routes) {
  const meta = metaFor(route, seo, articles);
  if (!meta) throw new Error(`No metadata for ${route}`);
  let html = template.replace(/<!-- route-head:start -->[\s\S]*?<!-- route-head:end -->/, headTags(meta, seo));
  const preloads = [fontPreloads, modulePreloads(route)].filter(Boolean).join('\n');
  html = html.replace('</head>', () => `${preloads}\n</head>`);
  if (!route.startsWith('/evidence')) {
    const body = await render(route);
    if (body.length < 200) throw new Error(`Prerendered body for ${route} is suspiciously short`);
    html = html.replace(ROOT_DIV, () => `<div id="root">${body}</div>`);
  }
  const file = route === '/' ? path.join(out, 'index.html') : path.join(out, route.slice(1), 'index.html');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

// Each URL's lastmod is the date its content last changed (content/seo.json or the essay's
// front matter), not the build date, so crawlers can trust it. A page with no date gets none.
const indexable = routes.filter((r) => !metaFor(r, seo, articles)!.noindex);
const lastmod = (r: string) => { const d = metaFor(r, seo, articles)!.updated; return d ? `<lastmod>${d}</lastmod>` : ''; };
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${indexable.map((r) => `  <url><loc>${seo.site}${r === '/' ? '/' : r}</loc>${lastmod(r)}</url>`).join('\n')}
</urlset>
`);
console.log(`prerender: wrote ${routes.length} routes, sitemap with ${indexable.length} URLs`);
