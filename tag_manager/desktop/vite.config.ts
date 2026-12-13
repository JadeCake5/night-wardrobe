import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const rendererRoot = path.resolve(rootDir, "renderer");
const staticAppOutDir = path.resolve(rootDir, "../static/app");
const backendUrl = process.env.WARDROBE_API_URL || "http://127.0.0.1:8765";

export default defineConfig({
  root: rendererRoot,
  base: "./",
  plugins: [react(), tailwindcss(), {
    name: "normalize-html-newlines",
    // Windows 检出的 CRLF 不能与 Vite 注入片段的 LF 混合生成重复回车。
    transformIndexHtml: { order: "pre", handler: (html) => html.replace(/\r\n/g, "\n") },
  }],
  resolve: {
    alias: {
      "@": path.resolve(rendererRoot, "src"),
      "@electron": path.resolve(rootDir, "electron"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": backendUrl,
      "/static": backendUrl,
      "/gallery-files": backendUrl,
      "/workflow-files": backendUrl,
      "/lora-previews": backendUrl,
      // React 使用 HashRouter；保留 Vite 自身入口，其余旧页面、表单和资源交给后端。
      "^/\\?(?:[^#]*&)?embed=1(?:&|$)": backendUrl,
      "^/(?!$|\\?|@|src/|node_modules/|index\\.html(?:\\?|$)|favicon\\.svg(?:\\?|$))": backendUrl,
    },
  },
  build: {
    outDir: staticAppOutDir,
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
  },
});
