// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_SAFETENSORS_HEADER_BYTES } from "../electron/types";

vi.mock("electron", () => ({
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
  shell: { showItemInFolder: vi.fn(), openExternal: vi.fn() },
}));

import { readSafetensorsHeaderFromFile } from "../electron/ipc";

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wardrobe-st-"));
  tmpDirs.push(dir);
  return dir;
}

function writeSafetensorsFixture(
  filePath: string,
  headerJson: string,
  trailingBytes = 2048,
): void {
  const headerBuf = Buffer.from(headerJson, "utf-8");
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64LE(BigInt(headerBuf.length), 0);
  const weightTail = Buffer.alloc(trailingBytes, 0xcd);
  fs.writeFileSync(filePath, Buffer.concat([lenBuf, headerBuf, weightTail]));
}

describe("Electron 主进程只读解析 .safetensors 文件头", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("拒绝非法 UTF-8，且异常后释放真实文件句柄", async () => {
    const target = path.join(makeTempDir(), "损坏.safetensors");
    const header = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);
    const prefix = Buffer.alloc(8);
    prefix.writeBigUInt64LE(BigInt(header.length));
    fs.writeFileSync(target, Buffer.concat([prefix, header]));
    await expect(readSafetensorsHeaderFromFile(target)).rejects.toThrow(/UTF-8 JSON/);
    fs.unlinkSync(target);
    expect(fs.existsSync(target)).toBe(false);
  });

  it.each(["stat", "read"])("%s 异常也必须关闭句柄", async (failure) => {
    const handle = {
      stat: vi.fn().mockResolvedValue({ isFile: () => true, size: 100 }),
      read: vi.fn().mockRejectedValue(new Error("模拟读取失败")),
      close: vi.fn().mockResolvedValue(undefined),
    };
    if (failure === "stat") handle.stat.mockRejectedValue(new Error("模拟状态失败"));
    vi.spyOn(fs.promises, "open").mockResolvedValue(handle as unknown as fs.promises.FileHandle);
    await expect(readSafetensorsHeaderFromFile("测试.safetensors")).rejects.toThrow(/模拟/);
    expect(handle.close).toHaveBeenCalledTimes(1);
  });

  it("不足 8B 时不发起读取，uint64 溢出头长只读前缀即拒绝", async () => {
    const handle = {
      stat: vi.fn().mockResolvedValue({ isFile: () => true, size: 7 }),
      read: vi.fn(async (buf: Buffer) => {
        buf.writeBigUInt64LE(0xffffffffffffffffn);
        return { bytesRead: 8, buffer: buf };
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(fs.promises, "open").mockResolvedValue(handle as unknown as fs.promises.FileHandle);
    await expect(readSafetensorsHeaderFromFile("测试.safetensors")).rejects.toThrow(/文件过小/);
    expect(handle.read).not.toHaveBeenCalled();
    handle.stat.mockResolvedValue({ isFile: () => true, size: 100 });
    await expect(readSafetensorsHeaderFromFile("测试.safetensors")).rejects.toThrow(/64MB/);
    expect(handle.read).toHaveBeenCalledTimes(1);
    expect(handle.close).toHaveBeenCalledTimes(2);
  });

  it("仅读取前 8 字节长度与 header JSON 片段，忽略尾部权重数据", async () => {
    const dir = makeTempDir();
    const target = path.join(dir, "nocturne_lace.safetensors");
    const metadata = {
      __metadata__: {
        ss_base_model_version: "illustrious_xl",
        ss_network_dim: "64",
      },
      "lora_unet.weight": { dtype: "F16", shape: [64, 64], data_offsets: [0, 8192] },
    };
    const jsonText = JSON.stringify(metadata);
    writeSafetensorsFixture(target, jsonText, 16 * 1024);

    const res = await readSafetensorsHeaderFromFile(target);
    expect(res.filename).toBe("nocturne_lace.safetensors");

    const decoded = Buffer.from(res.header_b64, "base64");
    const expectedHeaderLen = Buffer.byteLength(jsonText, "utf-8");
    expect(decoded.length).toBe(8 + expectedHeaderLen);
    expect(decoded.readBigUInt64LE(0)).toBe(BigInt(expectedHeaderLen));
    expect(JSON.parse(decoded.subarray(8).toString("utf-8"))).toEqual(metadata);
  });

  it("严格拒绝超过 64MB 头长、长度 0、截断损坏、非 JSON 与非 .safetensors 文件", async () => {
    const dir = makeTempDir();

    // 1. 头长超过 64MB 安全上限
    const oversizedPath = path.join(dir, "oversized.safetensors");
    const oversizedBuf = Buffer.alloc(16);
    oversizedBuf.writeBigUInt64LE(BigInt(MAX_SAFETENSORS_HEADER_BYTES + 1), 0);
    fs.writeFileSync(oversizedPath, oversizedBuf);
    await expect(readSafetensorsHeaderFromFile(oversizedPath)).rejects.toThrow(
      /64MB/,
    );

    // 2. 头长为 0
    const zeroPath = path.join(dir, "zero.safetensors");
    const zeroBuf = Buffer.alloc(16, 0);
    fs.writeFileSync(zeroPath, zeroBuf);
    await expect(readSafetensorsHeaderFromFile(zeroPath)).rejects.toThrow(
      /大于 0/,
    );

    // 3. 截断损坏（声明长度大于文件实际字节数）
    const truncPath = path.join(dir, "truncated.safetensors");
    const truncBuf = Buffer.alloc(16);
    truncBuf.writeBigUInt64LE(4096n, 0);
    fs.writeFileSync(truncPath, truncBuf);
    await expect(readSafetensorsHeaderFromFile(truncPath)).rejects.toThrow(
      /超出实际文件大小/,
    );

    // 4. 非 JSON 内容
    const badJsonPath = path.join(dir, "bad_json.safetensors");
    writeSafetensorsFixture(badJsonPath, "not-valid-json{{{", 16);
    await expect(readSafetensorsHeaderFromFile(badJsonPath)).rejects.toThrow(
      /JSON/,
    );

    // 5. 非 .safetensors 扩展名（防止被用于任意文件读取）
    const secretPath = path.join(dir, "secret.txt");
    fs.writeFileSync(secretPath, "sensitive");
    await expect(readSafetensorsHeaderFromFile(secretPath)).rejects.toThrow(
      /safetensors/,
    );
  });
});
