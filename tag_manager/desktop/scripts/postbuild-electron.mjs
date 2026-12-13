// 主进程使用 CommonJS；沙箱 preload 必须打包为只依赖 electron 的单文件；
// 同步复制 ../static/app 到 dist-electron/renderer-dist，供 Portable 便携版直接从 app.asar 加载 UI。
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(scriptDir, "..", "dist-electron");
const staticAppDir = path.resolve(scriptDir, "..", "..", "static", "app");
const rendererDistDir = path.join(distDir, "renderer-dist");

mkdirSync(distDir, { recursive: true });
writeFileSync(
  path.join(distDir, "package.json"),
  JSON.stringify({ type: "commonjs" }, null, 2) + "\n",
  "utf-8",
);

await build({
  configFile: false,
  build: {
    outDir: distDir,
    emptyOutDir: false,
    minify: false,
    lib: {
      entry: path.resolve(scriptDir, "../electron/preload.ts"),
      formats: ["cjs"],
      fileName: () => "preload.js",
    },
    rolldownOptions: { external: ["electron"] },
  },
});

if (existsSync(staticAppDir)) {
  rmSync(rendererDistDir, { recursive: true, force: true });
  cpSync(staticAppDir, rendererDistDir, { recursive: true });
}
