/**
 * 拾墨卡片块（```zhaizhai-book）纯逻辑：
 * - 解析代码块参数（book_key / sort / mood / tag / limit），容错并防御注入字符；
 * - 书籍归属解析（显式 book_key → 当前笔记 frontmatter → 当前笔记路径旧书回退）；
 * - 筛选 / 排序 / 锁定随机顺序 / 洗牌 / limit 截断；
 * - 设置三态（bookCardsMode）归一化与建书正文片段；
 * - 卡片心情内联变量派生与空态文案。
 * 与 DOM / Obsidian 运行时无关，可在 Node 下直接测试。
 */
import type { Book, BookCardsMode, Excerpt } from "../types";
import { excerptBelongsToBook, normalizeBookKey } from "./book-key";
import { resolveMoodPaletteMap } from "./explore-logic";
import { deriveMoodCardThemeTokens, type MoodCardThemeTokens } from "./mood-theme";
import { normalizeHexColor, type MoodPalettePair } from "./mood-colors";
import { normalizeTagLabel, normalizeTagLabels } from "./tags";
import { t } from "../i18n";

export const BOOK_EMBED_LANGUAGE = "zhaizhai-book";
export const BOOK_EMBED_DEFAULT_LIMIT = 60;
export const BOOK_EMBED_MAX_LIMIT = 5000;
export const BOOK_EMBED_MAX_TAGS = 3;
export const BOOK_EMBED_DEBOUNCE_MS = 200;
export const BOOK_EMBED_SORTS = ["random", "newest", "oldest", "chapter"] as const;
export type BookEmbedSort = (typeof BOOK_EMBED_SORTS)[number];

export interface BookEmbedParams {
  /** 块内显式指定的 book_key（未指定为 undefined）。 */
  bookKey?: string;
  /** 排序方式，默认 random。 */
  sort: BookEmbedSort;
  /** 只显示指定心情的摘抄（未指定为 undefined）。 */
  mood?: string;
  /** 只显示包含指定标签的摘抄（已去 #，未指定为 undefined）。 */
  tag?: string;
  /** 首屏最多显示的卡片数，默认 60。 */
  limit: number;
}

export const DEFAULT_BOOK_EMBED_PARAMS: Readonly<BookEmbedParams> = Object.freeze({
  sort: "random",
  limit: BOOK_EMBED_DEFAULT_LIMIT
});

/**
 * 卡片块界面文案（按当前 locale 惰性读取；保持既有属性访问方式兼容）。
 * 块参数语法标识（book_key / sort / mood / tag / limit）与数据值不翻译。
 */
export const BOOK_EMBED_COPY = Object.freeze({
  get loading(): string {
    return t("embed.loading");
  },
  get missingBookKey(): string {
    return t("embed.missingBookKey");
  },
  get noMatch(): string {
    return t("embed.noMatch");
  },
  get newExcerptButton(): string {
    return t("embed.newExcerptButton");
  },
  get openBookButton(): string {
    return t("embed.openBookButton");
  },
  get shuffleButton(): string {
    return t("embed.shuffleButton");
  },
  get openNoteButton(): string {
    return t("embed.openNoteButton");
  },
  get openWorkspaceButton(): string {
    return t("embed.openWorkspaceButton");
  },
  get expandPrefix(): string {
    return t("embed.expandPrefix");
  },
  get sortLabels(): Readonly<Record<BookEmbedSort, string>> {
    return Object.freeze({
      random: t("embed.sort.random"),
      newest: t("embed.sort.newest"),
      oldest: t("embed.sort.oldest"),
      chapter: t("embed.sort.chapter")
    });
  }
});

