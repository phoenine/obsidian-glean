/**
 * 按心情 / 标签聚合浏览（P1）的纯前端派生逻辑：
 * 心情分布、标签频次矩阵、标签搜索排序与长尾折叠、钻取内二次筛选、
 * 多标签 AND 交集与共现标签、面包屑与新建预填。
 * 全部基于既有 Excerpt 字段即时计算，不读写 frontmatter schema。
 * 与 DOM / Obsidian 无关，便于在 Node 下直接测试。
 */
import type { Book, Excerpt } from "../types";
import { normalizeTagLabel, normalizeTagLabels } from "./tags";
import { collectMoodOptions } from "./view-logic";
import { t, type TranslationKey } from "../i18n";
import {
  buildMoodPaletteMap,
  type MoodPalettePair
} from "./mood-colors";

/** 未设心情的聚合键（与真实心情名区分）。 */
export const MOOD_UNSET_KEY = "__unset__";
/** 钻取内「无标签」交叉筛选值（与真实标签名区分）。 */
export const TAG_UNSET_KEY = "__untagged__";
/** 标签矩阵默认展示的高频标签数，其余长尾折叠。 */
export const TAG_COLLAPSE_LIMIT = 12;
/** 多标签 AND 交集最多叠加的标签数。 */
export const MAX_INTERSECT_TAGS = 3;

export type ExploreView = "overview" | "mood" | "tag";
export type ExploreTagSort = "count" | "name";
export type ExploreDetailSort = "newest" | "oldest" | "book";

/** 默认 5 种心情的 4 字语义提示；自定义心情统一显示「自定义心情」。 */
export const MOOD_HINTS: Readonly<Record<string, string>> = {
  "冷静": "抽离 · 审视",
  "警醒": "提醒 · 反思",
  "成长": "行动 · 精进",
  "认知": "觉察 · 洞察",
  "治愈": "安抚 · 接纳"
};

/** 默认心情语义提示的界面文案 key（心情名本身是用户数据，永不翻译）。 */
const MOOD_HINT_KEYS: Readonly<Record<string, TranslationKey>> = Object.freeze({
  "冷静": "center.moodHint.calm",
  "警醒": "center.moodHint.alert",
  "成长": "center.moodHint.growth",
  "认知": "center.moodHint.cognition",
  "治愈": "center.moodHint.healing"
});

/** 拥有专属心情底色 / 边框 tokens 的默认心情。 */
export const MOOD_TONES = ["冷静", "警醒", "成长", "认知", "治愈"] as const;

/** 自定义心情回落到 default 色板。 */
export function getMoodTone(mood: string | null | undefined): string {
  const value = String(mood ?? "").trim();
  return (MOOD_TONES as readonly string[]).includes(value) ? value : "default";
}

/** 心情卡上的 4 字语义提示（自定义心情显示「自定义心情」）。 */
export function getMoodHint(mood: string | null | undefined): string {
  const key = MOOD_HINT_KEYS[String(mood ?? "").trim()];
  return key ? t(key) : t("center.moodHint.custom");
}

export interface MoodStatItem {
  mood: string;
  count: number;
  bookCount: number;
  /** 占全部摘抄的百分比（四舍五入整数）。 */
  share: number;
  /** 最新一条摘抄原文（无则为空串）。 */
  latestQuote: string;
  hint: string;
  /** 兼容字段：默认 5 种返回心情名，其余返回 default；配色以 palette 为准。 */
  tone: string;
  /** 解析后的心情主色（配置色 / 默认色 / 自动色，安全 hex）。 */
  color: string;
  /** 浅色 / 深色主题下完整可读配色（背景 / 边框 / 文字 / 色点）。 */
  palette: MoodPalettePair;
}

export interface MoodAggregation {
  items: MoodStatItem[];
  unset: {
    key: typeof MOOD_UNSET_KEY;
    label: string;
    count: number;
    bookCount: number;
  };
}

