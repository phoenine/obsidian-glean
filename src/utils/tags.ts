/**
 * 摘抄标签的展示归一化：去掉可能存在的多个前导 `#` 与首尾空白，
 * 让列表卡、书籍详情、Master-Detail 与摘抄详情统一显示纯标签文本。
 */
export function normalizeTagLabel(tag: unknown): string {
  return String(tag ?? "").trim().replace(/^#+\s*/, "").trim();
}

/** 归一化标签列表：去前导 `#`、过滤空项并按首次出现顺序去重。 */
export function normalizeTagLabels(tags: readonly unknown[] | null | undefined): string[] {
  if (!tags) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of tags) {
    const label = normalizeTagLabel(tag);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    result.push(label);
  }
  return result;
}
