import { createRoot, hydrateRoot } from "react-dom/client";
import App from "./App";
// Same order as before pages were split: the Data and About stylesheet comes first.
import "./data-page.css";
import "./index.css";
import "./controls.css";
import { pageFor } from "./lib/pages";
import "./looks/index.css";
import { startLookMotion } from "./looks/motion";

// Public pages arrive with their HTML already rendered at build time (scripts/prerender.ts), so
// React hydrates it once the page's own chunk has loaded (the HTML preloads it). Evidence System
// pages and unknown URLs arrive empty and render here.
const container = document.getElementById("root")!;
if (container.firstElementChild) {
  const page = pageFor(window.location.pathname);
  (page ? page.preload() : Promise.resolve()).catch(() => undefined).finally(() => { hydrateRoot(container, <App />); requestAnimationFrame(startLookMotion); });
} else {
  createRoot(container).render(<App />);
  requestAnimationFrame(startLookMotion);
}
