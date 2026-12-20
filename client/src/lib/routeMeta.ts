// Page titles, descriptions and share tags for every public route. Used in the browser
// on navigation and by scripts/prerender.ts to write each route's own index.html.
export type SeoConfig = {
  site: string;
  organization: Record<string, unknown>;
  person?: Record<string, unknown>;
  routes: Record<string, { title: string; description: string; updated?: string }>;
  ogImage: { url: string; width: number; height: number };
  faq?: { items: { q: string; a: string }[] }; // content/faq.json, added by scripts/prerender.ts
};
export type ArticleMeta = { slug: string; title: string; description: string; published?: string; updated?: string; author?: string };
export type RouteMeta = { path: string; title: string; description: string; canonical: string; noindex: boolean; type: 'website' | 'article'; updated?: string; article?: ArticleMeta };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function metaFor(path: string, seo: SeoConfig, articles: ArticleMeta[]): RouteMeta | null {
  const clean = path.replace(/\/+$/, '') || '/';
  const canonical = `${seo.site}${clean === '/' ? '/' : clean}`;
  const route = seo.routes[clean];
  if (route) return { path: clean, ...route, canonical, noindex: clean.startsWith('/evidence'), type: 'website' };
  const article = clean.startsWith('/journal/') ? articles.find((a) => `/journal/${a.slug}` === clean) : undefined;
  if (article) return { path: clean, title: `${article.title} | OpenPinna`, description: article.description, canonical, noindex: false, type: 'article', updated: article.updated ?? article.published, article };
  if (clean.startsWith('/evidence/')) return { path: clean, title: 'Evidence System | OpenPinna', description: seo.routes['/evidence']?.description ?? '', canonical, noindex: true, type: 'website' };
  return null;
}

export function allRoutes(seo: SeoConfig, articles: ArticleMeta[]) {
  return [...Object.keys(seo.routes), ...articles.map((a) => `/journal/${a.slug}`), '/evidence/workspace', '/evidence/request', '/evidence/reset', '/evidence/disclose', '/evidence/verify'];
}

const ldScript = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

// Structured data for a route: the organization and its FAQ on the home page, the founder on
// About, and each Journal essay as an Article with its dates.
export function jsonLd(m: RouteMeta, seo: SeoConfig): unknown[] {
  const out: unknown[] = [];
  if (m.path === '/') {
    out.push(seo.organization);
    if (seo.faq?.items.length) out.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: seo.faq.items.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
  }
  if (m.path === '/about' && seo.person) out.push(seo.person);
  if (m.article) {
    const org = { '@type': 'Organization', name: 'OpenPinna', url: seo.site };
    out.push({
      '@context': 'https://schema.org', '@type': 'Article', headline: m.article.title, description: m.article.description,
      mainEntityOfPage: m.canonical, image: seo.ogImage.url,
      ...(m.article.published ? { datePublished: m.article.published } : {}),
      ...(m.article.updated ? { dateModified: m.article.updated } : {}),
      author: m.article.author && m.article.author !== 'OpenPinna' ? { '@type': 'Person', name: m.article.author } : org,
      publisher: org,
    });
  }
  return out;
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
    ...jsonLd(m, seo).map(ldScript),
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
