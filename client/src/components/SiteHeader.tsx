// Shared header: public wayfinding plus a separate lane to the Evidence System sign-in.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { Menu, X, ArrowUpRight } from 'lucide-react';
import { FilmButton } from '@/components/FilmDialog';
import { ASSETS } from '@/lib/site';

const navItems: [string, string][] = [
  ['Platform', '/#services'],
  ['How it works', '/#how-it-works'],
  ['Impact atlas', '/#impact'],
  ['Data & business case', '/data'],
  ['Responsible AI', '/#responsible-ai'],
  ['Journal', '/journal'],
  ['About', '/about'],
  ['Pilot program', '/#contact'],
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); toggle.current?.focus(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <header className="site-header">
      <a className="skip-link" href="#main">Skip to content</a>
      <div className="shell header-inner">
        <Link href="/" className="brand" aria-label="OpenPinna home">
          <img src={ASSETS.logo} alt="OpenPinna" width={148} height={40} />
        </Link>
        <nav className="desktop-nav" aria-label="Primary navigation">
          {navItems.map(([label, href]) => <Link key={href} href={href}>{label}</Link>)}
        </nav>
        <div className="header-actions">
          <FilmButton className="header-video" label="Watch the film" />
          <Link href="/evidence" className="portal-link">Evidence System <ArrowUpRight size={15} aria-hidden /></Link>
        </div>
        <button ref={toggle} type="button" className="menu-toggle" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="mobile-nav" onClick={() => setOpen(!open)}>
          {open ? <X size={22} aria-hidden /> : <Menu size={22} aria-hidden />}
        </button>
      </div>
      {open && <nav id="mobile-nav" className="mobile-nav shell" aria-label="Mobile navigation">
        {navItems.map(([label, href]) => <Link key={href} href={href} onClick={() => setOpen(false)}>{label}</Link>)}
        <FilmButton className="mobile-film" label="Watch the film" />
        <Link href="/evidence" onClick={() => setOpen(false)}>Evidence System sign-in <ArrowUpRight size={15} aria-hidden /></Link>
      </nav>}
    </header>
  );
}
