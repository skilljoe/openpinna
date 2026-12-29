// App shell: the public story and the Evidence System are separate routes. Each public page is
// its own chunk (lib/pages.tsx); the others are fetched in the background, or as soon as a visitor
// points at a link, so moving between pages stays instant. The Evidence System pages load on
// demand, so public visitors never download the sign-in code.
import { lazy, Suspense, useEffect } from 'react';
import { Route, Switch, useLocation } from 'wouter';
import seo from '../../content/seo.json';
import { applyMeta, metaFor, type SeoConfig } from '@/lib/routeMeta';
import { journal } from '@/lib/content';
import { AboutPage, DataPage, Home, INFO_ROUTES, InfoPage, JournalArticle, JournalIndex, LegalPage, NotFound, pageFor, preloadPublicPages } from '@/lib/pages';

const EvidencePortal = lazy(() => import('@/pages/EvidencePortal'));
const EvidenceWorkspace = lazy(() => import('@/pages/EvidenceWorkspace'));
const EvidenceRequestAccess = lazy(() => import('@/pages/EvidenceAccess').then((m) => ({ default: m.EvidenceRequestAccess })));
const EvidenceResetPassword = lazy(() => import('@/pages/EvidenceAccess').then((m) => ({ default: m.EvidenceResetPassword })));
const DisclosurePortal = lazy(() => import('@/pages/DisclosurePortal'));
const VerifyManifest = lazy(() => import('@/pages/VerifyManifest'));

function useRouteMeta() {
  const [location] = useLocation();
  useEffect(() => {
    const meta = metaFor(location, seo as SeoConfig, journal);
    if (meta) applyMeta(meta);
    else document.title = 'Page not found | OpenPinna';
  }, [location]);
}

// Fetches the other public pages once the browser is idle, and a page as soon as someone points
// at or touches a link to it.
function usePagePrefetch() {
  useEffect(() => {
    const ignore = () => undefined;
    const onIntent = (e: Event) => {
      const link = (e.target as Element | null)?.closest?.('a[href^="/"]') as HTMLAnchorElement | null;
      if (link) pageFor(new URL(link.href).pathname)?.preload().catch(ignore);
    };
    document.addEventListener('pointerover', onIntent, { passive: true });
    document.addEventListener('touchstart', onIntent, { passive: true });
    document.addEventListener('focusin', onIntent);
    const idle = () => { preloadPublicPages().catch(ignore); };
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    const handle = w.requestIdleCallback ? w.requestIdleCallback(idle) : window.setTimeout(idle, 3000);
    return () => {
      document.removeEventListener('pointerover', onIntent);
      document.removeEventListener('touchstart', onIntent);
      document.removeEventListener('focusin', onIntent);
      if (w.cancelIdleCallback) w.cancelIdleCallback(handle); else window.clearTimeout(handle);
    };
  }, []);
}

export default function App() {
  useRouteMeta();
  usePagePrefetch();
  return <Suspense fallback={<div className="portal-page" aria-busy="true" />}>
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/data" component={DataPage} />
      <Route path="/about" component={AboutPage} />
      <Route path="/journal" component={JournalIndex} />
      <Route path="/journal/:slug" component={JournalArticle} />
      <Route path="/privacy">{() => <LegalPage slug="privacy" />}</Route>
      <Route path="/terms">{() => <LegalPage slug="terms" />}</Route>
      <Route path="/security">{() => <LegalPage slug="security" />}</Route>
      <Route path="/platform">{() => <InfoPage slug={INFO_ROUTES['/platform']} />}</Route>
      <Route path="/pilot">{() => <InfoPage slug={INFO_ROUTES['/pilot']} />}</Route>
      <Route path="/compare/axon-policy-chat">{() => <InfoPage slug={INFO_ROUTES['/compare/axon-policy-chat']} />}</Route>
      <Route path="/data/toronto">{() => <InfoPage slug={INFO_ROUTES['/data/toronto']} />}</Route>
      <Route path="/data/police-officers">{() => <InfoPage slug={INFO_ROUTES['/data/police-officers']} />}</Route>
      <Route path="/evidence" component={EvidencePortal} />
      <Route path="/evidence/workspace" component={EvidenceWorkspace} />
      <Route path="/evidence/request" component={EvidenceRequestAccess} />
      <Route path="/evidence/reset" component={EvidenceResetPassword} />
      <Route path="/evidence/disclose" component={DisclosurePortal} />
      <Route path="/evidence/verify" component={VerifyManifest} />
      <Route component={NotFound} />
    </Switch>
  </Suspense>;
}
