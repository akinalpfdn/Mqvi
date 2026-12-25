import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { publicFiles } from "./src/seo/publicPages";

// The desktop/web release version (root package.json), stamped into client error reports. A
// build context of client/ alone (docker-compose.dev.yml) has no root package.json: no version.
function readAppVersion(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "";
  }
}
const appVersion = readAppVersion();

// Development-only microphone trace (src/audio/micTrace.ts): with MIC_TRACE_FILE set, the dev server
// appends the lines the app posts to that file, so a run on real hardware can be read afterwards.
const micTraceFile = process.env.MIC_TRACE_FILE ?? "";
function micTracePlugin(): Plugin {
  return {
    name: "mqvi-mic-trace",
    apply: "serve",
    configureServer(server) {
      if (!micTraceFile) return;
      server.middlewares.use("/__mic-trace", (req, res) => {
        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          if (body) appendFileSync(micTraceFile, body.endsWith("\n") ? body : `${body}\n`);
          res.statusCode = 204;
          res.end();
        });
      });
    },
  };
}

// The pages the server sends to visitors and crawlers instead of the empty shell. The desktop and
// mobile apps go on opening index.html.
function publicPagesPlugin(): Plugin {
  return {
    name: "mqvi-public-pages",
    apply: "build",
    writeBundle({ dir }) {
      const out = dir ?? "dist";
      const files = publicFiles(readFileSync(join(out, "index.html"), "utf8"));
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(out, name)), { recursive: true });
        writeFileSync(join(out, name), text);
      }
    },
  };
}

// https://vite.dev/config/
// command: "serve" → dev server (vite dev), "build" → production build (vite build)
//
// Why does base differ between dev and build?
// - Dev (serve): base "/" → script src="/src/main.tsx" (absolute)
//   With SPA routing, nested paths like /invite/abc resolve JS modules correctly.
//   If "./" → browser resolves ./src/main.tsx as /invite/src/main.tsx → 404.
//
// - Build: base "./" → script src="./assets/index-xxx.js" (relative)
//   Electron file:// and Capacitor capacitor:// use relative paths.
//   Absolute "/" → wrong path resolution. Relative "./" works correctly.
export default defineConfig(({ command }) => ({
  plugins: [react(), micTracePlugin(), publicPagesPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __MIC_TRACE__: JSON.stringify(command === "serve" && micTraceFile !== ""),
  },
  clearScreen: false,
  server: {
    port: 3030,
    strictPort: true, // Fail if port is taken — Electron dev expects a fixed port
    // Allow importing release-notes/*.md from the repo root (one level above client/).
    fs: { allow: [".."] },
    // Backend API proxy — routes /api/* and /ws/* to the Go backend in development.
    proxy: {
      "/api": {
        target: "http://localhost:9090",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://localhost:9090",
        ws: true,
      },
    },
  },
  envPrefix: ["VITE_"],
  base: command === "serve" ? "/" : "./",
  build: {
    // Electron (Chromium) and Capacitor (WKWebView/Android WebView) both support modern JS
    target: "chrome120",
    minify: "esbuild",
    sourcemap: false,
  },
  esbuild:
    command === "build"
      ? { pure: ["console.log", "console.warn", "console.debug", "console.info"] }
      : undefined,
}));
