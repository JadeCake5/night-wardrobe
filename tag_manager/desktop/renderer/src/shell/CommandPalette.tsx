import * as React from "react";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import {
  Badge,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  cn,
  useToast,
} from "../design-system";
import { MODULES, getDomainById } from "./navigation";
import { useShell } from "./ShellContext";

interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  hint: string;
  searchText: string;
  run: () => void;
}

/**
 * 全局 Ctrl+K 命令面板：
 * 支持实时过滤、键盘方向键上下选择、Enter 执行与 Esc 关闭；
 * 覆盖全部功能模块跳转、已登记脚本切换以及二级面板/终端 Dock 控制。
 */
export function CommandPalette() {
  const {
    cmdOpen,
    setCmdOpen,
    sidebarOpen,
    toggleSidebar,
    dockOpen,
    toggleDock,
    refetchHealth,
    comfyScripts,
  } = useShell();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [query, setQuery] = React.useState("");
  const [selectedIndex, setSelectedIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const commands = React.useMemo<PaletteCommand[]>(() => {
    const moduleItems: PaletteCommand[] = MODULES.map((mod) => {
      const domain = getDomainById(mod.domain);
      return {
        id: `nav-${mod.id}`,
        group: "模块跳转",
        label: `${mod.label} · ${mod.description}`,
        hint: domain.label,
        searchText: `${mod.label} ${mod.shortLabel} ${mod.description} ${domain.label} ${mod.keywords.join(" ")}`.toLowerCase(),
        run: () => navigate(mod.route),
      };
    });

    const scriptItems: PaletteCommand[] = comfyScripts.map((sc) => ({
      id: `script-${sc.id}`,
      group: "云端部署脚本",
      label: `打开脚本 ${sc.name}`,
      hint: sc.gpu_type || "ComfyApp",
      searchText: `${sc.name} ${sc.app_name} ${sc.gpu_type} ${sc.file_path} comfy`.toLowerCase(),
      run: () => navigate(`/comfy-deploy?script=${sc.id}`),
    }));

    const sidebarLabel = sidebarOpen
      ? "收起上下文二级面板"
      : "展开上下文二级面板";
    const dockLabel = dockOpen ? "收起底部终端 Dock" : "展开底部终端 Dock";
    const healthLabel = "刷新本地后端健康状态";

    const shellItems: PaletteCommand[] = [
      {
        id: "action-toggle-sidebar",
        group: "工作台操作",
        label: sidebarLabel,
        hint: "侧边栏",
        searchText: `${sidebarLabel} 侧边栏 二级面板 折叠 展开 收起 sidebar panel`.toLowerCase(),
        run: () => toggleSidebar(),
      },
      {
        id: "action-toggle-dock",
        group: "工作台操作",
        label: dockLabel,
        hint: "终端",
        searchText: `${dockLabel} 终端 日志 展开 收起 dock terminal bottom`.toLowerCase(),
        run: () => toggleDock(),
      },
      {
        id: "action-refresh-health",
        group: "工作台操作",
        label: healthLabel,
        hint: "Health",
        searchText: `${healthLabel} 健康 检查 刷新 后端 health status`.toLowerCase(),
        run: () => {
          refetchHealth();
          showToast("已触发后端健康状态刷新", "info");
        },
      },
    ];

    return [...moduleItems, ...scriptItems, ...shellItems];
  }, [
    comfyScripts,
    dockOpen,
    navigate,
    refetchHealth,
    showToast,
    sidebarOpen,
    toggleDock,
    toggleSidebar,
  ]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((cmd) => cmd.searchText.includes(q));
  }, [commands, query]);

  React.useEffect(() => {
    if (cmdOpen) {
      setQuery("");
      setSelectedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [cmdOpen]);

  React.useEffect(() => {
    setSelectedIndex((prev) =>
      filtered.length === 0 ? 0 : Math.min(prev, filtered.length - 1),
    );
  }, [filtered.length]);

  const executeCommand = (cmd?: PaletteCommand) => {
    if (!cmd) return;
    setCmdOpen(false);
    cmd.run();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % filtered.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      executeCommand(filtered[selectedIndex]);
    }
  };

  let lastGroup = "";

  return (
    <Dialog open={cmdOpen} onOpenChange={setCmdOpen}>
      <DialogContent
        alignTop
        hideCloseButton
        data-testid="command-palette"
        className="max-w-[560px] p-0"
      >
        <DialogTitle className="sr-only">全局命令面板</DialogTitle>
        <DialogDescription className="sr-only">
          输入关键词快速跳转任意功能模块或切换工作台面板
        </DialogDescription>

        <div className="flex items-center gap-2.5 px-3.5 py-3 border-b border-[var(--border)]">
          <Search className="w-4 h-4 text-[var(--text-3)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="输入模块名、部署脚本或面板操作..."
            aria-label="搜索命令或模块"
            data-testid="command-palette-input"
            className="flex-1 bg-transparent border-0 outline-none text-[13px] text-[var(--text-1)] placeholder:text-[var(--text-3)]"
          />
          <span className="kbd-chip">ESC</span>
        </div>

        <div
          role="listbox"
          aria-label="命令列表"
          className="max-h-[360px] overflow-y-auto p-1.5"
        >
          {filtered.length === 0 ? (
            <div className="py-7 text-center text-[12px] text-[var(--text-3)]">
              未找到匹配的模块或命令
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const showGroup = cmd.group !== lastGroup;
              lastGroup = cmd.group;
              const isSelected = idx === selectedIndex;

              return (
                <React.Fragment key={cmd.id}>
                  {showGroup && (
                    <div className="text-[10.5px] font-semibold text-[var(--text-3)] px-2.5 pt-2 pb-1">
                      {cmd.group}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-testid={`command-item-${cmd.id}`}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => executeCommand(cmd)}
                    className={cn(
                      "w-full px-2.5 py-2 rounded-[6px] flex items-center justify-between gap-2.5 text-[12.5px] text-left transition-colors cursor-pointer",
                      isSelected
                        ? "bg-[var(--accent-soft)] text-[var(--text-1)]"
                        : "text-[var(--text-2)] hover:bg-[var(--accent-soft)] hover:text-[var(--text-1)]",
                    )}
                  >
                    <span className="truncate">{cmd.label}</span>
                    <Badge tone="neutral" className="mono-num shrink-0">
                      {cmd.hint}
                    </Badge>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
