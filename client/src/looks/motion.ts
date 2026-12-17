// Motion for the redesign previews. Only runs when <html data-look> is set (see public/look.js),
// after React has hydrated, and never when the visitor prefers reduced motion.
// Everything it writes is on <html> or is a class React does not manage, so hydration is unaffected.

const REVEAL = [
  'main section .section-heading > *',
  'main section .split-grid > *',
  'main section .feature-grid > *',
  '.service-row',
  '.journal-card',
  '.analytics-card',
  '.data-category-panel',
  '.privacy-principle',
  '.flow-node',
  '.methodology',
  '.contact-grid > *',
  '.footer-grid > *',
].join(',');

export function startLookMotion() {
  const root = document.documentElement;
  if (!root.dataset.look) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Header state: scrolled, direction (for hide-on-scroll), and reading progress.
  let lastY = window.scrollY;
  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      const y = window.scrollY;
      root.toggleAttribute('data-scrolled', y > 12);
      if (Math.abs(y - lastY) > 6) root.dataset.scrollDir = y > lastY && y > 240 ? 'down' : 'up';
      lastY = y;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      root.style.setProperty('--lk-progress', String(max > 0 ? Math.min(1, y / max) : 0));
      ticking = false;
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  if (reduce || !('IntersectionObserver' in window)) return;

  // Gentle reveals: only for elements that start below the fold, so nothing on screen ever blinks.
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('lk-in');
      io.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });

  const seen = new WeakSet<Element>();
  const scan = () => {
    document.querySelectorAll<HTMLElement>(REVEAL).forEach((el) => {
      if (seen.has(el) || el.closest('.motion-reveal, .map-motion-reveal')) return;
      seen.add(el);
      if (el.getBoundingClientRect().top < window.innerHeight) return;
      const siblings = el.parentElement ? Array.from(el.parentElement.children) : [];
      el.style.setProperty('--lk-i', String(Math.min(6, Math.max(0, siblings.indexOf(el)))));
      el.classList.add('lk-pending');
      io.observe(el);
    });
  };
  scan();
  // Client-side navigation renders new pages into #root.
  const app = document.getElementById('root');
  if (app) new MutationObserver(() => requestAnimationFrame(scan)).observe(app, { childList: true, subtree: true });
}
