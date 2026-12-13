// @vitest-environment node
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { transpileModule, ModuleKind } from "typescript";
import { describe, expect, it, vi } from "vitest";
import { installStdioGuards } from "../electron/stdio";

describe("主进程无控制台诊断输出", () => {
  it("异步 EPIPE 不触发未处理异常且后续输出静默停止", () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const write = vi.spyOn(stderr, "write");
    const diagnostics = installStdioGuards(stdout, stderr);
    expect(() => stderr.emit("error", Object.assign(new Error("模拟父管道断开"), { code: "EPIPE" }))).not.toThrow();
    expect(diagnostics.error("诊断消息")).toBe(false);
    expect(write).not.toHaveBeenCalled();
    diagnostics.dispose();
    expect(stdout.listenerCount("error")).toBe(0);
    expect(stderr.listenerCount("error")).toBe(0);
  });

  it("同步输出 EPIPE 同样被容忍且不吞掉其他故障", () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    vi.spyOn(stdout, "write").mockImplementation(() => { throw Object.assign(new Error("模拟管道关闭"), { code: "EPIPE" }); });
    const diagnostics = installStdioGuards(stdout, stderr);
    expect(diagnostics.info("启动诊断")).toBe(false);
    expect(() => stderr.emit("error", Object.assign(new Error("其他故障"), { code: "EIO" }))).toThrow("其他故障");
    diagnostics.dispose();
  });

  it("真实父进程关闭 stdout 管道后子进程仍能正常退出", async () => {
    const source = fs.readFileSync("electron/stdio.ts", "utf8");
    const compiled = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
    const code = `${compiled}\nconst log=exports.installStdioGuards();setTimeout(()=>log.info('诊断'.repeat(100000)),30);setTimeout(()=>{log.error('断开管道后仍正常运行');},150);`;
    const child = spawn(process.execPath, ["-e", code], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const exited = once(child, "close");
    const errors: string[] = [];
    child.stderr.on("data", (chunk) => errors.push(String(chunk)));
    child.stdout.destroy();
    expect((await exited)[0]).toBe(0);
    expect(errors.join("")).toContain("断开管道后仍正常运行");
    expect(errors.join("")).not.toContain("Unhandled");
  });
});
