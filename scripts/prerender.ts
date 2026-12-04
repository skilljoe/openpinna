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
const articles: ArticleMeta[] = fs.readdirSync(path.join(root, 'content/journal')).filter((f) => f.endsWith('.md')).map((f) => {
  const raw = fs.readFileSync(path.join(root, 'content/journal', f), 'utf8');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] ?? '';
  const get = (k: string) => (new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm)?.[1] ?? '').replace(/^"(.*)"$/, '$1').trim();
  return { slug: get('slug') || f.replace(/\.md$/, ''), title: get('title'), description: get('description') };
});

const template = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
if (!template.includes('<!-- route-head:start -->')) throw new Error('index.html is missing the route-head markers');
const ROOT_DIV = '<div id="root"></div>';
if (!template.includes(ROOT_DIV)) throw new Error('index.html is missing an empty root element');
const { render } = await import(pathToFileURL(path.join(root, 'dist/server/entry-server.js')).href) as { render: (url: string) => string };

const routes = allRoutes(seo, articles);
for (const route of routes) {
  const meta = metaFor(route, seo, articles);
  if (!meta) throw new Error(`No metadata for ${route}`);
  let html = template.replace(/<!-- route-head:start -->[\s\S]*?<!-- route-head:end -->/, headTags(meta, seo));
  if (!route.startsWith('/evidence')) {
    const body = render(route);
    if (body.length < 200) throw new Error(`Prerendered body for ${route} is suspiciously short`);
    html = html.replace(ROOT_DIV, () => `<div id="root">${body}</div>`);
  }
  const file = route === '/' ? path.join(out, 'index.html') : path.join(out, route.slice(1), 'index.html');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

const today = new Date().toISOString().slice(0, 10);
const indexable = routes.filter((r) => !metaFor(r, seo, articles)!.noindex);
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${indexable.map((r) => `  <url><loc>${seo.site}${r === '/' ? '/' : r}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`);
console.log(`prerender: wrote ${routes.length} routes, sitemap with ${indexable.length} URLs`);