function distinctBookCount(list: readonly Excerpt[]): number {
  const books = new Set<string>();
  for (const excerpt of list) {
    const key = String(excerpt.bookKey ?? "").trim();
    if (key) books.add(key);
  }
  return books.size;
}

function normalizeExcerptMood(excerpt: Pick<Excerpt, "mood">): string {
  return String(excerpt.mood ?? "").trim();
}

/**
 * 统一心情配色映射：设置 moods + 数据中遗留自定义心情按 collectMoodOptions 全量收集后
 * 一次性解析（自动色按名称规范排序避让撞色），供聚合/统计/卡片/详情/快切条/标题共用。
 */
export function resolveMoodPaletteMap(
  configuredMoods: readonly string[],
  excerpts: readonly Pick<Excerpt, "mood">[],
  moodColors?: Readonly<Record<string, string>>
): Record<string, MoodPalettePair> {
  return buildMoodPaletteMap(collectMoodOptions(configuredMoods, excerpts), moodColors);
}

/** 聚合统计：按设置项 + 数据中的自定义心情动态生成心情分布与未设心情入口。 */
export function aggregateMoods(
  configuredMoods: readonly string[],
  excerpts: readonly Excerpt[],
  moodColors?: Readonly<Record<string, string>>
): MoodAggregation {
  const moods = collectMoodOptions(configuredMoods, excerpts);
  const paletteMap = buildMoodPaletteMap(moods, moodColors);
  const byMood = new Map<string, Excerpt[]>(moods.map((mood) => [mood, []]));
  const unsetList: Excerpt[] = [];
  for (const excerpt of excerpts) {
    const mood = normalizeExcerptMood(excerpt);
    if (!mood) {
      unsetList.push(excerpt);
      continue;
    }
    const bucket = byMood.get(mood);
    if (bucket) bucket.push(excerpt);
    else byMood.set(mood, [excerpt]);
  }
  const total = excerpts.length;
  const items = moods.map((mood) => {
    const list = byMood.get(mood) ?? [];
    const palette = paletteMap[mood];
    const color = palette.light.dot;
    const latest = [...list].sort((a, b) =>
      String(b.created ?? "").localeCompare(String(a.created ?? ""))
    )[0];
    return {
      mood,
      count: list.length,
      bookCount: distinctBookCount(list),
      share: total > 0 ? Math.round((list.length / total) * 100) : 0,
      latestQuote: latest?.quote ?? "",
      hint: getMoodHint(mood),
      tone: getMoodTone(mood),
      color,
      palette
    };
  });
  return {
    items,
    unset: {
      key: MOOD_UNSET_KEY,
      label: t("center.mood.unset"),
      count: unsetList.length,
      bookCount: distinctBookCount(unsetList)
    }
  };
}

/** 心情占比细条宽度：非空至少露出 8%，空心情为 0。 */
export function moodBarPercent(stat: Pick<MoodStatItem, "count" | "share">): number {
  if (stat.count <= 0) return 0;
  return Math.max(8, stat.share);
}

export interface TagStatItem {
  tag: string;
  count: number;
  bookCount: number;
}

export interface TagAggregation {
  items: TagStatItem[];
  untagged: { count: number; bookCount: number };
}

/** 聚合统计：全部标签频次与跨书数（标签统一归一化无 #、去重）与无标签计数。 */
export function aggregateTags(excerpts: readonly Excerpt[]): TagAggregation {
  const map = new Map<string, { tag: string; count: number; books: Set<string> }>();
  const untagged: Excerpt[] = [];
  for (const excerpt of excerpts) {
    const tags = normalizeTagLabels(excerpt.tags);
    if (tags.length === 0) {
      untagged.push(excerpt);
      continue;
    }
    const bookKey = String(excerpt.bookKey ?? "").trim();
    for (const tag of tags) {
      if (!map.has(tag)) map.set(tag, { tag, count: 0, books: new Set<string>() });
      const entry = map.get(tag)!;
      entry.count += 1;
      if (bookKey) entry.books.add(bookKey);
    }
  }
  return {
    items: Array.from(map.values()).map((entry) => ({
      tag: entry.tag,
      count: entry.count,
      bookCount: entry.books.size
    })),
    untagged: { count: untagged.length, bookCount: distinctBookCount(untagged) }
  };
}

