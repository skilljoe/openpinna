import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import "./controls.css";
import { initStylePreview } from "./lib/stylePreview";

initStylePreview();
createRoot(document.getElementById("root")!).render(<App />);
