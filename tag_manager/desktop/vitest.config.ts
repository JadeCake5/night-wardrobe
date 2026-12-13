import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "renderer/src"),
      "@electron": path.resolve(rootDir, "electron"),
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: [path.resolve(rootDir, "tests/setup.ts")],
    include: ["tests/**/*.test.{ts,tsx}"],
    css: false,
  },
});
