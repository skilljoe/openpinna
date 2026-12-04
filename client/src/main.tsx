import { createRoot, hydrateRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import "./controls.css";

// Public pages arrive with their HTML already rendered at build time (scripts/prerender.ts), so
// React hydrates it. Evidence System pages and unknown URLs arrive empty and render here.
const container = document.getElementById("root")!;
if (container.firstElementChild) hydrateRoot(container, <App />);
else createRoot(container).render(<App />);
