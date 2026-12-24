/**
 * 摘抄标签的展示归一化：去掉可能存在的多个前导 `#` 与首尾空白，
 * 让列表卡、书籍详情、Master-Detail 与摘抄详情统一显示纯标签文本。
 */
export function normalizeTagLabel(tag: unknown): string {
  return String(tag ?? "").trim().replace(/^#+\s*/, "").trim();
}

/** 归一化标签列表并过滤掉归一化后为空的项。 */
export function normalizeTagLabels(tags: readonly unknown[] | null | undefined): string[] {
  if (!tags) return [];
  return tags.map(normalizeTagLabel).filter(Boolean);
}