const MAX_PARAM_LENGTH = 200;
const UNSAFE_PARAM_CHARS = /[\u0000-\u001f\u007f<>{};`\\"']/;

/** 去除首尾空白及成对引号；含控制字符或潜在注入字符时返回 null（静默忽略）。 */
export function sanitizeBookEmbedParamValue(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === "\"" && last === "\"") || (first === "'" && last === "'")) {
      value = value.slice(1, -1).trim();
    }
  }
  if (!value || value.length > MAX_PARAM_LENGTH) return null;
  if (UNSAFE_PARAM_CHARS.test(value)) return null;
  return value;
}

function parseSort(raw: string): BookEmbedSort | null {
  const value = raw.trim().toLowerCase();
  return (BOOK_EMBED_SORTS as readonly string[]).includes(value) ? (value as BookEmbedSort) : null;
}

function parseLimit(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.min(BOOK_EMBED_MAX_LIMIT, Math.floor(parsed));
}

/**
 * 解析代码块体（轻量 key: value 行语法）：
 * - 未知键 / 非法值 / 注入字符静默忽略并回退默认；
 * - 空块合法，等价 `sort: random`、默认 limit 60；
 * - 支持 `book_key`（主）与 `book`（别名），`book_key` 优先。
 */
export function parseBookEmbedParams(source: string): BookEmbedParams {
  const params: BookEmbedParams = { ...DEFAULT_BOOK_EMBED_PARAMS };
  const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
  let explicitBookKey: string | undefined;
  let aliasBookKey: string | undefined;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const rawValue = line.slice(colon + 1);
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;

    if (key === "book_key" || key === "book") {
      const value = sanitizeBookEmbedParamValue(rawValue);
      if (!value) continue;
      if (key === "book_key") explicitBookKey = value;
      else aliasBookKey = value;
      continue;
    }
    if (key === "sort") {
      const value = sanitizeBookEmbedParamValue(rawValue);
      if (!value) continue;
      const sort = parseSort(value);
      if (sort) params.sort = sort;
      continue;
    }
    if (key === "limit") {
      const value = sanitizeBookEmbedParamValue(rawValue);
      if (!value) continue;
      const limit = parseLimit(value);
      if (limit !== null) params.limit = limit;
      continue;
    }
    if (key === "mood") {
      const value = sanitizeBookEmbedParamValue(rawValue);
      if (!value) continue;
      params.mood = value;
      continue;
    }
    if (key === "tag") {
      const value = sanitizeBookEmbedParamValue(rawValue);
      if (!value) continue;
      const label = normalizeTagLabel(value);
      if (label) params.tag = label;
      continue;
    }
    // 其余未知键静默忽略。
  }

  const finalBookKey = explicitBookKey ?? aliasBookKey;
  if (finalBookKey) params.bookKey = finalBookKey;
  if (!params.mood) delete params.mood;
  if (!params.tag) delete params.tag;
  if (!params.bookKey) delete params.bookKey;
  return params;
}

/* ============================ 设置三态与建书正文 ============================ */

export const BOOK_CARDS_MODES: readonly BookCardsMode[] = ["embed", "none", "dataviewjs"];
export const DEFAULT_BOOK_CARDS_MODE: BookCardsMode = "embed";

export function isBookCardsMode(value: unknown): value is BookCardsMode {
  return typeof value === "string" && (BOOK_CARDS_MODES as readonly string[]).includes(value);
}

/**
 * 归一化卡片墙三态：
 * - 显式 bookCardsMode 优先；非法值回退默认 embed；
 * - 旧 data.json 无 bookCardsMode 时按 includeDataviewSection 映射：
 *   true → embed；false → none；
 * - 全新安装 / 缺键默认 embed。
 */
export function normalizeBookCardsMode(raw: unknown): BookCardsMode {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (Object.prototype.hasOwnProperty.call(record, "bookCardsMode") && record.bookCardsMode !== undefined) {
    return isBookCardsMode(record.bookCardsMode) ? record.bookCardsMode : DEFAULT_BOOK_CARDS_MODE;
  }
  if (typeof record.includeDataviewSection === "boolean") {
    return record.includeDataviewSection ? "embed" : "none";
  }
  return DEFAULT_BOOK_CARDS_MODE;
}

/** 运行时设置对象解析（兼容未经过 normalizeSettings 的旧对象）。 */
export function resolveBookCardsMode(settings: { bookCardsMode?: unknown; includeDataviewSection?: unknown }): BookCardsMode {
  if (settings.bookCardsMode !== undefined) {
    return isBookCardsMode(settings.bookCardsMode) ? settings.bookCardsMode : DEFAULT_BOOK_CARDS_MODE;
  }
  if (typeof settings.includeDataviewSection === "boolean") {
    return settings.includeDataviewSection ? "embed" : "none";
  }
  return DEFAULT_BOOK_CARDS_MODE;
}

/** 新建书籍正文写入的极简 3 行卡片块（禁用拾墨时仍是干净可读的代码块）。 */
export function buildBookEmbedCodeBlock(): string {
  return `\`\`\`${BOOK_EMBED_LANGUAGE}\nsort: random\n\`\`\`\n`;
}

