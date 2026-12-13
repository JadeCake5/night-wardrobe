/**
 * Tag 库工作台已选词条解析、切换、规范化与本地持久化纯函数。
 */

export const STORAGE_KEY_SELECTED_TAGS = "wardrobe_tag_selected_tags";
export const STORAGE_KEY_DENSITY = "wardrobe_tag_density";
export const STORAGE_KEY_DRAWER_COLLAPSED = "wardrobe_tag_drawer_collapsed";
export const STORAGE_KEY_DRAWER_WIDTH = "wardrobe_tag_drawer_width";
export const STORAGE_KEY_PREVIEW_MODE = "wardrobe_tag_preview_mode";

export const DRAWER_MIN_WIDTH = 260;
export const DRAWER_MAX_WIDTH = 520;
export const DRAWER_DEFAULT_WIDTH = 340;

export type TagDensity = "comfort" | "compact";

/**
 * 将已选文本按英文逗号、中文逗号、顿号或换行拆分为词条数组。
 */
export function splitSelectedTags(raw: string): string[] {
  if (!raw) return [];
  return raw
    .replace(/[，、]/g, ",")
    .split(/[,\r\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 将词条数组格式化为标准 `, ` 分隔字符串。
 */
export function formatSelectedTags(tags: string[]): string {
  return tags.join(", ");
}

/**
 * 点击 Tag 卡片时切换选中态：已存在则全部移除，未存在则追加到末尾。
 */
export function toggleTagInText(
  rawText: string,
  tag: string,
): { nextText: string; added: boolean; tags: string[] } {
  const target = tag.trim();
  const current = splitSelectedTags(rawText);
  if (!target) {
    return { nextText: rawText, added: false, tags: current };
  }
  const exists = current.includes(target);
  const nextTags = exists
    ? current.filter((item) => item !== target)
    : [...current, target];
  return {
    nextText: formatSelectedTags(nextTags),
    added: !exists,
    tags: nextTags,
  };
}

/**
 * 向已选列表追加一个或多个手动输入的关键词（自动去重）。
 */
export function appendTagsToText(
  rawText: string,
  inputText: string,
): { nextText: string; addedCount: number; tags: string[] } {
  const current = splitSelectedTags(rawText);
  const incoming = splitSelectedTags(inputText);
  if (incoming.length === 0) {
    return { nextText: rawText, addedCount: 0, tags: current };
  }
  const seen = new Set(current);
  const nextTags = [...current];
  let addedCount = 0;
  for (const item of incoming) {
    if (!seen.has(item)) {
      seen.add(item);
      nextTags.push(item);
      addedCount += 1;
    }
  }
  return {
    nextText: formatSelectedTags(nextTags),
    addedCount,
    tags: nextTags,
  };
}

/**
 * 从已选列表中移除指定词条（支持按索引或文本移除）。
 */
export function removeTagFromText(rawText: string, tag: string): string {
  const nextTags = splitSelectedTags(rawText).filter((item) => item !== tag);
  return formatSelectedTags(nextTags);
}

/**
 * 规范化已选提示词：
 * 1. 统一处理中文逗号、顿号、分号与换行；
 * 2. 若某段是被空格黏在一起的 Danbooru 词串（含下划线，或 3 个及以上词），按空格拆开；
 *    否则保留自然二词组合（如 `best quality`、`long hair`）并折叠多余空格；
 * 3. 去除重复项并输出规范的 `, ` 分隔列表。
 */
export function normalizeSelectedTagsText(rawText: string): {
  nextText: string;
  count: number;
  removedDuplicates: number;
} {
  const result: string[] = [];
  const seen = new Set<string>();
  let rawCount = 0;

  const pushToken = (token: string) => {
    const cleaned = token.replace(/\s+/g, " ").trim();
    if (!cleaned) return;
    rawCount += 1;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  };

  const segments = rawText
    .replace(/[，、；;]/g, ",")
    .split(/[,\r\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);

  for (const segment of segments) {
    const words = segment.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && (segment.includes("_") || words.length >= 3)) {
      for (const word of words) {
        pushToken(word);
      }
    } else {
      pushToken(words.join(" "));
    }
  }

  return {
    nextText: formatSelectedTags(result),
    count: result.length,
    removedDuplicates: Math.max(0, rawCount - result.length),
  };
}

/**
 * 预览胶囊拖拽重排。
 */
export function reorderTagsList(
  tags: string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= tags.length ||
    toIndex >= tags.length ||
    fromIndex === toIndex
  ) {
    return tags;
  }
  const next = [...tags];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function clampDrawerWidth(width: number): number {
  if (!Number.isFinite(width)) return DRAWER_DEFAULT_WIDTH;
  return Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, Math.round(width)));
}

export function readStorageString(key: string, fallback: string): string {
  try {
    if (typeof window === "undefined" || !window.localStorage) return fallback;
    const val = window.localStorage.getItem(key);
    return val ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeStorageString(key: string, value: string): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式或存储受限时静默忽略
  }
}
