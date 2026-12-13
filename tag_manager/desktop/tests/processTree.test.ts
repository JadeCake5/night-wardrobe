// @vitest-environment node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { terminateProcessTree, terminateProcessTreeSync } from "../electron/pythonSidecar";

describe("Windows 真实进程树回收", () => {
  it.runIf(process.platform === "win32")("taskkill 同时终止本测试创建的父进程和子进程", async () => {
    const code = "const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});console.log(child.pid);setInterval(()=>{},1000);";
    const parent = spawn(process.execPath, ["-e", code], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const exited = once(parent, "exit");
    let childPid = 0;
    try {
      const [chunk] = await once(parent.stdout!, "data");
      childPid = Number(String(chunk).trim());
      expect(childPid).toBeGreaterThan(0);
      await terminateProcessTree(parent.pid!);
      await exited;
      expect(() => process.kill(childPid, 0)).toThrow();
    } finally {
      terminateProcessTreeSync(parent.pid!);
      if (childPid) terminateProcessTreeSync(childPid);
    }
  }, 20_000);
});
