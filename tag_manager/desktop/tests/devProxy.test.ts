// @vitest-environment node
import { describe, expect, it } from "vitest";
import config from "../vite.config";

describe("Vite 双模旧页代理", () => {
  it("旧页链接和表单全部代理且不截获 React 开发资源", () => {
    const patterns = Object.keys(config.server!.proxy!).filter((key) => key.startsWith("^")).map((key) => new RegExp(key));
    for (const url of ["/?embed=1", "/?q=1&embed=1", "/tags?embed=1", "/comfy-deploy?embed=1", "/llm?embed=1", "/add-tag", "/scan-gallery"]) {
      expect(patterns.some((pattern) => pattern.test(url)), url).toBe(true);
    }
    for (const url of ["/", "/?v=1", "/src/main.tsx", "/@vite/client", "/@react-refresh", "/node_modules/.vite/deps/react.js", "/index.html", "/favicon.svg", "/favicon.svg?v=1"]) {
      expect(patterns.some((pattern) => pattern.test(url)), url).toBe(false);
    }
  });
});
