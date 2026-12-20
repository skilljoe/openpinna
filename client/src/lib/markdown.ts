// Turns a Markdown file from /content into a document. Runs at build time only (the
// openpinna-markdown plugin in vite.config.ts), so the browser never downloads a Markdown parser.
import { marked } from 'marked';

export type DocMeta = { slug: string; title: string; description: string; series?: string; published?: string; updated?: string; author?: string; draft?: boolean };
export type Doc = DocMeta & { html: string };

// Front matter is simple `key: value` lines between --- fences.
export function parseDoc(raw: string, fallbackSlug: string): Doc {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  const meta: Record<string, string> = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1').trim();
  }
  const body = m ? m[2] : raw;
  return {
    slug: meta.slug || fallbackSlug,
    title: meta.title || fallbackSlug,
    description: meta.description || '',
    series: meta.series,
    published: meta.published,
    updated: meta.updated,
    author: meta.author,
    draft: meta.draft === 'true' || /draft/i.test(meta.status ?? ''),
    html: marked.parse(body, { async: false, gfm: true }) as string,
  };
}
