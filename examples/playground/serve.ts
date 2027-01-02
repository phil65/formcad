import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
const PORT = Number(process.env.PORT ?? 4173);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
};

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/" || rel === "") rel = "/examples/playground/index.html";
    else if (rel === "/worker.js" || rel === "/presets.js" || rel === "/ai-drawer.js") {
      rel = `/examples/playground${rel}`;
    }

    const filePath = path.resolve(ROOT, `.${rel}`);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }
    const file = Bun.file(filePath);
    if (!(await file.exists())) {
      return new Response("Not Found", { status: 404 });
    }
    const ext = path.extname(filePath).toLowerCase();
    return new Response(file, {
      headers: {
        "Content-Type": MIME[ext] ?? "application/octet-stream",
        "Cache-Control": ext === ".wasm" ? "public, max-age=3600" : "no-cache",
      },
    });
  },
});

console.log(`formcad playground: http://localhost:${server.port}`);
