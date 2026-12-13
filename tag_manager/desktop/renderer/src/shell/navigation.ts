export type DomainId = "create" | "assets" | "cloud" | "tools" | "system";

export type NavIconName =
  | "home"
  | "sparkles"
  | "dice"
  | "tag"
  | "user-card"
  | "flask"
  | "image"
  | "layers"
  | "workflow"
  | "cloud"
  | "lock"
  | "book"
  | "refresh"
  | "sliders"
  | "wrench";

export interface DomainConfig {
  id: DomainId;
  label: string;
  sidebarTitle: string;
  description: string;
  icon: NavIconName;
  defaultRoute: string;
  pinnedBottom?: boolean;
}

export interface ModuleConfig {
  id: string;
  domain: DomainId;
  label: string;
  shortLabel: string;
  description: string;
  route: string;
  /** 兼容保留字段；M3 收口后全站模块均已原生化，全部为空 */
  legacyPath?: string;
  icon: NavIconName;
  keywords: string[];
}

export const DOMAINS: DomainConfig[] = [
  {
    id: "create",
    label: "创作",
    sidebarTitle: "创作 · 总览与工坊",
    description: "工作台总览、提示词工坊与抽卡灵感",
    icon: "sparkles",
    defaultRoute: "/",
  },
  {
    id: "assets",
    label: "资产",
    sidebarTitle: "资产 · 词条与素材库",
    description: "Tag、角色卡、配方、图库、LoRA 与工作流",
    icon: "layers",
    defaultRoute: "/tags",
  },
  {
    id: "cloud",
    label: "云端",
    sidebarTitle: "云端 · 部署与脚本树",
    description: "ComfyApp 部署管理、切卡与云端缓存",
    icon: "cloud",
    defaultRoute: "/comfy-deploy",
  },
  {
    id: "tools",
    label: "工具",
    sidebarTitle: "工具 · 本地实用模块",
    description: "视频解密与漫画批量下载归档",
    icon: "wrench",
    defaultRoute: "/video-decrypt",
  },
  {
    id: "system",
    label: "系统",
    sidebarTitle: "系统 · 更新与设置",
    description: "版本更新检测与 LLM 服务设置",
    icon: "sliders",
    defaultRoute: "/update",
    pinnedBottom: true,
  },
];

export const MAIN_DOMAINS = DOMAINS.filter((d) => !d.pinnedBottom);

export const MODULES: ModuleConfig[] = [
  // 创作域（3）
  {
    id: "dashboard",
    domain: "create",
    label: "首页总览",
    shortLabel: "总览",
    description: "核心资产计数、四域快捷入口与最近动态",
    route: "/",
    icon: "home",
    keywords: ["home", "dashboard", "首页", "总览", "概览", "统计"],
  },
  {
    id: "workshop",
    domain: "create",
    label: "提示词工坊",
    shortLabel: "工坊",
    description: "词条拼接、配方调试与 AI Copilot 润色",
    route: "/workshop",
    icon: "sparkles",
    keywords: ["workshop", "studio", "prompt", "copilot", "工坊", "提示词"],
  },
  {
    id: "gacha",
    domain: "create",
    label: "抽卡工坊",
    shortLabel: "抽卡",
    description: "随机词条组合与灵感抽卡",
    route: "/gacha",
    icon: "dice",
    keywords: ["gacha", "抽卡", "随机", "灵感"],
  },

  // 资产域（6）
  {
    id: "tags",
    domain: "assets",
    label: "Tag 库",
    shortLabel: "Tag 库",
    description: "多级分类词条检索、翻译与批量导入导出",
    route: "/tags",
    icon: "tag",
    keywords: ["tags", "tag", "词条", "标签", "魔导书"],
  },
  {
    id: "characters",
    domain: "assets",
    label: "角色卡",
    shortLabel: "角色卡",
    description: "角色设定、外观特征与多套服装管理",
    route: "/characters",
    icon: "user-card",
    keywords: ["characters", "char", "角色", "角色卡", "人设"],
  },
  {
    id: "recipes",
    domain: "assets",
    label: "配方库",
    shortLabel: "配方库",
    description: "正负向提示词配方与采样参数归档",
    route: "/recipes",
    icon: "flask",
    keywords: ["recipes", "配方", "预设"],
  },
  {
    id: "gallery",
    domain: "assets",
    label: "图库",
    shortLabel: "图库",
    description: "本地成图文件夹管理、元数据解析与浏览",
    route: "/gallery",
    icon: "image",
    keywords: ["gallery", "images", "图库", "画廊", "图片"],
  },
  {
    id: "loras",
    domain: "assets",
    label: "LoRA 库",
    shortLabel: "LoRA 库",
    description: "LoRA 权重元数据、触发词与预览图管理",
    route: "/loras",
    icon: "layers",
    keywords: ["lora", "loras", "模型", "触发词"],
  },
  {
    id: "workflows",
    domain: "assets",
    label: "工作流",
    shortLabel: "工作流",
    description: "ComfyUI JSON 工作流分类存档与导出",
    route: "/workflows",
    icon: "workflow",
    keywords: ["workflows", "comfyui", "工作流", "节点"],
  },

  // 云端域（1）
  {
    id: "comfy-deploy",
    domain: "cloud",
    label: "ComfyApp 部署管理",
    shortLabel: "ComfyApp 部署",
    description: "无服务器部署脚本、GPU 切卡、模型挂载与 Volume 缓存",
    route: "/comfy-deploy",
    icon: "cloud",
    keywords: ["comfy", "deploy", "modal", "gpu", "云端", "部署", "切卡", "volume"],
  },

  // 工具域（2）
  {
    id: "video-decrypt",
    domain: "tools",
    label: "视频解密",
    shortLabel: "视频解密",
    description: "本地加密视频批量解析与导出工具",
    route: "/video-decrypt",
    icon: "lock",
    keywords: ["video", "decrypt", "视频", "解密"],
  },
  {
    id: "manga",
    domain: "tools",
    label: "漫画下载",
    shortLabel: "漫画下载",
    description: "漫画章节下载、拼接与本地归档",
    route: "/manga",
    icon: "book",
    keywords: ["manga", "comic", "漫画", "下载"],
  },

  // 系统（2）
  {
    id: "update",
    domain: "system",
    label: "检查更新",
    shortLabel: "检查更新",
    description: "检测最新发行版本并执行一键更新",
    route: "/update",
    icon: "refresh",
    keywords: ["update", "version", "更新", "版本"],
  },
  {
    id: "settings",
    domain: "system",
    label: "LLM 设置",
    shortLabel: "LLM 设置",
    description: "大模型接口地址、密钥与默认对话模型配置",
    route: "/settings",
    icon: "sliders",
    keywords: ["settings", "llm", "api", "设置", "偏好", "模型配置"],
  },
];

export function findModuleByPath(pathname: string): ModuleConfig {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  const exact = MODULES.find((m) => m.route === normalized);
  if (exact) return exact;
  const prefix = MODULES.find(
    (m) => m.route !== "/" && normalized.startsWith(`${m.route}/`),
  );
  return prefix ?? MODULES[0];
}

export function getDomainById(id: DomainId): DomainConfig {
  return DOMAINS.find((d) => d.id === id) ?? DOMAINS[0];
}

export function getModulesByDomain(domain: DomainId): ModuleConfig[] {
  return MODULES.filter((m) => m.domain === domain);
}
