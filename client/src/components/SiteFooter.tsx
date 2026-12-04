// Shared footer: mission, navigation, company contacts, legal pages and the data boundary.
import { Mail, ArrowUpRight } from 'lucide-react';
import { Link } from 'wouter';
import { ASSETS, CONTACT_EMAIL, FILM_URL, LINKEDIN_URL } from '@/lib/site';

export function SiteFooter() {
  return <footer className="site-footer">
    <div className="shell footer-grid">
      <div className="footer-brand">
        <img src={ASSETS.logo} alt="OpenPinna" />
        <p>Helping officers and communities reach fairer outcomes through clear, accountable guidance.</p>
      </div>
      <nav aria-label="Explore">
        <p className="footer-label">Explore</p>
        <Link href="/#story">Our story</Link>
        <Link href="/#services">What we build</Link>
        <Link href="/data">Data</Link>
        <Link href="/journal">Journal</Link>
        <Link href="/about">About</Link>
        <Link href="/#contact">Contact</Link>
      </nav>
      <nav aria-label="Trust">
        <p className="footer-label">Trust</p>
        <Link href="/security">Security</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/evidence">Evidence System sign-in</Link>
      </nav>
      <div>
        <p className="footer-label">Connect</p>
        <a href={`mailto:${CONTACT_EMAIL}`}><Mail size={14} aria-hidden /> {CONTACT_EMAIL}</a>
        <a href={FILM_URL} target="_blank" rel="noreferrer">Watch the film <ArrowUpRight size={14} aria-hidden /></a>
        <a href={LINKEDIN_URL} target="_blank" rel="noreferrer">LinkedIn <ArrowUpRight size={14} aria-hidden /></a>
      </div>
    </div>
    <div className="shell footer-bottom">
      <span>© 2026 OpenPinna. Public-interest technology for safer, fairer communities.</span>
      <span>Figures come from public records and are labelled reported, estimated, or still being compiled. Sources are listed on the <Link href="/data">Data</Link> page.</span>
    </div>
  </footer>;
}
