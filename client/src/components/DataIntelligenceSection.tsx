// Civic Signal Editorial component: structured data becomes useful only when governed, contextualized, and kept subordinate to human judgment.
import { ArrowUpRight, BarChart3, Check, Database, EyeOff, Fingerprint, LockKeyhole, ShieldCheck, Workflow } from 'lucide-react';

const dataCategories = ['Department policies', 'Standard operating procedures', 'Legislation and case law', 'Training materials', 'Jurisdiction-specific guidance', 'Public safety information', 'Incident context', 'Authorized organizational data', 'Community-level information', 'Historical trends'];

const privacyPrinciples = [
  ['Data minimization', 'Collect what is necessary for the stated purpose.'],
  ['Purpose limitation', 'Use information only for approved, explainable purposes.'],
  ['Role-based access', 'Match visibility to responsibility and authorization.'],
  ['Auditability', 'Make access and meaningful system actions reviewable.'],
  ['Retention controls', 'Define how long information is kept and when it is removed.'],
  ['Human oversight', 'Keep governance and judgment with accountable people.']
];

const futureSignals = ['Frequently accessed policies', 'Common areas of uncertainty', 'Training signals', 'Repeated policy questions', 'Changes in information demand', 'Operational trends', 'Knowledge gaps across teams', 'Areas where policies may need clarification'];

const journalIdeas = [
  'Policing Has More Data Than Ever. The Challenge Is Making Sense of It.',
  'When Data Becomes Context',
  'More Data Does Not Always Mean Better Decisions',
  'Who Owns Public Safety Data?',
  'Why Data Governance Matters Before AI',
  'From Data to Decision: What Responsible Intelligence Looks Like'
];

export function DataIntelligenceSection() {
  return <>
    <section className="data-context-section section-pad" id="data"><div className="shell">
      <div className="section-heading split-grid"><div><p className="eyebrow">04 · Data and intelligence</p><h2>Data that creates<br /><span>context.</span></h2></div><p className="section-aside">Good decisions depend on context. OpenPinna is designed to make the right authorized information more useful without implying that the platform automatically has access to everything.</p></div>
      <div className="data-context-grid"><div className="data-context-copy"><p className="lede">OpenPinna is designed to connect authorized information with the situation in front of the officer, helping transform disconnected information into relevant guidance.</p><p>The goal is not to collect everything. The goal is to make the right information more useful.</p><div className="data-source-note"><Database size={17} /><span>Information may come from organization-provided sources, authorized integrations, or public information. Availability depends on what an organization chooses to provide and govern.</span></div></div><div className="data-category-panel"><div className="panel-kicker">Potential reference data</div><div className="data-category-grid">{dataCategories.map((category) => <span key={category}>{category}</span>)}</div></div></div>
    </div></section>

    <section className="data-flow-section section-pad"><div className="shell"><div className="section-heading split-grid"><div><p className="eyebrow">05 · From data to guidance</p><h2>Make the path<br /><span>visible.</span></h2></div><p className="section-aside">The platform’s conceptual flow keeps a clear boundary between information, surfaced guidance, and the human decision that follows.</p></div><div className="data-flow" aria-label="Data to guidance framework"><div className="flow-node"><span className="flow-index">01</span><Database size={24} /><strong>Data</strong><p>Authorized information from trusted sources.</p></div><div className="flow-arrow" aria-hidden="true">↓</div><div className="flow-node"><span className="flow-index">02</span><Workflow size={24} /><strong>Knowledge</strong><p>Trusted information that can inform decisions.</p></div><div className="flow-arrow" aria-hidden="true">↓</div><div className="flow-node"><span className="flow-index">03</span><Fingerprint size={24} /><strong>Context</strong><p>Information relevant to the situation in front of the officer.</p></div><div className="flow-arrow" aria-hidden="true">↓</div><div className="flow-node"><span className="flow-index">04</span><ShieldCheck size={24} /><strong>Guidance</strong><p>Relevant policies, procedures, legal references, and operational information.</p></div><div className="flow-arrow" aria-hidden="true">↓</div><div className="flow-node flow-human"><span className="flow-index">05</span><Check size={24} /><strong>Human judgment</strong><p>The officer evaluates the information and remains responsible for the decision.</p></div></div></div></section>

    <section className="analytics-section section-pad"><div className="shell"><div className="analytics-header"><div><p className="eyebrow">06 · Data and analytics</p><h2>Future insights,<br /><span>clearly labelled.</span></h2></div><div className="illustrative-badge"><BarChart3 size={16} /> Illustrative future view · no live OpenPinna operational statistics yet</div></div><div className="analytics-grid">{futureSignals.map((signal, index) => <article className="analytics-card" key={signal}><span>0{index + 1}</span><h3>{signal}</h3><p>Future capabilities may include governed signals that help teams identify where guidance, training, or policy clarification may be useful.</p></article>)}</div><p className="analytics-footnote">OpenPinna is being designed to provide organizational insight only from appropriately governed and authorized data. These cards describe possible directions, not implemented product capabilities.</p></div></section>

    <section className="privacy-section section-pad"><div className="shell privacy-grid"><div className="privacy-lead"><p className="eyebrow light">07 · Privacy by design</p><h2>Collect what is necessary.<br /><em>Protect what is sensitive.</em></h2><p>Explain how information is used. More data does not automatically mean better technology. OpenPinna’s data layer should be designed around clear governance, authorized sources, and accountable access.</p><div className="privacy-rule"><EyeOff size={18} /><span>Data should support accountability, not surveillance.</span></div></div><div className="privacy-principles">{privacyPrinciples.map(([title, text]) => <div className="privacy-principle" key={title}><LockKeyhole size={16} /><div><strong>{title}</strong><p>{text}</p></div></div>)}</div></div></section>

    <section className="journal-section section-pad"><div className="shell"><div className="section-heading split-grid"><div><p className="eyebrow">08 · The Pinna Journal</p><h2>Data &amp; Public<br /><span>Safety.</span></h2></div><p className="section-aside">A future editorial category for making public safety data understandable, governed, and useful without treating collection as the goal.</p></div><div className="journal-grid">{journalIdeas.map((title, index) => <article className="journal-card" key={title}><span>DATA &amp; PUBLIC SAFETY · 0{index + 1}</span><h3>{title}</h3><a href="#contact" className="text-link">Propose a conversation <ArrowUpRight size={15} /></a></article>)}</div></div></section>
  </>;
}
