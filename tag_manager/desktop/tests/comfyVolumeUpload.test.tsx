import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadComfyVolumeFileWithProgress } from "../renderer/src/features/comfy-deploy/api";
import { VolumeEnvTab } from "../renderer/src/features/comfy-deploy/VolumeEnvTab";

vi.mock("../renderer/src/shell/ShellContext", () => ({
  useShell: () => ({ bridge: { isDesktop: false, capabilities: { nativeFileDialogs: false } }, apiBaseUrl: "" }),
}));

class UploadRequest extends EventTarget {
  static instances: UploadRequest[] = [];
  upload = new EventTarget();
  status = 200;
  responseText = JSON.stringify({ job: { id: 1 } });
  send = vi.fn();
  open = vi.fn();
  setRequestHeader = vi.fn();
  abort = vi.fn(() => this.dispatchEvent(new Event("abort")));
  constructor() { super(); UploadRequest.instances.push(this); }
}

describe("Volume 上传资源回收", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

  it("预先取消不发送，进行中取消中断 XHR 并解绑信号", async () => {
    UploadRequest.instances = [];
    vi.stubGlobal("XMLHttpRequest", UploadRequest);
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const promise = uploadComfyVolumeFileWithProgress("", "隔离卷", {
      file: new File(["测试"], "测试.txt"), remotePath: "/", force: false, signal: controller.signal,
    });
    const rejected = expect(promise).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(UploadRequest.instances[0].abort).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    await expect(uploadComfyVolumeFileWithProgress("", "隔离卷", {
      file: new File([], "空文件"), remotePath: "/", force: false, signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(UploadRequest.instances[1].send).not.toHaveBeenCalled();
  });

  it.each([false, true])("Volume 子页卸载回收上传及完成延时器，已完成=%j", async (complete) => {
    vi.stubGlobal("XMLHttpRequest", UploadRequest);
    const onJobCreated = vi.fn();
    const view = render(<VolumeEnvTab scriptId={1} defaultVolumeName="隔离卷" envInfo={null} config={null}
      volumes={[]} profiles={[]} currentProfile="" onRefreshVolumes={() => {}} onRefreshEnv={() => {}}
      onRefreshProfiles={() => {}} onConfigSaved={() => {}} onJobCreated={onJobCreated} onRequestDeleteVolumePath={() => {}} />);
    fireEvent.change(screen.getByLabelText("选择浏览器上传文件"), { target: { files: [new File(["测试"], "测试.txt")] } });
    vi.useFakeTimers();
    const clearTimer = vi.spyOn(globalThis, "clearTimeout");
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    fireEvent.click(screen.getByRole("button", { name: "上传到 Volume" }));
    const request = UploadRequest.instances.at(-1)!;
    if (complete) {
      await act(async () => { request.dispatchEvent(new Event("load")); });
      expect(onJobCreated).toHaveBeenCalledTimes(1);
    }
    view.unmount();
    await act(async () => { await Promise.resolve(); });
    expect(request.abort).toHaveBeenCalledTimes(complete ? 0 : 1);
    const progressTimer = setTimer.mock.calls.findIndex(([, delay]) => delay === 1200);
    if (complete) {
      expect(progressTimer).toBeGreaterThanOrEqual(0);
      expect(clearTimer).toHaveBeenCalledWith(setTimer.mock.results[progressTimer].value);
    } else {
      expect(progressTimer).toBe(-1);
    }
    if (!complete) expect(onJobCreated).not.toHaveBeenCalled();
  });

  it("切换目标卷清空旧列表并取消迟到浏览响应，防止操作错误的卷", async () => {
    let resolveFirst!: (response: Response) => void;
    let signal: AbortSignal | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      signal = init?.signal as AbortSignal;
      return new Promise((resolve) => { resolveFirst = resolve; });
    });
    const view = render(<VolumeEnvTab scriptId={1} defaultVolumeName="卷甲" envInfo={null} config={null}
      volumes={[{ name: "卷甲", created_at: "" }, { name: "卷乙", created_at: "" }]} profiles={[]} currentProfile=""
      onRefreshVolumes={() => {}} onRefreshEnv={() => {}} onRefreshProfiles={() => {}} onConfigSaved={() => {}}
      onJobCreated={() => {}} onRequestDeleteVolumePath={() => {}} />);
    fireEvent.click(screen.getByTestId("volume-browse-btn"));
    await waitFor(() => expect(resolveFirst).toBeTypeOf("function"));
    fireEvent.change(screen.getByLabelText("选择 Modal Volume"), { target: { value: "卷乙" } });
    expect(signal?.aborted).toBe(true);
    await act(async () => { resolveFirst(new Response(JSON.stringify({ files: [{ filename: "旧卷文件", path: "/旧卷文件", type: "file" }] }))); });
    expect(screen.queryByText("旧卷文件")).not.toBeInTheDocument();
    expect(screen.getByTestId("volume-browse-btn")).not.toBeDisabled();
    view.unmount();
  });
});
