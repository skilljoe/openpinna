// App shell: the public story and the Evidence System are separate routes. The Evidence
// System pages load on demand, so public visitors never download the sign-in code.
import { lazy, Suspense } from 'react';
import { Route, Switch } from 'wouter';
import Home from '@/pages/Home';
import DataPage from '@/pages/DataPage';
import AboutPage from '@/pages/AboutPage';
import NotFound from '@/pages/NotFound';
import { JournalArticle, JournalIndex, LegalPage } from '@/pages/ContentPages';

const EvidencePortal = lazy(() => import('@/pages/EvidencePortal'));
const EvidenceWorkspace = lazy(() => import('@/pages/EvidenceWorkspace'));
const EvidenceRequestAccess = lazy(() => import('@/pages/EvidenceAccess').then((m) => ({ default: m.EvidenceRequestAccess })));
const EvidenceResetPassword = lazy(() => import('@/pages/EvidenceAccess').then((m) => ({ default: m.EvidenceResetPassword })));

export default function App() {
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
      <Route path="/evidence" component={EvidencePortal} />
      <Route path="/evidence/workspace" component={EvidenceWorkspace} />
      <Route path="/evidence/request" component={EvidenceRequestAccess} />
      <Route path="/evidence/reset" component={EvidenceResetPassword} />
      <Route component={NotFound} />
    </Switch>
  </Suspense>;
}
