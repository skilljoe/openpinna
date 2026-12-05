// Full journal and legal documents, with their HTML rendered at build time (see markdown.ts).
// Only the journal and legal pages import this, so other pages don't download the text.
import type { Doc } from './markdown';
import { bySeries } from './content';

const journalFiles = import.meta.glob('../../../content/journal/*.md', { query: '?doc', import: 'default', eager: true }) as Record<string, Doc>;
const legalFiles = import.meta.glob('../../../content/legal/*.md', { query: '?doc', import: 'default', eager: true }) as Record<string, Doc>;

export const journalDocs: Doc[] = Object.values(journalFiles).sort(bySeries);
export const legal: Record<string, Doc> = Object.fromEntries(Object.values(legalFiles).map((d) => [d.slug, d]));