/** 标签排序：按频次（同频次按跨书数、再按名称）或按名称。 */
export function sortTagStats(
  items: readonly TagStatItem[],
  sortBy: ExploreTagSort
): TagStatItem[] {
  return [...items].sort((a, b) => {
    if (sortBy === "name") return a.tag.localeCompare(b.tag, "zh-CN");
    if (b.count !== a.count) return b.count - a.count;
    if (b.bookCount !== a.bookCount) return b.bookCount - a.bookCount;
    return a.tag.localeCompare(b.tag, "zh-CN");
  });
}

export type TagTier = "hot" | "tail" | "medium";

/** 标签频次三档轻视觉权重：高频 ≥3、长尾 1。 */
export function tagTier(count: number): TagTier {
  if (count >= 3) return "hot";
  if (count <= 1) return "tail";
  return "medium";
}

export interface TagOverviewOptions {
  search: string;
  sort: ExploreTagSort;
  expanded: boolean;
  limit?: number;
}

export interface TagOverviewResult {
  /** 搜索命中后的全部标签（已排序，不受折叠限制）。 */
  matched: TagStatItem[];
  /** 当前实际展示的标签。 */
  visible: TagStatItem[];
  hiddenTailCount: number;
  shouldCollapse: boolean;
}

/**
 * 总览标签矩阵派生：默认展示前 12 个高频标签，其余长尾折叠；
 * 输入搜索词时检索全部标签且不折叠。
 */
export function computeTagOverview(
  items: readonly TagStatItem[],
  options: TagOverviewOptions
): TagOverviewResult {
  const limit = options.limit ?? TAG_COLLAPSE_LIMIT;
  const sorted = sortTagStats(items, options.sort);
  const q = options.search.trim().toLowerCase();
  const matched = q
    ? sorted.filter((item) => item.tag.toLowerCase().includes(q))
    : sorted;
  const shouldCollapse = !q && !options.expanded && matched.length > limit;
  const visible = shouldCollapse ? matched.slice(0, limit) : matched;
  return {
    matched,
    visible,
    hiddenTailCount: matched.length - visible.length,
    shouldCollapse
  };
}

export interface ExploreSelection {
  view: ExploreView;
  /** 心情钻取：心情名或 MOOD_UNSET_KEY；非心情钻取为 null。 */
  mood: string | null;
  /** 标签钻取已选标签（单标签为主，可 AND 叠加至多 3 个）。 */
  tags: string[];
  /** 标签钻取是否查看无标签摘抄。 */
  untagged: boolean;
}

export interface ExploreDetailFilters {
  search: string;
  /** "all" 或 bookKey。 */
  bookFilter: string;
  /** 交叉维度筛选："all"、标签、TAG_UNSET_KEY、心情或 MOOD_UNSET_KEY。 */
  crossFilter: string;
  sort: ExploreDetailSort;
}

/** 聚合总览的初始状态（点击顶部「心情与标签」Tab / 返回聚合总览）。 */
export function exploreOverviewSelection(): ExploreSelection {
  return { view: "overview", mood: null, tags: [], untagged: false };
}

/** 打开某个心情（或未设心情）的钻取态选择。 */
export function exploreSelectionForMood(mood: string): ExploreSelection {
  return { view: "mood", mood, tags: [], untagged: false };
}

