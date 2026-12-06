import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { parseDoc } from "./client/src/lib/markdown";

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

// Markdown in /content becomes data at build time: `file.md?doc` is the whole document with its
// HTML, `file.md?meta` only its title, description and series (see client/src/lib/content.ts).
function markdownDocs(): Plugin {
  return {
    name: "openpinna-markdown",
    enforce: "pre",
    load(id) {
      const m = /^(.+\.md)\?(doc|meta)$/.exec(id);
      if (!m) return null;
      this.addWatchFile(m[1]);
      const doc = parseDoc(fs.readFileSync(m[1], "utf8"), path.basename(m[1], ".md"));
      const { html, ...meta } = doc;
      return `export default ${JSON.stringify(m[2] === "doc" ? { ...meta, html } : meta)};`;
    },
  };
}

// Files the review tools load at run time, served from this site rather than a CDN: the MediaPipe
// vision runtime (face and object suggestions in the redaction editor) and pdf.js's fonts, character
// maps and image decoders (the PDF viewer). Served from node_modules in development and copied into
// the build under /vendor.
const VENDOR: { from: string; to: string }[] = [
  { from: "node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js", to: "vendor/mediapipe/vision_wasm_internal.js" },
  { from: "node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm", to: "vendor/mediapipe/vision_wasm_internal.wasm" },
  { from: "node_modules/pdfjs-dist/cmaps", to: "vendor/pdfjs/cmaps" },
  { from: "node_modules/pdfjs-dist/standard_fonts", to: "vendor/pdfjs/standard_fonts" },
  { from: "node_modules/pdfjs-dist/wasm", to: "vendor/pdfjs/wasm" },
];
function vendorFiles(): Plugin {
  const files = () => VENDOR.flatMap(({ from, to }) => {
    const abs = path.resolve(ROOT, from);
    if (!fs.statSync(abs).isDirectory()) return [{ abs, to }];
    return fs.readdirSync(abs).filter((f) => fs.statSync(path.join(abs, f)).isFile()).map((f) => ({ abs: path.join(abs, f), to: `${to}/${f}` }));
  });
  const TYPES: Record<string, string> = { ".js": "text/javascript", ".wasm": "application/wasm" };
  return {
    name: "openpinna-vendor-files",
    configureServer(server) {
      const map = new Map(files().map((f) => [`/${f.to}`, f.abs]));
      server.middlewares.use((req, res, next) => {
        const file = map.get((req.url ?? "").split("?")[0]);
        if (!file) return next();
        res.setHeader("content-type", TYPES[path.extname(file)] ?? "application/octet-stream");
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const f of files()) this.emitFile({ type: "asset", fileName: f.to, source: fs.readFileSync(f.abs) });
    },
  };
}

export default defineConfig(({ mode, isSsrBuild }) => {
  const env = loadEnv(mode, ROOT, "VITE_");
  return {
    plugins: [markdownDocs(), react(), tailwindcss(), deployValues(env), ...(isSsrBuild ? [] : [vendorFiles()])],
    resolve: {
      alias: {
        "@": path.resolve(ROOT, "client", "src"),
      },
    },
    envDir: ROOT,
    root: path.resolve(ROOT, "client"),
    // The SSR build (client/src/entry-server.tsx) is only used at build time by scripts/prerender.ts.
    // The client build writes a manifest so the prerender can preload each page's own chunks; the
    // prerender deletes it afterwards.
    build: isSsrBuild ? { outDir: path.resolve(ROOT, "dist/server"), emptyOutDir: true } : { outDir: OUT_DIR, emptyOutDir: true, manifest: true },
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
