/**
 * 摘摘主工作区视图的纯逻辑辅助：筛选、导航、容器宽度档位与展示派生。
 * 与 DOM / Obsidian 无关，便于在 Node 下直接测试。
 */
import type { Book, Excerpt, ZhaiZhaiViewMode } from "../types";
import type { ThinkingCard } from "./thinking-card";

/** 宽屏（双栏）最小容器宽度，对应 styles.css 的 @container (max-width: 939px)。 */
export const WIDE_LAYOUT_MIN_WIDTH = 940;
/** 窄屏边界：< 620px 为窄屏，620px–939px 为分屏。 */
export const NARROW_LAYOUT_MAX_WIDTH = 619;

export type LayoutTier = "wide" | "split" | "narrow";

/** 按摘摘主工作区容器宽度划分为宽屏 / 分屏 / 窄屏三档。 */
export function resolveLayoutTier(width: number): LayoutTier {
  if (width >= WIDE_LAYOUT_MIN_WIDTH) return "wide";
  if (width > NARROW_LAYOUT_MAX_WIDTH) return "split";
  return "narrow";
}

/** 摘抄详情的返回目标：从全部摘抄进入，或从某本书详情进入。 */
export type ExcerptReturnTo = "book-detail" | "excerpts";

export type TopTab = "books" | "excerpts";

/** 顶部横向导航当前高亮的 Tab。 */
export function activeTopTab(mode: ZhaiZhaiViewMode, excerptReturnTo: ExcerptReturnTo): TopTab {
  if (mode === "books" || mode === "book-detail") return "books";
  if (mode === "excerpts") return "excerpts";
  return excerptReturnTo === "excerpts" ? "excerpts" : "books";
}

/** 书架搜索 + 阅读状态筛选。 */
export function filterBooks(books: Book[], query: string, statusFilter: string): Book[] {
  const q = query.trim().toLowerCase();
  return books.filter((book) => {
    if (statusFilter !== "all" && book.status !== statusFilter) return false;
    if (!q) return true;
    return book.name.toLowerCase().includes(q)
      || book.author.join(" ").toLowerCase().includes(q)
      || (book.category ?? "").toLowerCase().includes(q);
  });
}

/** 在读书籍数量（书架统计卡）。 */
export function countReadingBooks(books: Book[]): number {
  return books.filter((book) => book.status === "在读").length;
}

export interface ExcerptFilterOptions {
  query: string;
  bookFilter: string;
  moodFilter: string;
}

/** 全部摘抄：搜索（原文 / 感悟 / 标签）+ 按书筛选 + 按心情筛选。 */
export function filterExcerpts(excerpts: Excerpt[], options: ExcerptFilterOptions): Excerpt[] {
  const q = options.query.trim().toLowerCase();
  return excerpts.filter((excerpt) => {
    if (options.bookFilter !== "all" && excerpt.bookKey !== options.bookFilter) return false;
    if (options.moodFilter !== "all" && (excerpt.mood ?? "") !== options.moodFilter) return false;
    if (!q) return true;
    return (excerpt.quote ?? "").toLowerCase().includes(q)
      || (excerpt.insight ?? "").toLowerCase().includes(q)
      || (excerpt.tags ?? []).join(" ").toLowerCase().includes(q);
  });
}

/** 书籍详情内搜索摘抄（原文 / 感悟）。 */
export function filterBookExcerpts(excerpts: Excerpt[], query: string): Excerpt[] {
  const q = query.trim().toLowerCase();
  if (!q) return excerpts.slice();
  return excerpts.filter((excerpt) =>
    (excerpt.quote ?? "").toLowerCase().includes(q)
    || (excerpt.insight ?? "").toLowerCase().includes(q)
  );
}

/** 章节为 0 视为未填，不显示「第0章」。 */
export function excerptPlaceLabel(excerpt: Pick<Excerpt, "chapter" | "page">): string {
  const chapter =
    excerpt.chapter !== undefined && excerpt.chapter !== null && excerpt.chapter !== 0
      ? `第${excerpt.chapter}章`
      : "";
  const page = excerpt.page !== undefined && excerpt.page !== null ? `第${excerpt.page}页` : "";
  return [chapter, page].filter(Boolean).join("，");
}

/** 全部摘抄宽屏 Master-Detail：保留当前选中项，缺失时回落到第一张。 */
export function resolveActiveExcerpt<T extends { path: string }>(
  excerpts: T[],
  selectedPath: string | null
): T | null {
  if (excerpts.length === 0) return null;
  return excerpts.find((excerpt) => excerpt.path === selectedPath) ?? excerpts[0];
}

export interface ExcerptNavigation<T> {
  index: number;
  total: number;
  prev: T | null;
  next: T | null;
}

/** 摘抄详情「上一张 / 下一张」导航（在同书或全部摘抄范围内）。 */
export function buildExcerptNavigation<T extends { path: string }>(
  siblings: T[],
  currentPath: string | null
): ExcerptNavigation<T> {
  const index = currentPath === null ? -1 : siblings.findIndex((item) => item.path === currentPath);
  return {
    index,
    total: siblings.length,
    prev: index > 0 ? siblings[index - 1] : null,
    next: index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : null
  };
}

/** 全部摘抄的心情筛选选项：设置项优先，再补上数据中出现过的自定义心情。 */
export function collectMoodOptions(configured: string[], excerpts: Pick<Excerpt, "mood">[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const mood of configured) {
    const value = mood.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  for (const excerpt of excerpts) {
    const value = (excerpt.mood ?? "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/** 思考卡片是否填写过任意字段（用于卡片指示与空态判断）。 */
export function hasThinkingContent(card: Pick<ThinkingCard, "topic" | "initial" | "kid" | "gap" | "analogy" | "final"> | null | undefined): boolean {
  if (!card) return false;
  return Boolean(
    card.topic.trim()
    || card.initial.trim()
    || card.kid.trim()
    || card.gap.trim()
    || card.analogy.trim()
    || card.final.trim()
  );
}

/** 无封面时按书名 / bookKey 稳定选取一张绿系书封渐变。 */
export function coverPaletteIndex(seed: string, paletteCount: number): number {
  if (paletteCount <= 0) return 0;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash % paletteCount;
}