/** 打开某个标签的单标签钻取态选择（标签统一归一化无 #）。 */
export function exploreSelectionForTag(tagLabel: string): ExploreSelection | null {
  const clean = normalizeTagLabel(tagLabel);
  if (!clean) return null;
  return { view: "tag", mood: null, tags: [clean], untagged: false };
}

/** 打开「无标签」钻取态选择。 */
export function exploreSelectionForUntagged(): ExploreSelection {
  return { view: "tag", mood: null, tags: [], untagged: true };
}

/** 聚合钻取：基础维度匹配集（未应用钻取内搜索、按书 / 交叉筛选与排序）。 */
export function exploreBaseExcerpts(
  excerpts: readonly Excerpt[],
  selection: ExploreSelection
): Excerpt[] {
  if (selection.view === "mood") {
    if (selection.mood === null) return [];
    if (selection.mood === MOOD_UNSET_KEY) {
      return excerpts.filter((excerpt) => normalizeExcerptMood(excerpt) === "");
    }
    const target = String(selection.mood).trim();
    return excerpts.filter((excerpt) => normalizeExcerptMood(excerpt) === target);
  }
  if (selection.view === "tag") {
    if (selection.untagged) {
      return excerpts.filter((excerpt) => normalizeTagLabels(excerpt.tags).length === 0);
    }
    const selected = normalizeTagLabels(selection.tags);
    if (selected.length === 0) return [];
    return excerpts.filter((excerpt) => {
      const tags = normalizeTagLabels(excerpt.tags);
      return selected.every((tag) => tags.includes(tag));
    });
  }
  return [];
}

/** 聚合钻取：应用关键词搜索、按书筛选、交叉维度筛选与排序。 */
export function filterExploreExcerpts(
  excerpts: readonly Excerpt[],
  books: readonly Book[],
  selection: ExploreSelection,
  filters: ExploreDetailFilters
): Excerpt[] {
  const base = exploreBaseExcerpts(excerpts, selection);
  const bookByKey = new Map(
    books.filter((book) => String(book.bookKey ?? "").trim()).map((book) => [String(book.bookKey).trim(), book])
  );
  const q = filters.search.trim().toLowerCase();

  const filtered = base.filter((excerpt) => {
    if (filters.bookFilter !== "all" && excerpt.bookKey !== filters.bookFilter) return false;
    if (selection.view === "mood" && filters.crossFilter !== "all") {
      const tags = normalizeTagLabels(excerpt.tags);
      if (filters.crossFilter === TAG_UNSET_KEY) {
        if (tags.length > 0) return false;
      } else if (!tags.includes(filters.crossFilter)) {
        return false;
      }
    }
    if (selection.view === "tag" && filters.crossFilter !== "all") {
      const mood = normalizeExcerptMood(excerpt);
      if (filters.crossFilter === MOOD_UNSET_KEY) {
        if (mood !== "") return false;
      } else if (mood !== filters.crossFilter) {
        return false;
      }
    }
    if (!q) return true;
    const book = excerpt.bookKey ? bookByKey.get(excerpt.bookKey) : undefined;
    return (excerpt.quote ?? "").toLowerCase().includes(q)
      || (excerpt.insight ?? "").toLowerCase().includes(q)
      || normalizeTagLabels(excerpt.tags).join(" ").toLowerCase().includes(q)
      || (book?.name ?? "").toLowerCase().includes(q);
  });

  return filtered.sort((a, b) => {
    if (filters.sort === "oldest") {
      return String(a.created ?? "").localeCompare(String(b.created ?? ""));
    }
    if (filters.sort === "book") {
      const nameA = a.bookKey ? bookByKey.get(a.bookKey)?.name ?? "" : "";
      const nameB = b.bookKey ? bookByKey.get(b.bookKey)?.name ?? "" : "";
      const cmp = nameA.localeCompare(nameB, "zh-CN");
      if (cmp !== 0) return cmp;
    }
    return String(b.created ?? "").localeCompare(String(a.created ?? ""));
  });
}