/* ============================ 书籍归属解析 ============================ */

export type BookEmbedSourceVia = "explicit" | "frontmatter" | "path" | "none";

export interface BookEmbedSourceInput {
  explicitBookKey?: string | null;
  frontmatterBookKey?: string | null;
  sourcePath: string;
  /** 按显式 / frontmatter key 查到的书籍记录（可能为 null）。 */
  bookByKey: Book | null;
  /** 按当前文件路径查到的书籍记录（无 key 旧书回退）。 */
  bookByPath: Book | null;
}

export interface BookEmbedSourceResolution {
  via: BookEmbedSourceVia;
  book: Book | null;
  bookKey: string;
  bookName: string;
  /** 找不到书籍记录但仍有 key 时，用于按 book_key 查摘抄的回退键。 */
  fallbackLookupKey: string;
}

/**
 * 书籍标识解析优先级：
 * 1. 块内显式 book_key；
 * 2. 当前笔记 frontmatter.book_key（metadataCache 优先，ctx.frontmatter 由调用方回退）；
 * 3. 当前笔记路径对应的旧书（可无 book_key）。
 */
export function resolveBookEmbedSource(input: BookEmbedSourceInput): BookEmbedSourceResolution {
  const explicitKey = normalizeBookKey(input.explicitBookKey);
  if (explicitKey) {
    const book = input.bookByKey && normalizeBookKey(input.bookByKey.bookKey) === explicitKey
      ? input.bookByKey
      : null;
    return {
      via: "explicit",
      book,
      bookKey: normalizeBookKey(book?.bookKey) || explicitKey,
      bookName: book?.name || explicitKey,
      fallbackLookupKey: explicitKey
    };
  }
  const frontmatterKey = normalizeBookKey(input.frontmatterBookKey);
  if (frontmatterKey) {
    const keyBook = input.bookByKey && normalizeBookKey(input.bookByKey.bookKey) === frontmatterKey
      ? input.bookByKey
      : null;
    const book = keyBook
      ?? (input.bookByPath && normalizeBookKey(input.bookByPath.bookKey) === frontmatterKey ? input.bookByPath : null);
    return {
      via: "frontmatter",
      book,
      bookKey: normalizeBookKey(book?.bookKey) || frontmatterKey,
      bookName: book?.name || frontmatterKey,
      fallbackLookupKey: frontmatterKey
    };
  }
  if (input.bookByPath) {
    const book = input.bookByPath;
    return {
      via: "path",
      book,
      bookKey: normalizeBookKey(book.bookKey),
      bookName: book.name,
      fallbackLookupKey: normalizeBookKey(book.bookKey)
    };
  }
  return { via: "none", book: null, bookKey: "", bookName: "", fallbackLookupKey: "" };
}

