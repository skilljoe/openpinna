// Site content kept as Markdown in /content. The Markdown becomes HTML at build time (see
// markdown.ts), and this module holds only each essay's title and description, which the home
// page and route metadata need. Full documents are in docs.ts, loaded only by those pages.
import insightsJson from '../../../content/insights.json';
import type { DocMeta } from './markdown';

const journalMeta = import.meta.glob('../../../content/journal/*.md', { query: '?meta', import: 'default', eager: true }) as Record<string, DocMeta>;

export const bySeries = (a: DocMeta, b: DocMeta) => (a.series ?? '').localeCompare(b.series ?? '');
export const journal: DocMeta[] = Object.values(journalMeta).sort(bySeries);
export const insights = insightsJson as { heading: string; label: string; cards: { title: string; body: string }[] };