/**
 * 聚合详情的兄弟摘抄集合：详情「上一张 / 下一张」与删除后相邻卡必须共用同一套集合。
 * 从聚合总览进入详情时没有筛选结果集，使用全部摘抄；钻取态使用当前聚合 + 二次筛选结果集。
 */
export function exploreSiblingExcerpts(
  excerpts: readonly Excerpt[],
  books: readonly Book[],
  selection: ExploreSelection,
  filters: ExploreDetailFilters
): Excerpt[] {
  if (selection.view === "overview") return excerpts.slice();
  return filterExploreExcerpts(excerpts, books, selection, filters);
}

export interface ExploreBookOption {
  bookKey: string;
  name: string;
  count: number;
}

/** 钻取内按书筛选选项：只列出当前聚合基础集涉及的书与条数。 */
export function collectExploreBookOptions(
  baseExcerpts: readonly Excerpt[],
  books: readonly Book[]
): ExploreBookOption[] {
  const bookByKey = new Map(
    books.filter((book) => String(book.bookKey ?? "").trim()).map((book) => [String(book.bookKey).trim(), book])
  );
  const counts = new Map<string, number>();
  for (const excerpt of baseExcerpts) {
    const key = String(excerpt.bookKey ?? "").trim();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([bookKey, count]) => ({
    bookKey,
    name: bookByKey.get(bookKey)?.name ?? bookKey,
    count
  }));
}