/** 纯逻辑摘抄归属过滤（与 ExcerptService.listExcerptsForBookRecord 同口径）。 */
export function filterExcerptsForEmbedBook(
  excerpts: readonly Excerpt[],
  resolution: Pick<BookEmbedSourceResolution, "book" | "bookKey" | "fallbackLookupKey">
): Excerpt[] {
  if (resolution.book) {
    return excerpts.filter((excerpt) => excerptBelongsToBook(excerpt, resolution.book as Book));
  }
  const key = normalizeBookKey(resolution.fallbackLookupKey || resolution.bookKey);
  if (!key) return [];
  return excerpts.filter((excerpt) => normalizeBookKey(excerpt.bookKey) === key);
}

/* ============================ 筛选 / 排序 / 随机 / 截断 ============================ */

export interface BookEmbedFilters {
  mood?: string;
  tag?: string;
}

export function filterEmbedExcerpts(excerpts: readonly Excerpt[], filters: BookEmbedFilters): Excerpt[] {
  const mood = (filters.mood ?? "").trim();
  const tag = normalizeTagLabel(filters.tag ?? "").toLowerCase();
  if (!mood && !tag) return [...excerpts];
  return excerpts.filter((excerpt) => {
    if (mood && String(excerpt.mood ?? "").trim() !== mood) return false;
    if (tag) {
      const labels = normalizeTagLabels(excerpt.tags).map((label) => label.toLowerCase());
      if (!labels.includes(tag)) return false;
    }
    return true;
  });
}

