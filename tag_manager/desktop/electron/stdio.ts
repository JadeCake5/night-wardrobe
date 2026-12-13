type DiagnosticOutput = Pick<NodeJS.WritableStream, "on" | "removeListener" | "write">;

function guardOutput(stream: DiagnosticOutput) {
  let disconnected = false;
  const onError = (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") {
      disconnected = true;
      return;
    }
    // 只容忍父控制台管道断开，其他输出故障仍保留原始错误语义。
    throw error;
  };
  stream.on("error", onError);
  return {
    write(message: string): boolean {
      if (disconnected) return false;
      try {
        return stream.write(`${message}\n`);
      } catch (error) {
        onError(error as NodeJS.ErrnoException);
        return false;
      }
    },
    dispose: () => stream.removeListener("error", onError),
  };
}

/** 父终端退出或 Windows 无控制台启动时，不让断开的输出管道中断桌面应用。 */
export function installStdioGuards(
  stdout: DiagnosticOutput = process.stdout,
  stderr: DiagnosticOutput = process.stderr,
) {
  const normal = guardOutput(stdout);
  const error = guardOutput(stderr);
  return {
    info: normal.write,
    error: error.write,
    dispose: () => { normal.dispose(); error.dispose(); },
  };
}