/** 心情钻取内的标签交叉筛选选项（含「无标签」计数）。 */
export function collectExploreTagFilterOptions(baseExcerpts: readonly Excerpt[]): {
  options: Array<{ tag: string; count: number }>;
  untaggedCount: number;
} {
  const counts = new Map<string, number>();
  let untaggedCount = 0;
  for (const excerpt of baseExcerpts) {
    const tags = normalizeTagLabels(excerpt.tags);
    if (tags.length === 0) untaggedCount += 1;
    for (const tag of tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  const options = Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"));
  return { options, untaggedCount };
}

/** 标签钻取内的心情交叉筛选选项（沿用 collectMoodOptions 顺序，含「未设心情」计数）。 */
export function collectExploreMoodFilterOptions(
  baseExcerpts: readonly Excerpt[],
  configuredMoods: readonly string[]
): {
  options: Array<{ mood: string; count: number }>;
  unsetCount: number;
} {
  const counts = new Map<string, number>();
  let unsetCount = 0;
  for (const excerpt of baseExcerpts) {
    const mood = normalizeExcerptMood(excerpt);
    if (!mood) {
      unsetCount += 1;
      continue;
    }
    counts.set(mood, (counts.get(mood) ?? 0) + 1);
  }
  const ordered = collectMoodOptions(configuredMoods, baseExcerpts)
    .filter((mood) => counts.has(mood));
  return {
    options: ordered.map((mood) => ({ mood, count: counts.get(mood) ?? 0 })),
    unsetCount
  };
}

export interface TagCoOccurrence {
  tag: string;
  count: number;
}

/**
 * 多标签交集弹层：只列出与当前结果集存在交集的共现标签及交集条数，
 * 已选标签不再出现；按交集条数倒序、同频按名称排序。
 */
export function collectCoOccurringTags(
  baseExcerpts: readonly Excerpt[],
  selectedTags: readonly string[]
): TagCoOccurrence[] {
  const selected = new Set(normalizeTagLabels(selectedTags));
  const counts = new Map<string, number>();
  for (const excerpt of baseExcerpts) {
    const tags = normalizeTagLabels(excerpt.tags);
    for (const tag of tags) {
      if (selected.has(tag)) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"));
}

/** 是否允许把 tag 叠加到当前交集（最多 3 个、不重复、非空）。 */
export function canAddIntersectTag(selectedTags: readonly string[], tag: string): boolean {
  const selected = normalizeTagLabels(selectedTags);
  const clean = normalizeTagLabel(tag);
  if (!clean || selected.length >= MAX_INTERSECT_TAGS) return false;
  return !selected.includes(clean);
}

/** 追加交集标签（非法时返回原数组副本）。 */
export function addIntersectTag(selectedTags: readonly string[], tag: string): string[] {
  const selected = normalizeTagLabels(selectedTags);
  if (!canAddIntersectTag(selected, tag)) return selected;
  return [...selected, normalizeTagLabel(tag)];
}

/** 移除一个交集标签。 */
export function removeIntersectTag(selectedTags: readonly string[], tag: string): string[] {
  const clean = normalizeTagLabel(tag);
  return normalizeTagLabels(selectedTags).filter((item) => item !== clean);
}

/** 摘抄详情面包屑 / 钻取标题的聚合来源标签。 */
export function exploreBreadcrumbLabel(selection: ExploreSelection): string {
  if (selection.view === "mood") {
    if (selection.mood === MOOD_UNSET_KEY) return t("center.explore.breadcrumb.moodUnset");
    const mood = String(selection.mood ?? "").trim();
    return mood ? t("center.explore.breadcrumb.mood", { mood }) : t("center.nav.explore");
  }
  if (selection.view === "tag") {
    if (selection.untagged) return t("center.explore.breadcrumb.tagUntagged");
    const tags = normalizeTagLabels(selection.tags);
    return tags.length > 0
      ? t("center.explore.breadcrumb.tag", { tags: tags.join(" + ") })
      : t("center.nav.explore");
  }
  return t("center.nav.explore");
}

/** 空态标题中的分组名称（去掉「心情 · / 标签 · 」前缀）。 */
export function exploreGroupName(selection: ExploreSelection): string {
  if (selection.view === "mood") {
    if (selection.mood === MOOD_UNSET_KEY) return t("center.mood.unset");
    return String(selection.mood ?? "").trim() || t("center.nav.explore");
  }
  if (selection.view === "tag") {
    if (selection.untagged) return t("center.tag.untagged");
    const tags = normalizeTagLabels(selection.tags);
    return tags.length > 0 ? tags.join(" + ") : t("center.explore.groupTag");
  }
  return t("center.nav.explore");
}

/** 聚合内新建摘抄预填：心情钻取预填当前心情，标签钻取预填当前标签交集。 */
export function explorePrefill(selection: ExploreSelection): { mood: string; tags: string[] } {
  if (selection.view === "mood") {
    const mood = String(selection.mood ?? "").trim();
    if (mood && mood !== MOOD_UNSET_KEY) return { mood, tags: [] };
    return { mood: "", tags: [] };
  }
  if (selection.view === "tag" && !selection.untagged) {
    return {
      mood: "",
      tags: normalizeTagLabels(selection.tags).slice(0, MAX_INTERSECT_TAGS)
    };
  }
  return { mood: "", tags: [] };
}

/** 聚合列表卡上需要高亮为命中的标签：标签钻取的已选标签，或心情钻取里选中的标签交叉筛选。 */
export function exploreHighlightTags(
  selection: ExploreSelection,
  filters: Pick<ExploreDetailFilters, "crossFilter">
): string[] {
  if (selection.view === "tag" && !selection.untagged) {
    return normalizeTagLabels(selection.tags);
  }
  if (
    selection.view === "mood"
    && filters.crossFilter !== "all"
    && filters.crossFilter !== TAG_UNSET_KEY
  ) {
    const tag = normalizeTagLabel(filters.crossFilter);
    return tag ? [tag] : [];
  }
  return [];
}

/** 是否存在生效中的钻取二次筛选（用于「清空筛选」按钮显隐）。 */
export function hasExploreSubFilters(filters: ExploreDetailFilters): boolean {
  return Boolean(
    filters.search.trim()
    || filters.bookFilter !== "all"
    || filters.crossFilter !== "all"
  );
}
