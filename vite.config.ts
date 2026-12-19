import { readFile } from "node:fs/promises";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const EXCALIDRAW_ASSET_BASE = "/excalidraw-assets/";
const EXCALIDRAW_PROD_DIR = resolve(projectRoot, "node_modules/@excalidraw/excalidraw/dist/prod");
const EXCALIDRAW_DIRS = ["fonts", "data"];

const ASSET_MIME: Record<string, string> = {
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function excalidrawAssetsMiddleware(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const method = (req.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return next();
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith(EXCALIDRAW_ASSET_BASE)) return next();

  let rel: string;
  try {
    rel = decodeURIComponent(pathname.slice(EXCALIDRAW_ASSET_BASE.length));
  } catch {
    res.statusCode = 400;
    res.end("bad path");
    return;
  }
  const full = resolve(EXCALIDRAW_PROD_DIR, rel);
  if (full !== EXCALIDRAW_PROD_DIR && !full.startsWith(EXCALIDRAW_PROD_DIR + sep)) {
    res.statusCode = 403;
    res.end("forbidden");
    return;
  }
  if (!existsSync(full) || !statSync(full).isFile()) return next();

  res.statusCode = 200;
  res.setHeader("content-type", ASSET_MIME[extname(full).toLowerCase()] || "application/octet-stream");
  res.setHeader("content-length", String(statSync(full).size));
  res.setHeader("cache-control", "public, max-age=31536000, immutable");
  if (method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(full)
    .on("error", () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    })
    .pipe(res);
}

/**
 * Serves Excalidraw's runtime font files from this origin in dev/preview and
 * copies them into the client build as /excalidraw-assets/**. The client sets
 * window.EXCALIDRAW_ASSET_PATH to that path so the esm.sh fallback is never hit.
 */
function excalidrawLocalAssets(): Plugin {
  return {
    name: "crab-excalidraw-local-assets",
    configureServer(server) {
      server.middlewares.use(excalidrawAssetsMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(excalidrawAssetsMiddleware);
    },
    generateBundle() {
      if (this.environment && this.environment.name !== "client") return;
      for (const dir of EXCALIDRAW_DIRS) {
        const sourceDir = join(EXCALIDRAW_PROD_DIR, dir);
        if (!existsSync(sourceDir)) continue;
        for (const file of walkFiles(sourceDir)) {
          const rel = file.slice(EXCALIDRAW_PROD_DIR.length + 1).split(sep).join("/");
          this.emitFile({
            type: "asset",
            fileName: `excalidraw-assets/${rel}`,
            source: readFileSync(file),
          });
        }
      }
    },
  };
}

// Serve only the gallery in dev. Keep unknown routes and the Worker root intact.
const gallery: Plugin = {
  name: "crab-dev-gallery",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.method !== "GET" || !/^\/dev\/ui\/?$/.test(req.url?.split("?")[0] ?? "")) return next();
      try {
        const html = await readFile(resolve(server.config.root, "index.html"), "utf8");
        const page = await server.transformIndexHtml("/index.html", html);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(page);
      } catch (error) {
        next(error);
      }
    });
  },
};

// The server-rendered sign-in page (worker/pages/signin.ts) loads its GSAP sketch from a
// stable URL. The build emits it as /assets/signin.js; in dev that URL maps to the source.
const SIGNIN_ENTRY = "app/signin/main.ts";
const signinAsset: Plugin = {
  name: "crab-signin-asset",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.method === "GET" && (req.url ?? "").split("?")[0] === "/assets/signin.js") req.url = `/${SIGNIN_ENTRY}`;
      next();
    });
  },
};

// One build produces the Worker (worker/index.ts) and the client assets
// (index.html + public/). Pick the target with CLOUDFLARE_ENV=preview.
export default defineConfig({
  plugins: [gallery, signinAsset, react(), tailwindcss(), cloudflare(), excalidrawLocalAssets()],
  build: { sourcemap: true },
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: { index: resolve(projectRoot, "index.html"), signin: resolve(projectRoot, SIGNIN_ENTRY) },
          output: {
            entryFileNames: (chunk: { name: string }) => (chunk.name === "signin" ? "assets/signin.js" : "assets/[name]-[hash].js"),
          },
        },
      },
    },
  },
});
