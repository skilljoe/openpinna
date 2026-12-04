// Civic Signal Editorial app shell: public storytelling and secure-workspace entry remain distinct routes.
import { Route, Switch } from 'wouter';
import Home from '@/pages/Home';
import EvidencePortal from '@/pages/EvidencePortal';
import EvidenceWorkspace from '@/pages/EvidenceWorkspace';
import { EvidenceRequestAccess, EvidenceResetPassword } from '@/pages/EvidenceAccess';
import DataPage from '@/pages/DataPage';
import AboutPage from '@/pages/AboutPage';
import NotFound from '@/pages/NotFound';

export default function App() {
  return <Switch>
    <Route path="/" component={Home} />
    <Route path="/data" component={DataPage} />
    <Route path="/about" component={AboutPage} />
    <Route path="/evidence" component={EvidencePortal} />
    <Route path="/evidence/workspace" component={EvidenceWorkspace} />
    <Route path="/evidence/request" component={EvidenceRequestAccess} />
    <Route path="/evidence/reset" component={EvidenceResetPassword} />
    <Route path="/evidence-portal" component={EvidencePortal} />
    <Route path="/404" component={NotFound} />
    <Route component={NotFound} />
  </Switch>;
}
