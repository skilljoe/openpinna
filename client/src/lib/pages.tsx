// Public pages load as separate chunks, so each page downloads only its own code. Unlike plain
// React.lazy, a page that has finished loading renders synchronously. That lets the build-time
// prerender (entry-server.tsx) and hydration (main.tsx) render the real page straight away, with
// no Suspense fallback and nothing for hydration to disagree with.
import { lazy, type ComponentType } from 'react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyProps = any;
export type LazyPage = ComponentType<AnyProps> & { preload: () => Promise<void> };

function lazyPage(load: () => Promise<ComponentType<AnyProps>>): LazyPage {
  let Loaded: ComponentType<AnyProps> | undefined;
  let pending: Promise<void> | undefined;
  const preload = () => (pending ??= load().then(
    (c) => { Loaded = c; },
    (err) => { pending = undefined; throw err; }, // let a later attempt retry after a network error
  ));
  const Fallback = lazy(() => preload().then(() => ({ default: Loaded! })));
  const Page = ((props: AnyProps) => (Loaded ? <Loaded {...props} /> : <Fallback {...props} />)) as LazyPage;
  Page.preload = preload;
  return Page;
}

const contentPages = () => import('@/pages/ContentPages');
export const Home = lazyPage(() => import('@/pages/Home').then((m) => m.default));
export const DataPage = lazyPage(() => import('@/pages/DataPage').then((m) => m.default));
export const AboutPage = lazyPage(() => import('@/pages/AboutPage').then((m) => m.default));
export const NotFound = lazyPage(() => import('@/pages/NotFound').then((m) => m.default));
export const JournalIndex = lazyPage(() => contentPages().then((m) => m.JournalIndex));
export const JournalArticle = lazyPage(() => contentPages().then((m) => m.JournalArticle));
export const LegalPage = lazyPage(() => contentPages().then((m) => m.LegalPage));
export const InfoPage = lazyPage(() => contentPages().then((m) => m.InfoPage));

// Information pages written in content/pages/*.md, by URL.
export const INFO_ROUTES: Record<string, string> = { '/platform': 'platform', '/pilot': 'pilot', '/compare/axon-policy-chat': 'compare/axon-policy-chat', '/data/toronto': 'data/toronto', '/data/police-officers': 'data/police-officers' };

const PUBLIC_PAGES = [Home, DataPage, AboutPage, JournalIndex, JournalArticle, LegalPage, InfoPage, NotFound];
export const preloadPublicPages = () => Promise.all(PUBLIC_PAGES.map((p) => p.preload())).then(() => undefined);

// The page component a URL renders, or undefined for Evidence System routes (loaded separately).
export function pageFor(pathname: string): LazyPage | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (path === '/') return Home;
  if (path === '/data') return DataPage;
  if (path === '/about') return AboutPage;
  if (path === '/journal') return JournalIndex;
  if (path.startsWith('/journal/')) return JournalArticle;
  if (path === '/privacy' || path === '/terms' || path === '/security') return LegalPage;
  if (INFO_ROUTES[path]) return InfoPage;
  if (path === '/evidence' || path.startsWith('/evidence/')) return undefined;
  return NotFound;
}
