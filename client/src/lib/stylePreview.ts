// Temporary: lets Joey compare the two button styles on preview deployments.
// Removed once a direction is chosen. Never shown on the production domains.
const KEY = "op-cta";
const STYLES = { a: "A · Soft pill", b: "B · Gradient glow" } as const;
type Style = keyof typeof STYLES;

export function initStylePreview() {
  if (typeof window === "undefined") return;
  const isPreview = /localhost|127\.0\.0\.1|vercel\.app$/.test(location.hostname);
  const fromUrl = new URLSearchParams(location.search).get("cta");
  let style: Style = "a";
  try {
    if (fromUrl === "a" || fromUrl === "b") sessionStorage.setItem(KEY, fromUrl);
    const saved = sessionStorage.getItem(KEY);
    if (saved === "a" || saved === "b") style = saved;
  } catch { /* storage blocked: keep default */ }
  document.documentElement.dataset.cta = style;
  if (!isPreview) return;

  const bar = document.createElement("div");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Button style preview");
  bar.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;display:flex;gap:4px;padding:4px;border-radius:999px;background:rgba(18,19,26,.88);backdrop-filter:blur(10px);box-shadow:0 10px 30px rgba(0,0,0,.3);font:600 12px 'Space Grotesk Variable',sans-serif";
  const paint = () => bar.querySelectorAll("button").forEach((b) => {
    const on = b.dataset.style === document.documentElement.dataset.cta;
    b.style.background = on ? "#fff" : "transparent";
    b.style.color = on ? "#12131a" : "rgba(255,255,255,.75)";
    b.setAttribute("aria-pressed", String(on));
  });
  (Object.keys(STYLES) as Style[]).forEach((key) => {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.style = key; b.textContent = STYLES[key];
    b.style.cssText = "border:0;border-radius:999px;padding:8px 14px;cursor:pointer";
    b.onclick = () => { document.documentElement.dataset.cta = key; try { sessionStorage.setItem(KEY, key); } catch { /* ignore */ } paint(); };
    bar.appendChild(b);
  });
  const mount = () => { document.body.appendChild(bar); paint(); };
  if (document.body) mount(); else addEventListener("DOMContentLoaded", mount);
}
