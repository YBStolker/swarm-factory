import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** Injects the production CSP meta tag; dev keeps Vite's inline HMR preamble. */
function contentSecurityPolicy(): Plugin {
  return {
    name: "swarm-factory-csp",
    apply: "build",
    transformIndexHtml(html: string): string {
      const meta = `    <meta http-equiv="Content-Security-Policy" content="${CSP}" />\n`;
      return html.replace("</head>", `${meta}  </head>`);
    },
  };
}

/** Names third-party chunks so deployment checks can exclude vendor code. */
function manualChunks(id: string): string | undefined {
  if (id.includes("node_modules/typescript")) {
    return "vendor-typescript";
  }
  if (id.includes("node_modules/pixi.js") || id.includes("@pixi")) {
    return "vendor-pixi";
  }
  if (
    id.includes("node_modules/@codemirror") ||
    id.includes("node_modules/codemirror") ||
    id.includes("node_modules/@lezer")
  ) {
    return "vendor-editor";
  }
  if (id.includes("node_modules/react")) {
    return "vendor-react";
  }
  return undefined;
}

export default defineConfig({
  base: "./",
  plugins: [react(), contentSecurityPolicy()],
  worker: {
    format: "es",
    rollupOptions: { output: { manualChunks } },
  },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: {
    target: "es2022",
    rollupOptions: { output: { manualChunks } },
  },
});
