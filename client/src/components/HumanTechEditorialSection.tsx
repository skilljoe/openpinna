// Civic Signal Editorial component: human capability stays central while technology makes trusted context easier to use.
import { ResponsiveImage } from '@/components/ResponsiveImage';
import { useEffect } from 'react';
import { ArrowUpRight, Check, Eye, Hand, Scale, ArrowRight } from 'lucide-react';

const moments = [
  ['01', 'See the context', 'Bring authorized policy, public safety, and situation-specific information closer to the moment it matters.'],
  ['02', 'Surface the guidance', 'Make relevant reference knowledge easier to examine without pretending that a system can decide what people should do.'],
  ['03', 'Decide with care', 'Keep professional responsibility, community impact, and human judgment at the center of the next step.']
];

export function HumanTechEditorialSection() {
  useEffect(() => {
    const elements = document.querySelectorAll<HTMLElement>('.human-tech-section .motion-reveal');
    if (!('IntersectionObserver' in window)) {
      elements.forEach((element) => element.classList.add('is-visible'));
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.16, rootMargin: '0px 0px -8% 0px' });
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return <section className="human-tech-section section-pad" id="human-tech"><div className="shell">
    <div className="human-tech-hero"><div className="human-tech-kicker"><span className="eyebrow">09 · Human capability, augmented</span><span className="human-tech-rule" /></div><h2 className="motion-reveal reveal-up">Technology should sharpen<br /><em>human judgment.</em></h2><p className="human-tech-lede motion-reveal reveal-up reveal-delay-1">The most useful systems do not take over the moment. They help people see it more clearly.</p></div>
    <div className="human-tech-grid"><div className="human-tech-visual motion-reveal reveal-left"><ResponsiveImage name="community" sizes="(max-width: 820px) calc(100vw - 32px), 640px" alt="People reviewing a city map and information together" /><div className="human-tech-caption"><span>OpenPinna / Human capability augmented</span><span>Context · guidance · judgment</span></div></div><div className="human-tech-copy motion-reveal reveal-right"><p className="pull-quote">“The goal is not to replace the person making the decision. It is to make trusted information easier to use when the decision matters.”</p><p>OpenPinna is being designed around a practical partnership between people and technology. The platform can help organize relevant context and surface approved reference knowledge, while the people closest to the situation remain responsible for interpreting it.</p><div className="human-tech-boundary"><Scale size={18} /><span>Technology can assist the process. It cannot carry the responsibility.</span></div><a className="text-link" href="#data">Explore the data-to-guidance model <ArrowRight size={15} aria-hidden /></a></div></div>
    <div className="human-tech-moments">{moments.map(([number, title, text], index) => <article className={`human-tech-moment motion-reveal reveal-up reveal-delay-${index + 1}`} key={number}><span className="human-tech-number">{number}</span><div className="human-tech-icon">{index === 0 ? <Eye size={19} /> : index === 1 ? <Hand size={19} /> : <Check size={19} />}</div><h3>{title}</h3><p>{text}</p></article>)}</div>
  </div></section>;
}
