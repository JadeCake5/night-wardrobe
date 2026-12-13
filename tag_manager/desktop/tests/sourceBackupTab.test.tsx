import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComfySourceResponse } from "../renderer/src/features/comfy-deploy/api";
import { SourceBackupTab } from "../renderer/src/features/comfy-deploy/SourceBackupTab";

vi.mock("@uiw/react-codemirror", () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
    <textarea aria-label="测试源码编辑器" value={value} onChange={(event) => onChange(event.target.value)} />,
}));

describe("源码编辑换行契约", () => {
  it.each(["\n", "\r\n", "\r"])("保存保留原始 %j 换行且初始内容不误报脏状态", async (separator) => {
    const save = vi.fn().mockResolvedValue(undefined);
    const source = `GPU_TYPE = "L4"${separator}APP_NAME = "测试"${separator}`;
    render(<SourceBackupTab sourceResp={{ source, file_hash: "测试哈希", syntax_ok: true, script: { id: 1, name: "测试脚本" } } as ComfySourceResponse}
      backups={[]} loading={false} conflictMessage={null} syntaxErrorMessage={null}
      onReloadSource={() => {}} onRefreshBackups={() => {}} onSaveSource={save}
      onDiffBackup={vi.fn()} onRequestRollback={() => {}} />);
    expect(screen.getByTestId("save-source-btn")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("测试源码编辑器"), { target: { value: 'GPU_TYPE = "L40S"\nAPP_NAME = "测试"\n' } });
    fireEvent.click(screen.getByTestId("save-source-btn"));
    await waitFor(() => expect(save).toHaveBeenCalledWith(source.replace('"L4"', '"L40S"')));
  });
});
