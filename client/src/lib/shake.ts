// One short shake for a field or message that needs attention. index.css skips the movement with reduced motion.
export function shake(el: Element | null | undefined) {
  if (!el) return;
  el.classList.remove('is-shaking');
  void (el as HTMLElement).offsetWidth;
  el.classList.add('is-shaking');
  el.addEventListener('animationend', () => el.classList.remove('is-shaking'), { once: true });
}
