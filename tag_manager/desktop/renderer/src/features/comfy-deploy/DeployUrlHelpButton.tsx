import * as React from "react";
import { HelpCircle } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../../design-system";

export interface DeployUrlHelpButtonProps {
  testId?: string;
}

/**
 * 部署访问地址 `?` 问号说明按钮（基于 Radix Popover）：
 * 支持悬浮自动展开与点击锁定展开，完整呈现用途、初次为空原因、手动获取方式与区分 WebUI / -generate 注意事项。
 * 严格零硬编码任何真实 Modal 部署域名。
 */
export function DeployUrlHelpButton({
  testId = "deploy-url-help-trigger",
}: DeployUrlHelpButtonProps) {
  const [open, setOpen] = React.useState(false);
  const [pinned, setPinned] = React.useState(false);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  React.useEffect(() => {
    return () => cancelClose();
  }, []);

  const handleMouseEnter = () => {
    cancelClose();
    setOpen(true);
  };

  const handleMouseLeave = () => {
    if (pinned) return;
    cancelClose();
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
    }, 140);
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setPinned(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          aria-label="查看部署访问地址详细说明"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onClick={(e) => {
            e.preventDefault();
            cancelClose();
            setPinned((prev) => {
              const next = !prev;
              setOpen(next);
              return next;
            });
          }}
          className="w-[18px] h-[18px] rounded-full border border-[var(--border-hover)] text-[var(--text-2)] hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          <HelpCircle className="w-3 h-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        data-testid="deploy-url-help-card"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="w-[390px] max-w-[92vw] p-3.5"
      >
        <div className="flex items-center gap-2 pb-2 mb-2.5 border-b border-[var(--border)]">
          <span className="w-5 h-5 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] text-[11px] font-semibold inline-flex items-center justify-center shrink-0">
            ?
          </span>
          <strong className="text-[12.5px] font-semibold text-[var(--text-1)]">
            部署访问地址说明
          </strong>
        </div>

        <dl className="flex flex-col gap-2.5 m-0 text-[11.5px] leading-[1.55]">
          <div>
            <dt className="font-semibold text-[var(--text-1)] mb-0.5">它是什么</dt>
            <dd className="m-0 text-[var(--text-2)]">
              Modal 部署后暴露的 ComfyUI Web UI 访问链接（对应脚本中的{" "}
              <code className="mono-num text-[var(--accent)]">@modal.web_server</code>{" "}
              入口，通常形如{" "}
              <code className="mono-num text-[var(--text-1)]">
                https://&lt;workspace&gt;--&lt;app&gt;-comfyui-ui.modal.run
              </code>
              ）。
            </dd>
          </div>

          <div>
            <dt className="font-semibold text-[var(--text-1)] mb-0.5">
              为什么初次登记可能为空
            </dt>
            <dd className="m-0 text-[var(--text-2)]">
              Modal CLI 的 <code className="mono-num">app list</code>{" "}
              命令本身不返回 Web URL，首次登记外部脚本时不会自动拉取；在本页执行一次「部署」或「强制重建」后，系统会自动从部署日志中提取并保存该地址。
            </dd>
          </div>

          <div>
            <dt className="font-semibold text-[var(--text-1)] mb-0.5">如何手动获取</dt>
            <dd className="m-0 text-[var(--text-2)]">
              若应用此前已在终端部署，可复制 <code className="mono-num">modal deploy</code>{" "}
              终端输出的 Web UI 链接，或前往 Modal 控制台（Dashboard → 对应 App → Web
              Endpoints）复制后粘贴到此处，再点击「保存地址」。
            </dd>
          </div>

          <div>
            <dt className="font-semibold text-[var(--text-1)] mb-0.5">用途说明</dt>
            <dd className="m-0 text-[var(--text-2)]">
              ① 点击「冷启动预热」时，系统会通过配置的本机代理分段重试访问该地址，提前拉起云端
              GPU 容器直至返回 HTTP 200（随后按{" "}
              <code className="mono-num">scaledown_window</code> 保活）；②
              保存后可通过「打开页面 ↗」一键进入 ComfyUI。
            </dd>
          </div>

          <div className="rounded-[6px] bg-[var(--amber-soft)] border border-[var(--amber-border)] px-2.5 py-2">
            <dt className="font-semibold text-[var(--amber)] mb-0.5">注意事项</dt>
            <dd className="m-0 text-[var(--text-1)]">
              请填写 Web UI 地址，不要误填 POST 生成接口（如{" "}
              <code className="mono-num">-generate</code>）；若修改了 App 名称或切换了 Modal
              Profile 导致地址变化，请重新部署自动刷新或手动更新。
            </dd>
          </div>
        </dl>
      </PopoverContent>
    </Popover>
  );
}
