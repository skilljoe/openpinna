import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";

const ROOT = import.meta.dirname;
const OUT_DIR = path.resolve(ROOT, "dist/public");

// Fills deploy-time values into the built HTML:
// - A Content-Security-Policy meta tag that narrows connect-src to this project's
//   Supabase ref. vercel.json sends the full policy as a header with *.supabase.co,
//   because headers there are static; browsers enforce both, so the ref wins.
// - The Cloudflare Web Analytics beacon, only when a token is configured.
function deployValues(env: Record<string, string>): Plugin {
  const ref = (env.VITE_SUPABASE_URL || "").match(/^https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  const beaconToken = env.VITE_CF_ANALYTICS_TOKEN;
  return {
    name: "openpinna-deploy-values",
    transformIndexHtml(html) {
      let out = html;
      if (ref) {
        const connect = `connect-src 'self' https://${ref}.supabase.co wss://${ref}.supabase.co https://cloudflareinsights.com`;
        out = out.replace("<meta charset=\"UTF-8\" />", `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${connect}" />`);
      } else {
        console.warn("[openpinna] VITE_SUPABASE_URL is not set: the Evidence System cannot connect, and connect-src stays at *.supabase.co.");
      }
      if (beaconToken) {
        const beacon = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: beaconToken })}'></script>`;
        out = out.replace("</body>", `  ${beacon}\n  </body>`);
      }
      return out;
    },
  };
}

export default defineConfig(({ mode, isSsrBuild }) => {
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
    // The SSR build (client/src/entry-server.tsx) is only used at build time by scripts/prerender.ts.
    build: isSsrBuild ? { outDir: path.resolve(ROOT, "dist/server"), emptyOutDir: true } : { outDir: OUT_DIR, emptyOutDir: true },
    server: {
      port: 3000,
      strictPort: false,
      host: true,
      // The forms post to Vercel Functions in /api. To try them locally, run `npx vercel dev`,
      // which serves the site and /api together.
      fs: { strict: true, deny: ["**/.*"] },
    },
  };
});
