// Civic Signal Editorial component: the header is a clear public wayfinding rail with a separate secure-workspace lane.
import { useState } from 'react';
import { Link } from 'wouter';
import { Menu, X, ArrowUpRight } from 'lucide-react';

const navItems = [
  ['Platform', '#services'],
  ['Data & business case', '/data'],
  ['About', '/about'],
  ['How it works', '#how-it-works'],
  ['Responsible AI', '#responsible-ai'],
  ['Pilot program', '#contact'],
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  return (
    <header className="site-header">
      <div className="shell header-inner">
        <Link href="/" className="brand" aria-label="OpenPinna home">
          <img src="/brand/openpinna-logo.png" alt="OpenPinna" />
        </Link>
        <nav className="desktop-nav" aria-label="Primary navigation">
          {navItems.map(([label, href]) => <a key={href} href={href}>{label}</a>)}
        </nav>
        <div className="header-actions">
          <a className="header-video" href="https://vimeo.com/946742789" target="_blank" rel="noreferrer">Watch the film <ArrowUpRight size={15} /></a>
          <Link href="/evidence" className="portal-link">Evidence System <ArrowUpRight size={15} /></Link>
        </div>
        <button className="menu-toggle" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <X size={22} /> : <Menu size={22} />}
        </button>
      </div>
      {open && <nav className="mobile-nav shell" aria-label="Mobile navigation">
        {navItems.map(([label, href]) => <a key={href} href={href} onClick={() => setOpen(false)}>{label}</a>)}
        <a href="https://vimeo.com/946742789" target="_blank" rel="noreferrer">Watch the film <ArrowUpRight size={15} /></a>
        <Link href="/evidence" onClick={() => setOpen(false)}>Open Evidence System <ArrowUpRight size={15} /></Link>
      </nav>}
    </header>
  );
}
