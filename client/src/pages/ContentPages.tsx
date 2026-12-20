// Journal index, journal articles, information pages (/platform, /pilot, comparisons, city data)
// and the Privacy, Terms and Security pages, all rendered
// from Markdown in /content inside the shared header and footer.
import { ArrowLeft, FileWarning, ArrowRight } from 'lucide-react';
import { Link, useParams } from 'wouter';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { infoPages, journalDocs as journal, legal } from '@/lib/docs';
import type { Doc } from '@/lib/markdown';
import { NotFound } from '@/lib/pages'; // loaded only if a slug doesn't exist

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="site-page content-page"><SiteHeader /><main id="main" className="content-main">{children}</main><SiteFooter /></div>;
}

function Article({ doc, back }: { doc: Doc; back?: React.ReactNode }) {
  return <article className="shell content-article">
    {back}
    {doc.series && <p className="eyebrow">{doc.series}</p>}
    {!doc.html.trimStart().startsWith('<h1') && <h1>{doc.title}</h1>}
    {doc.description && !doc.html.trimStart().startsWith('<h1') && <p className="content-lede">{doc.description}</p>}
    {doc.draft && <p className="content-draft" role="note"><FileWarning size={16} aria-hidden /> Draft under legal review. It describes how we intend to operate and may change before it is final.</p>}
    <div className="prose" dangerouslySetInnerHTML={{ __html: doc.html }} />
  </article>;
}

export function JournalIndex() {
  return <Shell>
    <section className="shell content-article">
      <p className="eyebrow">The Pinna Journal</p>
      <h1>Data &amp; Public Safety</h1>
      <p className="content-lede">Short essays on making public safety data understandable, governed and useful, for officers, departments and the communities they serve.</p>
      <ol className="journal-list">{journal.map((d) => <li key={d.slug}><Link href={`/journal/${d.slug}`}><span>{d.series}</span><strong>{d.title}</strong><small>{d.description}</small><em>Read <ArrowRight size={14} aria-hidden /></em></Link></li>)}</ol>
    </section>
  </Shell>;
}

export function JournalArticle() {
  const { slug } = useParams<{ slug: string }>();
  const i = journal.findIndex((d) => d.slug === slug);
  if (i < 0) return <NotFound />;
  const doc = journal[i];
  const next = journal[(i + 1) % journal.length];
  return <Shell>
    <Article doc={doc} back={<Link className="text-link content-back" href="/journal"><ArrowLeft size={15} aria-hidden /> All essays</Link>} />
    <nav className="shell content-next" aria-label="Next essay"><span>Next essay</span><Link href={`/journal/${next.slug}`}>{next.title} <ArrowRight size={15} aria-hidden /></Link></nav>
  </Shell>;
}

export function LegalPage({ slug }: { slug: 'privacy' | 'terms' | 'security' }) {
  const doc = legal[slug];
  if (!doc) return <NotFound />;
  return <Shell><Article doc={doc} /></Shell>;
}

export function InfoPage({ slug }: { slug: string }) {
  const doc = infoPages[slug];
  if (!doc) return <NotFound />;
  return <Shell><Article doc={doc} /></Shell>;
}
