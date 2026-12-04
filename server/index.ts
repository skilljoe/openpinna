// Local production preview server. Production hosting is Vercel (see docs/DEPLOY.md and
// vercel.json), which serves the same built files plus the form functions in /api.
import express from "express";
import { createServer } from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const server = createServer(app);
  const staticPath = process.env.NODE_ENV === "production" ? path.resolve(__dirname, "public") : path.resolve(__dirname, "..", "dist", "public");

  // Serve prerendered pages (route/index.html) and assets; unknown paths get a real 404.
  app.use(express.static(staticPath, { extensions: ["html"] }));
  app.use((_req, res) => {
    const notFound = path.join(staticPath, "404.html");
    res.status(404);
    if (fs.existsSync(notFound)) res.sendFile(notFound);
    else res.send("Not found");
  });

  const port = process.env.PORT || 3000;
  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}

startServer().catch(console.error);
