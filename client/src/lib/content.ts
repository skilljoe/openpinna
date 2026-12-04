// Site content kept as Markdown in /content, bundled at build time.
import { marked } from 'marked';
import insightsJson from '../../../content/insights.json';

export type Doc = { slug: string; title: string; description: string; series?: string; updated?: string; draft?: boolean; html: string };

const journalFiles = import.meta.glob('../../../content/journal/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const legalFiles = import.meta.glob('../../../content/legal/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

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
    updated: meta.updated,
    draft: meta.draft === 'true' || /draft/i.test(meta.status ?? ''),
    html: marked.parse(body, { async: false, gfm: true }) as string,
  };
}

const toDocs = (files: Record<string, string>) => Object.entries(files).map(([file, raw]) => parseDoc(raw, file.split('/').pop()!.replace(/\.md$/, '')));

export const journal: Doc[] = toDocs(journalFiles).sort((a, b) => (a.series ?? '').localeCompare(b.series ?? ''));
export const legal: Record<string, Doc> = Object.fromEntries(toDocs(legalFiles).map((d) => [d.slug, d]));
export const insights = insightsJson as { heading: string; label: string; cards: { title: string; body: string }[] };
