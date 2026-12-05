// Page titles, descriptions and share tags for every public route. Used in the browser
// on navigation and by scripts/prerender.ts to write each route's own index.html.
export type SeoConfig = {
  site: string;
  organization: Record<string, unknown>;
  routes: Record<string, { title: string; description: string }>;
  ogImage: { url: string; width: number; height: number };
};
export type ArticleMeta = { slug: string; title: string; description: string };
export type RouteMeta = { path: string; title: string; description: string; canonical: string; noindex: boolean; type: 'website' | 'article' };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function metaFor(path: string, seo: SeoConfig, articles: ArticleMeta[]): RouteMeta | null {
  const clean = path.replace(/\/+$/, '') || '/';
  const canonical = `${seo.site}${clean === '/' ? '/' : clean}`;
  const route = seo.routes[clean];
  if (route) return { path: clean, ...route, canonical, noindex: clean.startsWith('/evidence'), type: 'website' };
  const article = clean.startsWith('/journal/') ? articles.find((a) => `/journal/${a.slug}` === clean) : undefined;
  if (article) return { path: clean, title: `${article.title} | OpenPinna`, description: article.description, canonical, noindex: false, type: 'article' };
  if (clean.startsWith('/evidence/')) return { path: clean, title: 'Evidence System | OpenPinna', description: seo.routes['/evidence']?.description ?? '', canonical, noindex: true, type: 'website' };
  return null;
}

export function allRoutes(seo: SeoConfig, articles: ArticleMeta[]) {
  return [...Object.keys(seo.routes), ...articles.map((a) => `/journal/${a.slug}`), '/evidence/workspace', '/evidence/request', '/evidence/reset', '/evidence/disclose', '/evidence/verify'];
}

export function headTags(m: RouteMeta, seo: SeoConfig) {
  const tags = [
    `<title>${esc(m.title)}</title>`,
    `<meta name="description" content="${esc(m.description)}" />`,
    `<link rel="canonical" href="${m.canonical}" />`,
    m.noindex ? '<meta name="robots" content="noindex" />' : '',
    `<meta property="og:site_name" content="OpenPinna" />`,
    `<meta property="og:type" content="${m.type}" />`,
    `<meta property="og:title" content="${esc(m.title)}" />`,
    `<meta property="og:description" content="${esc(m.description)}" />`,
    `<meta property="og:url" content="${m.canonical}" />`,
    `<meta property="og:image" content="${seo.ogImage.url}" />`,
    `<meta property="og:image:width" content="${seo.ogImage.width}" />`,
    `<meta property="og:image:height" content="${seo.ogImage.height}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    m.path === '/' ? `<script type="application/ld+json">${JSON.stringify(seo.organization).replace(/</g, '\\u003c')}</script>` : '',
  ];
  return tags.filter(Boolean).join('\n    ');
}

// Browser: keep the tab title, description and canonical in step with the route.
export function applyMeta(m: RouteMeta) {
  document.title = m.title;
  const set = (selector: string, attr: string, value: string) => { const el = document.head.querySelector(selector); if (el) el.setAttribute(attr, value); };
  set('meta[name="description"]', 'content', m.description);
  set('link[rel="canonical"]', 'href', m.canonical);
  set('meta[property="og:title"]', 'content', m.title);
  set('meta[property="og:description"]', 'content', m.description);
  set('meta[property="og:url"]', 'content', m.canonical);
}
