// Build-time renderer: scripts/prerender.ts calls render() for each public route and writes the
// HTML into that route's index.html, so the full page text is in the HTML before any script runs.
// The browser then hydrates it (see main.tsx).
import { renderToString } from 'react-dom/server';
import { Router } from 'wouter';
import App from './App';
import { preloadPublicPages } from './lib/pages';

export async function render(url: string) {
  await preloadPublicPages(); // pages render synchronously once loaded (lib/pages.tsx)
  return renderToString(<Router ssrPath={url}><App /></Router>);
}
