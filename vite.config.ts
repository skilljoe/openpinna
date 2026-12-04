import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";

const ROOT = import.meta.dirname;
const OUT_DIR = path.resolve(ROOT, "dist/public");

// Fills deploy-time values into static files after the build:
// - _headers: the Supabase project ref in the Content-Security-Policy.
// - index.html: the Cloudflare Web Analytics beacon, only when a token is configured.
function deployValues(env: Record<string, string>): Plugin {
  const ref = (env.VITE_SUPABASE_URL || "").match(/^https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  const beaconToken = env.VITE_CF_ANALYTICS_TOKEN;
  return {
    name: "openpinna-deploy-values",
    transformIndexHtml(html) {
      if (!beaconToken) return html;
      const beacon = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: beaconToken })}'></script>`;
      return html.replace("</body>", `  ${beacon}\n  </body>`);
    },
    closeBundle() {
      const headers = path.join(OUT_DIR, "_headers");
      if (!fs.existsSync(headers)) return;
      const text = fs.readFileSync(headers, "utf8");
      if (ref) fs.writeFileSync(headers, text.replaceAll("SUPABASE_REF", ref));
      else if (text.includes("SUPABASE_REF")) this.warn("VITE_SUPABASE_URL is not set: _headers still contains the SUPABASE_REF placeholder.");
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ROOT, "VITE_");
  return {
    plugins: [react(), tailwindcss(), deployValues(env)],
    resolve: {
      alias: {
        "@": path.resolve(ROOT, "client", "src"),
      },
    },
    envDir: ROOT,
    root: path.resolve(ROOT, "client"),
    build: { outDir: OUT_DIR, emptyOutDir: true },
    server: {
      port: 3000,
      strictPort: false,
      host: true,
      // Forms post to Cloudflare Pages Functions; run `npx wrangler pages dev` on 8788 to test them locally.
      proxy: { "/api": "http://localhost:8788" },
      fs: { strict: true, deny: ["**/.*"] },
    },
  };
});