function comparableDate(value: unknown): string {
  return String(value ?? "").trim().replace(/\//g, "-");
}

function chapterRank(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : Number.POSITIVE_INFINITY;
}

function compareByPath(a: Pick<Excerpt, "path">, b: Pick<Excerpt, "path">): number {
  return a.path.localeCompare(b.path);
}

function sortNewest(excerpts: readonly Excerpt[]): Excerpt[] {
  return [...excerpts].sort((a, b) => {
    const diff = comparableDate(b.created).localeCompare(comparableDate(a.created));
    return diff !== 0 ? diff : compareByPath(a, b);
  });
}

function sortOldest(excerpts: readonly Excerpt[]): Excerpt[] {
  return [...excerpts].sort((a, b) => {
    const diff = comparableDate(a.created).localeCompare(comparableDate(b.created));
    return diff !== 0 ? diff : compareByPath(a, b);
  });
}

function sortChapter(excerpts: readonly Excerpt[]): Excerpt[] {
  return [...excerpts].sort((a, b) => {
    const chapterDiff = chapterRank(a.chapter) - chapterRank(b.chapter);
    if (chapterDiff !== 0) return chapterDiff;
    const pageDiff = chapterRank(a.page) - chapterRank(b.page);
    if (pageDiff !== 0) return pageDiff;
    const createdDiff = comparableDate(b.created).localeCompare(comparableDate(a.created));
    return createdDiff !== 0 ? createdDiff : compareByPath(a, b);
  });
}

export type RandomSource = () => number;

/** 可复现随机源（测试与确定性洗牌用）。 */
export function createSeededRandom(seed: number): RandomSource {
  let state = (Number.isFinite(seed) ? Math.floor(seed) : 1) >>> 0;
  if (state === 0) state = 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RandomOrderOptions {
  random?: RandomSource;
  /** 强制重排（用户点「洗一洗」）；仍尽量避免与上一次顺序完全相同。 */
  forceReshuffle?: boolean;
}

/**
 * 随机顺序锁定：
 * - 非强制且上次顺序与当前集合完全一致时，沿用上次顺序（同一次挂载内不乱跳）；
 * - 集合变化或强制重排时 Fisher-Yates 洗牌；结果若与上次顺序完全相同则轮转一位。
 */
export function lockRandomOrder<T extends { path: string }>(
  items: readonly T[],
  previousOrder: readonly string[] | null | undefined,
  options: RandomOrderOptions = {}
): T[] {
  const random = options.random ?? Math.random;
  const byPath = new Map(items.map((item) => [item.path, item]));
  if (!options.forceReshuffle && previousOrder && previousOrder.length === items.length) {
    const ordered: T[] = [];
    const seen = new Set<string>();
    for (const path of previousOrder) {
      const item = byPath.get(path);
      if (!item || seen.has(path)) continue;
      ordered.push(item);
      seen.add(path);
    }
    if (ordered.length === items.length) return ordered;
  }
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    const swapped = shuffled[index];
    shuffled[index] = shuffled[swapIndex];
    shuffled[swapIndex] = swapped;
  }
  if (shuffled.length > 1 && previousOrder && shuffled.every((item, index) => item.path === previousOrder[index])) {
    const first = shuffled.shift();
    if (first) shuffled.push(first);
  }
  return shuffled;
}

export function sortEmbedExcerpts(
  excerpts: readonly Excerpt[],
  sort: BookEmbedSort,
  random: RandomSource = Math.random
): Excerpt[] {
  if (sort === "newest") return sortNewest(excerpts);
  if (sort === "oldest") return sortOldest(excerpts);
  if (sort === "chapter") return sortChapter(excerpts);
  return lockRandomOrder(excerpts, null, { random });
}

export interface EmbedPagination<T> {
  visible: T[];
  total: number;
  hiddenCount: number;
  expanded: boolean;
}

export function paginateEmbedExcerpts<T>(
  items: readonly T[],
  limit: number,
  expanded = false
): EmbedPagination<T> {
  const total = items.length;
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : BOOK_EMBED_DEFAULT_LIMIT;
  if (expanded || total <= safeLimit) {
    return { visible: [...items], total, hiddenCount: 0, expanded: true };
  }
  const visible = items.slice(0, safeLimit);
  return { visible, total, hiddenCount: total - visible.length, expanded: false };
}

/* ============================ 展示派生 ============================ */

export function formatEmbedCountLabel(total: number): string {
  return t(total === 1 ? "embed.countOne" : "embed.countMany", { count: total });
}

export function formatEmbedFooterSummary(visibleCount: number, total: number): string {
  return t("embed.footerSummary", { visible: visibleCount, total });
}

export function formatEmbedExpandLabel(hiddenCount: number): string {
  return t("embed.expandLabel", { count: hiddenCount });
}

export function formatEmbedExcerptDate(created: string | null | undefined): string {
  const raw = String(created ?? "").trim();
  if (!raw) return "";
  return /^\d{4}\/\d{1,2}\/\d{1,2}$/.test(raw) ? raw.replace(/\//g, "-") : raw;
}

export interface EmbedTagDisplay {
  all: string[];
  visible: string[];
  hiddenCount: number;
}

export function formatEmbedTags(tags: readonly unknown[] | null | undefined, max = BOOK_EMBED_MAX_TAGS): EmbedTagDisplay {
  const all = normalizeTagLabels(tags);
  const limit = Math.max(0, Math.floor(max));
  const visible = all.slice(0, limit);
  return { all, visible, hiddenCount: Math.max(0, all.length - visible.length) };
}

export type BookEmbedEmptyKind = "loading" | "missing-book-key" | "no-excerpts" | "no-match";

export interface BookEmbedEmptyState {
  kind: BookEmbedEmptyKind;
  message: string;
  showNewExcerptButton: boolean;
}

export interface BookEmbedEmptyInput {
  loading?: boolean;
  hasBook: boolean;
  bookName?: string;
  bookExcerptCount: number;
  filteredCount: number;
}

/** 根据当前状态派生空态；有卡片可显示时返回 null。 */
export function deriveBookEmbedEmptyState(input: BookEmbedEmptyInput): BookEmbedEmptyState | null {
  if (input.loading) {
    return { kind: "loading", message: t("embed.loading"), showNewExcerptButton: false };
  }
  if (!input.hasBook) {
    return { kind: "missing-book-key", message: t("embed.missingBookKey"), showNewExcerptButton: false };
  }
  if (input.bookExcerptCount === 0) {
    const name = (input.bookName ?? "").trim();
    const message = name
      ? t("embed.emptyNoExcerptsNamed", { name })
      : t("embed.emptyNoExcerptsUnnamed");
    return { kind: "no-excerpts", message, showNewExcerptButton: true };
  }
  if (input.filteredCount === 0) {
    return { kind: "no-match", message: t("embed.noMatch"), showNewExcerptButton: false };
  }
  return null;
}

/** 卡片默认点击（打开原文笔记）的无障碍标签。 */
export function buildEmbedOpenNoteLabel(path: string): string {
  const name = String(path ?? "").split("/").pop() || path;
  return t("embed.openNoteLabel", { name });
}

/** 卡片右上角「在拾墨工作台查看」按钮的无障碍标签。 */
export function buildEmbedWorkspaceLabel(path: string): string {
  const name = String(path ?? "").split("/").pop() || String(path ?? "");
  return name
    ? t("embed.workspaceLabel", { name })
    : t("embed.workspaceLabelNoName");
}

export function buildEmbedCardAriaLabel(
  excerpt: Pick<Excerpt, "quote" | "chapter" | "page"> & { path?: string }
): string {
  if (typeof excerpt.path === "string" && excerpt.path.trim()) {
    return buildEmbedOpenNoteLabel(excerpt.path);
  }
  const clean = String(excerpt.quote ?? "").replace(/\s+/g, " ").trim();
  const snippet = clean.length > 28 ? `${clean.slice(0, 28)}…` : clean;
  return t("embed.openNoteLabel", { name: snippet || t("embed.cardFallbackName") });
}

/* ============================ 卡片心情内联变量 ============================ */

export interface EmbedMoodCssVars {
  light: Record<string, string>;
  dark: Record<string, string>;
}

function tokensToCssVars(tokens: MoodCardThemeTokens, prefix: "light" | "dark"): Record<string, string> {
  const entries: Array<[string, string]> = [
    [`--zz-be-${prefix}-accent`, tokens.dot],
    [`--zz-be-${prefix}-bg`, tokens.bg],
    [`--zz-be-${prefix}-bg-end`, tokens.bgEnd],
    [`--zz-be-${prefix}-border`, tokens.border],
    [`--zz-be-${prefix}-text`, tokens.text],
    [`--zz-be-${prefix}-stripe-from`, tokens.stripeFrom],
    [`--zz-be-${prefix}-stripe-to`, tokens.stripeTo],
    [`--zz-be-${prefix}-tag-bg`, tokens.tagBg],
    [`--zz-be-${prefix}-tag-text`, tokens.tagText]
  ];
  const vars: Record<string, string> = {};
  for (const [name, value] of entries) {
    const normalized = normalizeHexColor(value);
    if (!normalized) throw new RangeError(`Invalid mood token for ${name}`);
    vars[name] = normalized;
  }
  return vars;
}

/**
 * 为一张带心情卡片派生浅 / 深色内联 CSS 变量（全部校验为合法 hex）：
 * 任意心情名只读映射，不拼接选择器；未知 / 无心情返回 null。
 */
export function buildEmbedMoodCssVars(
  mood: string | null | undefined,
  paletteMap: Readonly<Record<string, MoodPalettePair>>
): EmbedMoodCssVars | null {
  const key = String(mood ?? "").trim();
  if (!key || !Object.prototype.hasOwnProperty.call(paletteMap, key)) return null;
  const palette = paletteMap[key];
  if (!palette) return null;
  const tokens = deriveMoodCardThemeTokens(palette);
  try {
    return {
      light: tokensToCssVars(tokens.light, "light"),
      dark: tokensToCssVars(tokens.dark, "dark")
    };
  } catch {
    return null;
  }
}

/** 统一心情色板映射（设置心情 ∪ 摘抄遗留心情，与工作台同源）。 */
export function buildEmbedMoodPaletteMap(
  configuredMoods: readonly string[],
  excerpts: readonly Pick<Excerpt, "mood">[],
  moodColors?: Readonly<Record<string, string>>
): Record<string, MoodPalettePair> {
  return resolveMoodPaletteMap(configuredMoods, excerpts, moodColors);
}
