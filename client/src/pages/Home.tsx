// Civic Signal Editorial page: narrative on the left, evidence and action on the right, with provenance visible at each turn.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { Check, LockKeyhole, ShieldCheck, Sparkles, ArrowRight } from 'lucide-react';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { DataIntelligenceSection } from '@/components/DataIntelligenceSection';
import { HumanTechEditorialSection } from '@/components/HumanTechEditorialSection';
import { ImpactAtlasSection } from '@/components/ImpactAtlasSection';
import { ContactForm } from '@/components/forms/ContactForm';
import { FilmButton } from '@/components/FilmDialog';
import { Link } from 'wouter';
import faq from '../../../content/faq.json';

const services = [
  { number: '01', title: 'Policy guidance at the point of need', text: 'Real-time access to approved law, policy, and procedure references when decisions are moving quickly.' },
  { number: '02', title: 'Voice-led operational support', text: 'An accessible way to ask for relevant guidance, clarify next steps, and keep attention on the situation in front of you.' },
  { number: '03', title: 'Reference knowledge people can review', text: 'Source-aware guidance that supports consistency, professional judgment, and public trust without replacing official policy.' }
];

export default function Home() {
  return <div className="site-page">
    <SiteHeader />
    <main id="main">
      <section className="hero-section" id="story">
        <picture className="hero-image"><source type="image/avif" srcSet="/brand/responsive/hero-1440.avif 1x, /brand/responsive/hero-1920.avif 2x" /><source type="image/webp" srcSet="/brand/responsive/hero-1440.webp 1x, /brand/responsive/hero-1920.webp 2x" /><img src="/brand/responsive/hero-1920.webp" width={1920} height={1080} fetchPriority="high" alt="Community and public safety teams reviewing an evidence map" /></picture>
        <div className="hero-scrim" />
        <div className="shell hero-content">
          <div className="hero-copy">
            <p className="eyebrow light">Public-interest technology for public safety</p>
            <h1>Better guidance for officers. <em>Greater trust for communities.</em></h1>
            <p className="hero-deck">OpenPinna is a voice assistant that lets police officers ask what the law and their department's policy say about the situation in front of them, and answers with the source. Clearer decisions on the street mean fairer outcomes for the people they serve.</p>
            <div className="hero-actions"><a className="button button-light" href="#contact">Book a pilot briefing <ArrowRight size={17} aria-hidden /></a><FilmButton /></div>
            <p className="hero-proof">Built in Toronto with input from legal, community and technology partners.</p>
            <div className="hero-evidence-cue"><span>PUBLIC RECORD LEDGER</span><strong>North American cities</strong><small>Official records, reported figures and estimates · each one labelled</small></div>
          </div>
          <div className="hero-annotation"><span className="annotation-line" /><span>Built for officers, departments, and communities that need guidance they can examine.</span></div>
        </div>
      </section>

      <section className="signal-strip"><div className="shell signal-inner"><span className="signal-label">OpenPinna signal</span><p>The right guidance, close to the moment it matters.</p><a href="#services">Explore the platform <ArrowRight size={15} aria-hidden /></a></div></section>

      <section className="intro-section section-pad"><div className="shell split-grid"><div><p className="eyebrow">Why OpenPinna exists</p><h2>The right guidance, at the right moment,<br /><span>for everyone involved.</span></h2><div className="evidence-chip-row"><span>Approved sources</span><span>Relevant context</span><span>Human judgment</span></div></div><div className="intro-copy"><p className="lede">Policing requires decisions under pressure. Officers need information that is accurate, relevant, and easy to understand.</p><p>OpenPinna brings trusted reference knowledge closer to the moment it matters, helping public safety professionals navigate complex situations with greater clarity and consistency.</p><p>Consistent decisions are easier to explain and easier to trust.</p><a className="text-link" href="#services">See how the platform works <ArrowRight size={15} aria-hidden /></a></div></div></section>

      <section className="services-section section-pad" id="services"><div className="shell"><div className="section-heading split-grid"><div><p className="eyebrow">The platform</p><h2>From uncertainty<br /><span>to informed action.</span></h2><div className="evidence-caption">REFERENCE CUE / source · scope · confidence</div></div><p className="section-aside">OpenPinna helps officers access relevant guidance without pretending to replace official policy, applicable law, or professional judgment.</p></div><div className="service-list">{services.map((service) => <article className="service-row" key={service.number}><span className="service-number">{service.number}</span><h3>{service.title}</h3><p>{service.text}</p><ArrowRight className="service-arrow" size={20} aria-hidden /></article>)}</div></div></section>

      <ImpactAtlasSection />

      <DataIntelligenceSection />

      <HumanTechEditorialSection />

      <section className="evidence-feature section-pad" id="how-it-works"><div className="shell feature-grid"><div className="feature-visual"><ResponsiveImage name="evidence" sizes="(max-width: 900px) calc(100vw - 32px), 560px" alt="Evidence review workspace with a tablet, files, and a map pin" /><div className="feature-caption">Evidence System / Chain of custody, without the fog</div></div><div className="feature-copy"><p className="eyebrow">The Evidence System</p><h2>Ask for the guidance that changes the next step.</h2><p>OpenPinna is designed to help authorized users access relevant law, policy, procedure, and department reference knowledge during their work. The platform supports informed decisions; it does not issue authoritative legal advice or replace human judgment.</p><div className="feature-points"><span><LockKeyhole size={16} /> Authorized access</span><span><ShieldCheck size={16} /> Approved reference sources</span><span><Check size={16} /> Clear next steps</span></div><Link className="button button-dark" href="/evidence">Sign in to the Evidence System <ArrowRight size={16} aria-hidden /></Link></div></div></section>


      <section className="community-section section-pad" id="responsible-ai"><div className="shell feature-grid reverse"><div className="feature-copy"><p className="eyebrow">Responsible AI</p><h2>Support professional judgment. Strengthen public trust.</h2><div className="evidence-chip-row"><span>Human review</span><span>Authorized sources</span><span>Clear boundaries</span></div><p>OpenPinna is not a replacement for officer judgment, official department policy, or applicable law. It is designed to make approved guidance easier to access and easier to examine.</p><a className="text-link" href="#contact">Join the OpenPinna pilot <ArrowRight size={15} aria-hidden /></a></div><div className="feature-visual"><ResponsiveImage name="community" sizes="(max-width: 900px) calc(100vw - 32px), 560px" alt="Community members reviewing a city map and data together" /><div className="feature-caption">Public record / Shared understanding</div></div></div></section>

      <section className="faq-section section-pad" id="faq"><div className="shell"><div className="section-heading split-grid"><div><p className="eyebrow">Plain answers</p><h2>{faq.heading}</h2></div><p className="section-aside">More detail on <Link className="text-link" href="/platform">what OpenPinna does</Link>, <Link className="text-link" href="/pilot">how a pilot works</Link> and <Link className="text-link" href="/compare/axon-policy-chat">how it compares with Axon Policy Chat</Link>.</p></div><dl className="faq-list">{faq.items.map((f) => <div key={f.q}><dt>{f.q}</dt><dd>{f.a}</dd></div>)}</dl></div></section>

      <section className="contact-section section-pad" id="contact"><div className="shell contact-grid"><div><p className="eyebrow light">A clear next step</p><h2>Start a pilot conversation.</h2><p>Tell us what your department, public safety organization, or community partner is working on. Join the OpenPinna pilot or ask about the platform. We read every message and reply personally.</p><div className="contact-note"><Sparkles size={17} /><span>Do not include sensitive case evidence or confidential personal information.</span></div></div><div className="form-card"><ContactForm /></div></div></section>
    </main>
    <SiteFooter />
  </div>;
}
