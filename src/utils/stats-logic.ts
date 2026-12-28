/**
 * 读书统计（P2）的纯前端派生逻辑：
 * 日期分流（异常 / 未来日期排除）、自然周趋势、活跃日历热力图、
 * 活跃天数与当前 / 最长连续天数、书目状态 / 年份 / 分类分布、
 * 心情分布、思考卡六步与 AI 教练点评统计、高频标签 Top 8。
 *
 * 全部指标均基于既有 Book / Excerpt 字段与摘抄正文 callout 派生：
 * 不新增或修改 frontmatter schema，也不依赖 DOM / Obsidian，便于在 Node 下直接测试。
 */
import { BOOK_STATUS_OPTIONS } from "../constants";
import type { Book, Excerpt } from "../types";
import { t, type TranslationKey } from "../i18n";
import { statusLabel } from "../i18n/labels";
import type { CoachReview } from "./coach-review";
import {
  aggregateMoods,
  aggregateTags,
  MOOD_UNSET_KEY,
  sortTagStats,
  type TagStatItem
} from "./explore-logic";
import {
  DEFAULT_MOOD_NAMES,
  UNSET_MOOD_DOT_DARK,
  UNSET_MOOD_DOT_LIGHT
} from "./mood-colors";
import { THINKING_FIELDS, type ThinkingCard } from "./thinking-card";
import { extractReadingYear } from "./view-logic";

export type StatsWeeklyRange = "1m" | "3m" | "year";

/** 热力图范围：近 12 月（rolling12m）或具体年份（如 "2026"）。 */
export type StatsHeatmapRange = "rolling12m" | string;

export const DEFAULT_STATS_WEEKLY_RANGE: StatsWeeklyRange = "1m";
export const DEFAULT_STATS_HEATMAP_RANGE: StatsHeatmapRange = "rolling12m";
export const TOP_TAGS_LIMIT = 8;
export const CATEGORY_TOP_LIMIT = 6;
export const STATUS_UNSET_KEY = "__unset__";
export const STATS_YEAR_UNSET_KEY = "";
/** 热力图色阶分档上限：4 条及以上统一为第 4 档。 */
export const HEATMAP_MAX_LEVEL = 4;
/** 近 12 月热力图回溯周数（含当前周共 53 列）。 */
export const HEATMAP_ROLLING_WEEKS = 53;

/** 星期中文名（索引对应 Date.getDay()：0=周日 … 6=周六）。 */
export const STATS_WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const STATS_WEEKDAY_KEYS: readonly TranslationKey[] = [
  "center.stats.weekday.sun",
  "center.stats.weekday.mon",
  "center.stats.weekday.tue",
  "center.stats.weekday.wed",
  "center.stats.weekday.thu",
  "center.stats.weekday.fri",
  "center.stats.weekday.sat"
];

const STATS_MONTH_KEYS: readonly TranslationKey[] = [
  "center.stats.month.1",
  "center.stats.month.2",
  "center.stats.month.3",
  "center.stats.month.4",
  "center.stats.month.5",
  "center.stats.month.6",
  "center.stats.month.7",
  "center.stats.month.8",
  "center.stats.month.9",
  "center.stats.month.10",
  "center.stats.month.11",
  "center.stats.month.12"
];

/** 本地化星期简称（展示用；日期计算与数据键不变）。 */
export function statsWeekdayName(dayIndex: number): string {
  const key = STATS_WEEKDAY_KEYS[dayIndex] ?? STATS_WEEKDAY_KEYS[0];
  return t(key);
}

/** 本地化月份标签；传 year 时输出跨年简写（如 zh：25/12月，en：Dec 25）。 */
export function statsMonthLabel(month: number, year?: number | null): string {
  const safeMonth = Math.min(12, Math.max(1, Math.trunc(month)));
  const monthLabel = t(STATS_MONTH_KEYS[safeMonth - 1]);
  if (year === undefined || year === null) return monthLabel;
  return t("center.stats.monthCrossYear", { yy: String(year).slice(2), month: monthLabel });
}

/* =====================================================================
   本地日期工具（全部按本地自然日处理，避免 UTC 偏移与夏令时误差）
   ===================================================================== */

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

/** 解析 `YYYY/MM/DD` 或 `YYYY-MM-DD`（允许前导空白与后续时间），校验真实日历日期。 */
export function parseLocalDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/** 格式化为 frontmatter 使用的 `YYYY/MM/DD`。 */
export function formatDateKey(date: Date): string {
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

/** 图表坐标轴 / 日期区间使用的 `MM/DD`。 */
export function formatShortDate(date: Date): string {
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

/** 本地自然日加减（跨月 / 跨年由 Date 自动进位）。 */
export function addDays(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta);
}

/** 周一为一周起点（ISO 自然周）。 */
export function startOfIsoWeek(date: Date): Date {
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(date, diff);
}

/** 归一化为本地当天 00:00；测试可注入固定日期或 `YYYY/MM/DD` 字符串。 */
export function resolveToday(today?: Date | string | null): Date {
  if (today instanceof Date && Number.isFinite(today.getTime())) {
    return new Date(today.getFullYear(), today.getMonth(), today.getDate());
  }
  if (typeof today === "string") {
    const parsed = parseLocalDate(today);
    if (parsed) return parsed;
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** 以 UTC 序数表示本地自然日，用于无时区误差的相邻日比较。 */
function dayOrdinal(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
}

/* =====================================================================
   1) 摘抄日期解析与异常分流
   ===================================================================== */

export interface ValidDatedExcerpt {
  excerpt: Excerpt;
  date: Date;
  key: string;
}

export interface ExcerptDateClassification {
  validTimed: ValidDatedExcerpt[];
  byDay: Map<string, Excerpt[]>;
  missingDateCount: number;
  futureDateCount: number;
  abnormalDateCount: number;
}

/**
 * 缺失 / 不可解析的 created 计入 missingDateCount；
 * 晚于 today 的未来日期计入 futureDateCount；
 * 两者都不进入 byDay / 时间轴 / 连续天数，但仍保留在原始 excerpts 供总数、心情、标签、思考统计使用。
 */
export function classifyExcerptDates(
  excerpts: readonly Excerpt[],
  today: Date
): ExcerptDateClassification {
  const todayStart = resolveToday(today);
  const todayOrdinal = dayOrdinal(todayStart);
  const validTimed: ValidDatedExcerpt[] = [];
  const byDay = new Map<string, Excerpt[]>();
  let missingDateCount = 0;
  let futureDateCount = 0;

  for (const excerpt of excerpts) {
    const date = parseLocalDate(excerpt.created);
    if (!date) {
      missingDateCount += 1;
      continue;
    }
    if (dayOrdinal(date) > todayOrdinal) {
      futureDateCount += 1;
      continue;
    }
    const key = formatDateKey(date);
    validTimed.push({ excerpt, date, key });
    const list = byDay.get(key);
    if (list) list.push(excerpt);
    else byDay.set(key, [excerpt]);
  }

  return {
    validTimed,
    byDay,
    missingDateCount,
    futureDateCount,
    abnormalDateCount: missingDateCount + futureDateCount
  };
}

/* =====================================================================
   2) 自然周趋势（周一至周日，空周补 0）
   ===================================================================== */

export interface WeeklyBucket {
  key: string;
  start: Date;
  end: Date;
  /** 当前周为「本周」，其余为周一起始的 MM/DD。 */
  label: string;
  /** 日期区间 `MM/DD – MM/DD`。 */
  rangeText: string;
  count: number;
  excerpts: Excerpt[];
  bookKeys: string[];
  isCurrent: boolean;
}

function excerptBookKey(excerpt: Pick<Excerpt, "bookKey">): string {
  return String(excerpt.bookKey ?? "").trim();
}

/** 按周一至周日自然周分桶；支持近一月（4 周）/ 近三月（13 周）/ 今年（当年 1 月 1 日所在周至本周）。 */
export function buildWeeklySeries(
  byDay: ReadonlyMap<string, Excerpt[]>,
  today: Date,
  rangeMode: StatsWeeklyRange
): WeeklyBucket[] {
  const anchor = resolveToday(today);
  const currentWeekStart = startOfIsoWeek(anchor);
  const currentWeekKey = formatDateKey(currentWeekStart);
  let firstMonday: Date;
  if (rangeMode === "1m") {
    firstMonday = addDays(currentWeekStart, -3 * 7);
  } else if (rangeMode === "3m") {
    firstMonday = addDays(currentWeekStart, -12 * 7);
  } else {
    firstMonday = startOfIsoWeek(new Date(anchor.getFullYear(), 0, 1));
  }

  const weeks: WeeklyBucket[] = [];
  let weekStart = firstMonday;
  while (weekStart.getTime() <= currentWeekStart.getTime()) {
    const weekEnd = addDays(weekStart, 6);
    const weekKey = formatDateKey(weekStart);
    const list: Excerpt[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const dayList = byDay.get(formatDateKey(addDays(weekStart, offset)));
      if (dayList) list.push(...dayList);
    }
    const bookSet = new Set<string>();
    for (const excerpt of list) {
      const key = excerptBookKey(excerpt);
      if (key) bookSet.add(key);
    }
    weeks.push({
      key: weekKey,
      start: weekStart,
      end: weekEnd,
      label: weekKey === currentWeekKey ? t("center.stats.weekCurrent") : formatShortDate(weekStart),
      rangeText: `${formatShortDate(weekStart)} – ${formatShortDate(weekEnd)}`,
      count: list.length,
      excerpts: list,
      bookKeys: Array.from(bookSet),
      isCurrent: weekKey === currentWeekKey
    });
    weekStart = addDays(weekStart, 7);
  }
  return weeks;
}

/* =====================================================================
   3) 连续天数（当前连续保留今日宽容 / 最长连续基于全部有效历史）
   ===================================================================== */

export interface StreakStats {
  currentStreak: number;
  longestStreak: number;
}

/**
 * 当前连续：今日有摘抄从今日回溯；今日暂无但昨日有则从昨日回溯；否则为 0。
 * 最长连续：全部有效历史日期（<= today，由 byDay 保证）中的最长连续自然日数。
 */
export function computeStreaks(
  byDay: ReadonlyMap<string, Excerpt[]>,
  today: Date
): StreakStats {
  const anchor = resolveToday(today);
  const activeKeys = Array.from(byDay.keys())
    .filter((key) => (byDay.get(key)?.length ?? 0) > 0)
    .sort();
  const activeOrdinals = activeKeys
    .map((key) => parseLocalDate(key))
    .filter((date): date is Date => date !== null)
    .map(dayOrdinal);

  let longestStreak = 0;
  let run = 0;
  let previous: number | null = null;
  for (const ordinal of activeOrdinals) {
    if (previous !== null && ordinal === previous + 1) run += 1;
    else run = 1;
    if (run > longestStreak) longestStreak = run;
    previous = ordinal;
  }

  const hasDay = (date: Date): boolean => (byDay.get(formatDateKey(date))?.length ?? 0) > 0;
  const yesterday = addDays(anchor, -1);
  let cursor: Date | null = hasDay(anchor) ? anchor : hasDay(yesterday) ? yesterday : null;
  let currentStreak = 0;
  while (cursor && hasDay(cursor)) {
    currentStreak += 1;
    cursor = addDays(cursor, -1);
  }

  return { currentStreak, longestStreak };
}

export interface WeekActivitySummary {
  thisWeekCount: number;
  lastWeekCount: number;
  weekDelta: number;
}

/**
 * KPI「本周 / 上周」计数：始终按当前自然周与上一自然周（周一至周日）从有效日期集合汇总，
 * 独立于图表所选范围（近一月 / 近三月 / 今年），并排除晚于 today 的未来日期。
 */
export function computeWeekActivity(
  byDay: ReadonlyMap<string, Excerpt[]>,
  today: Date
): WeekActivitySummary {
  const anchor = resolveToday(today);
  const anchorOrdinal = dayOrdinal(anchor);
  const currentWeekStart = startOfIsoWeek(anchor);
  const previousWeekStart = addDays(currentWeekStart, -7);
  const countWeek = (weekStart: Date): number => {
    let count = 0;
    for (let offset = 0; offset < 7; offset += 1) {
      const day = addDays(weekStart, offset);
      if (dayOrdinal(day) > anchorOrdinal) continue;
      const list = byDay.get(formatDateKey(day));
      if (list) count += list.length;
    }
    return count;
  };
  const thisWeekCount = countWeek(currentWeekStart);
  const lastWeekCount = countWeek(previousWeekStart);
  return {
    thisWeekCount,
    lastWeekCount,
    weekDelta: thisWeekCount - lastWeekCount
  };
}

/* =====================================================================
   4) 活跃日历热力图（53 周 × 7 天 / 年份切换）
   ===================================================================== */

export interface HeatmapCell {
  key: string;
  weekday: string;
  inRange: boolean;
  isToday: boolean;
  count: number;
  /** -1 表示范围外（占位格），0–4 为 5 级绿系色阶。 */
  level: -1 | 0 | 1 | 2 | 3 | 4;
  booksTouched: string[];
}

export interface HeatmapMonthMark {
  col: number;
  label: string;
}

export interface HeatmapMaxDay {
  key: string;
  count: number;
  weekday: string;
}

export interface HeatmapData {
  cells: HeatmapCell[];
  weekCount: number;
  monthMarks: HeatmapMonthMark[];
  activeDays: number;
  totalInRange: number;
  maxDay: HeatmapMaxDay | null;
  rangeStartKey: string;
  rangeEndKey: string;
}

function heatLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count === 2) return 2;
  if (count === 3) return 3;
  return HEATMAP_MAX_LEVEL;
}

function parseHeatmapYear(rangeMode: StatsHeatmapRange): number | null {
  if (rangeMode === "rolling12m") return null;
  if (!/^\d{4}$/.test(rangeMode)) return null;
  return Number(rangeMode);
}

/**
 * 热力图分桶：
 * - `rolling12m`：以当前周周一为终点回溯 52 周（含当前周共 53 列，范围从 52 周前的周一到今天）；
 * - 具体年份：当年 1 月 1 日至今天（当前年）或 12 月 31 日（历史年）；网格补齐所在周的周一至周日，范围外为占位格。
 */
export function buildHeatmap(
  byDay: ReadonlyMap<string, Excerpt[]>,
  today: Date,
  rangeMode: StatsHeatmapRange,
  books: readonly Book[] = []
): HeatmapData {
  const anchor = resolveToday(today);
  const currentWeekStart = startOfIsoWeek(anchor);
  const year = parseHeatmapYear(rangeMode);
  let rangeStart: Date;
  let rangeEnd: Date;
  if (year === null) {
    rangeEnd = anchor;
    rangeStart = addDays(currentWeekStart, -(HEATMAP_ROLLING_WEEKS - 1) * 7);
  } else {
    rangeStart = new Date(year, 0, 1);
    const yearEnd = year === anchor.getFullYear() ? anchor : new Date(year, 11, 31);
    rangeEnd = yearEnd.getTime() > anchor.getTime() ? anchor : yearEnd;
  }

  const bookNameByKey = new Map<string, string>();
  for (const book of books) {
    if (book.bookKey) bookNameByKey.set(book.bookKey, book.name);
  }

  const gridStart = startOfIsoWeek(rangeStart);
  const gridEnd = addDays(startOfIsoWeek(rangeEnd), 6);
  const rangeStartKey = formatDateKey(rangeStart);
  const rangeEndKey = formatDateKey(rangeEnd);
  const todayKey = formatDateKey(anchor);

  const cells: HeatmapCell[] = [];
  const monthMarks: HeatmapMonthMark[] = [];
  let activeDays = 0;
  let totalInRange = 0;
  let maxDay: HeatmapMaxDay | null = null;
  let colIndex = 0;
  let lastMonth = -1;

  for (let cursor = gridStart; cursor.getTime() <= gridEnd.getTime(); cursor = addDays(cursor, 1)) {
    const dayIdx = (cursor.getDay() + 6) % 7; // 0=Mon … 6=Sun
    if (dayIdx === 0 && cells.length > 0) colIndex += 1;
    const key = formatDateKey(cursor);
    const inRange = cursor.getTime() >= rangeStart.getTime() && cursor.getTime() <= rangeEnd.getTime();
    const list = inRange ? byDay.get(key) ?? [] : [];
    const count = list.length;

    if (inRange && count > 0) {
      activeDays += 1;
      totalInRange += count;
      if (!maxDay || count > maxDay.count) {
        maxDay = { key, count, weekday: statsWeekdayName(cursor.getDay()) };
      }
    }

    if (dayIdx === 0 && inRange && cursor.getMonth() !== lastMonth) {
      const lastMark = monthMarks[monthMarks.length - 1];
      if (!lastMark || colIndex - lastMark.col >= 3) {
        const label =
          year === null && cursor.getFullYear() < rangeEnd.getFullYear()
            ? statsMonthLabel(cursor.getMonth() + 1, cursor.getFullYear())
            : statsMonthLabel(cursor.getMonth() + 1);
        monthMarks.push({ col: colIndex, label });
        lastMonth = cursor.getMonth();
      }
    }

    const nameSet = new Set<string>();
    for (const excerpt of list) {
      const name = bookNameByKey.get(excerptBookKey(excerpt));
      if (name) nameSet.add(name);
    }

    cells.push({
      key,
      weekday: statsWeekdayName(cursor.getDay()),
      inRange,
      isToday: key === todayKey,
      count,
      level: inRange ? heatLevel(count) : -1,
      booksTouched: Array.from(nameSet)
    });
  }

  return {
    cells,
    weekCount: colIndex + 1,
    monthMarks,
    activeDays,
    totalInRange,
    maxDay,
    rangeStartKey,
    rangeEndKey
  };
}

/** 近 12 月窗口（当前周周一往前 52 周的周一 ~ 今天）内至少有 1 条有效摘抄的自然日数。 */
export function countRolling12mActiveDays(
  byDay: ReadonlyMap<string, Excerpt[]>,
  today: Date
): number {
  const anchor = resolveToday(today);
  const start = addDays(startOfIsoWeek(anchor), -(HEATMAP_ROLLING_WEEKS - 1) * 7);
  const startOrdinal = dayOrdinal(start);
  const endOrdinal = dayOrdinal(anchor);
  let count = 0;
  for (const [key, list] of byDay) {
    if (!list || list.length === 0) continue;
    const date = parseLocalDate(key);
    if (!date) continue;
    const ordinal = dayOrdinal(date);
    if (ordinal >= startOrdinal && ordinal <= endOrdinal) count += 1;
  }
  return count;
}

/** 热力图年份切换项：当前年、上一年，再加数据中出现过的更早有效年份（倒序）。 */
export function collectHeatmapYearOptions(
  excerpts: readonly Excerpt[],
  today: Date
): string[] {
  const anchor = resolveToday(today);
  const todayOrdinal = dayOrdinal(anchor);
  const years = new Set<string>([String(anchor.getFullYear()), String(anchor.getFullYear() - 1)]);
  for (const excerpt of excerpts) {
    const date = parseLocalDate(excerpt.created);
    if (!date || dayOrdinal(date) > todayOrdinal) continue;
    years.add(String(date.getFullYear()));
  }
  return Array.from(years).sort((a, b) => Number(b) - Number(a));
}

/* =====================================================================
   5) 书目元数据分布（状态 / 阅读年份 / 分类）
   ===================================================================== */

/** 归一化 Book.status：布尔旧值 true→读完 / false→在读，字符串去空白，空值归空串。 */
export function normalizeBookStatus(raw: unknown): string {
  if (typeof raw === "boolean") return raw ? "读完" : "在读";
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  return "";
}

export interface StatusDistributionItem {
  key: string;
  label: string;
  count: number;
  share: number;
  isStandard: boolean;
}

export interface StatusDistribution {
  items: StatusDistributionItem[];
  legacyBoolCount: number;
  readingCount: number;
  finishedCount: number;
  wantCount: number;
  pausedCount: number;
  unsetCount: number;
}

export function buildStatusDistribution(books: readonly Book[]): StatusDistribution {
  const counts = new Map<string, number>();
  let legacyBoolCount = 0;
  for (const book of books) {
    const raw = book.rawStatus !== undefined ? book.rawStatus : book.status;
    if (typeof raw === "boolean") legacyBoolCount += 1;
    const status = normalizeBookStatus(raw) || STATUS_UNSET_KEY;
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }

  const order: string[] = [...BOOK_STATUS_OPTIONS];
  for (const key of counts.keys()) {
    if (key !== STATUS_UNSET_KEY && !order.includes(key)) order.push(key);
  }
  const total = books.length;
  const shareOf = (count: number): number => (total > 0 ? Math.round((count / total) * 100) : 0);
  const items: StatusDistributionItem[] = order
    .filter((status) => (counts.get(status) ?? 0) > 0)
    .map((status) => {
      const count = counts.get(status) ?? 0;
      return {
        key: status,
        label: BOOK_STATUS_OPTIONS.includes(status) ? statusLabel(status) : status,
        count,
        share: shareOf(count),
        isStandard: BOOK_STATUS_OPTIONS.includes(status)
      };
    });
  const unsetCount = counts.get(STATUS_UNSET_KEY) ?? 0;
  if (unsetCount > 0) {
    items.push({
      key: STATUS_UNSET_KEY,
      label: t("center.books.statusUnset"),
      count: unsetCount,
      share: shareOf(unsetCount),
      isStandard: false
    });
  }

  return {
    items,
    legacyBoolCount,
    readingCount: counts.get("在读") ?? 0,
    finishedCount: counts.get("读完") ?? 0,
    wantCount: counts.get("想读") ?? 0,
    pausedCount: counts.get("搁置") ?? 0,
    unsetCount
  };
}

export interface YearDistributionItem {
  year: string;
  label: string;
  count: number;
  share: number;
  bookNames: string[];
  isUnset: boolean;
}

/** 阅读年份分布：复用 extractReadingYear，按年份倒序；空值 / 不可解析归入底部「未填年份」。 */
export function buildYearDistribution(books: readonly Book[]): YearDistributionItem[] {
  const byYear = new Map<string, Book[]>();
  const unsetBooks: Book[] = [];
  for (const book of books) {
    const year = extractReadingYear(book.start);
    if (!year) {
      unsetBooks.push(book);
      continue;
    }
    const list = byYear.get(year);
    if (list) list.push(book);
    else byYear.set(year, [book]);
  }
  const total = books.length;
  const shareOf = (count: number): number => (total > 0 ? Math.round((count / total) * 100) : 0);
  const items: YearDistributionItem[] = Array.from(byYear.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([year, list]) => ({
      year,
      label: t("center.stats.yearLabel", { year }),
      count: list.length,
      share: shareOf(list.length),
      bookNames: list.map((book) => book.name),
      isUnset: false
    }));
  if (unsetBooks.length > 0) {
    items.push({
      year: STATS_YEAR_UNSET_KEY,
      label: t("center.stats.yearUnset"),
      count: unsetBooks.length,
      share: shareOf(unsetBooks.length),
      bookNames: unsetBooks.map((book) => book.name),
      isUnset: true
    });
  }
  return items;
}

export interface CategoryDistributionItem {
  category: string;
  label: string;
  count: number;
  excerptCount: number;
  share: number;
  isUnset: boolean;
}

/** 书籍分类分布：非空分类按书目数降序（同数按名称），空值归「未分类」并置于底部。 */
export function buildCategoryDistribution(
  books: readonly Book[],
  excerpts: readonly Excerpt[]
): CategoryDistributionItem[] {
  const excerptCountByBook = new Map<string, number>();
  for (const excerpt of excerpts) {
    const key = excerptBookKey(excerpt);
    if (!key) continue;
    excerptCountByBook.set(key, (excerptCountByBook.get(key) ?? 0) + 1);
  }
  const relatedExcerptCount = (book: Book): number => {
    const actual = excerptCountByBook.get(String(book.bookKey ?? "").trim()) ?? 0;
    if (actual > 0) return actual;
    return typeof book.excerptCount === "number" && Number.isFinite(book.excerptCount)
      ? book.excerptCount
      : 0;
  };

  const map = new Map<string, { category: string; count: number; excerptCount: number }>();
  const unsetBooks: Book[] = [];
  for (const book of books) {
    const category = String(book.category ?? "").trim();
    if (!category) {
      unsetBooks.push(book);
      continue;
    }
    const entry = map.get(category) ?? { category, count: 0, excerptCount: 0 };
    entry.count += 1;
    entry.excerptCount += relatedExcerptCount(book);
    map.set(category, entry);
  }

  const total = books.length;
  const shareOf = (count: number): number => (total > 0 ? Math.round((count / total) * 100) : 0);
  const items: CategoryDistributionItem[] = Array.from(map.values())
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category, "zh-CN"))
    .map((entry) => ({
      category: entry.category,
      label: entry.category,
      count: entry.count,
      excerptCount: entry.excerptCount,
      share: shareOf(entry.count),
      isUnset: false
    }));
  if (unsetBooks.length > 0) {
    items.push({
      category: "",
      label: t("center.stats.categoryUnset"),
      count: unsetBooks.length,
      excerptCount: unsetBooks.reduce((sum, book) => sum + relatedExcerptCount(book), 0),
      share: shareOf(unsetBooks.length),
      isUnset: true
    });
  }
  return items;
}

/* =====================================================================
   6) 心情分布（5 默认 + 自定义 + 未设心情，复用 aggregateMoods 与 mood tokens）
   ===================================================================== */

export interface MoodDistributionRow {
  key: string;
  label: string;
  count: number;
  bookCount: number;
  share: number;
  isCustom: boolean;
  isUnset: boolean;
  /** 浅色主题色点 / 条形颜色（配置色 / 默认色 / 确定性自动色，安全 hex）。 */
  dotColor: string;
  /** 深色主题色点 / 条形颜色（安全 hex）。 */
  darkDotColor: string;
}

export function buildMoodDistribution(
  configuredMoods: readonly string[],
  excerpts: readonly Excerpt[],
  moodColors?: Readonly<Record<string, string>>
): MoodDistributionRow[] {
  const aggregation = aggregateMoods(configuredMoods, excerpts, moodColors);
  const total = excerpts.length;
  const rows: MoodDistributionRow[] = aggregation.items.map((item) => {
    const isCustom = !(DEFAULT_MOOD_NAMES as readonly string[]).includes(item.mood);
    return {
      key: item.mood,
      label: item.mood,
      count: item.count,
      bookCount: item.bookCount,
      share: item.share,
      isCustom,
      isUnset: false,
      dotColor: item.palette.light.dot,
      darkDotColor: item.palette.dark.dot
    };
  });
  if (aggregation.unset.count > 0) {
    rows.push({
      key: MOOD_UNSET_KEY,
      label: t("center.mood.unset"),
      count: aggregation.unset.count,
      bookCount: aggregation.unset.bookCount,
      share: total > 0 ? Math.round((aggregation.unset.count / total) * 100) : 0,
      isCustom: false,
      isUnset: true,
      dotColor: UNSET_MOOD_DOT_LIGHT,
      darkDotColor: UNSET_MOOD_DOT_DARK
    });
  }
  return rows;
}

/* =====================================================================
   7) 思考卡六步完成率 & AI 教练点评统计
   ===================================================================== */

export interface StatsExcerptNotes {
  thinking?: ThinkingCard | null;
  review?: CoachReview | null;
}

export interface ScoreBucket {
  label: string;
  min: number;
  max: number;
  count: number;
}

export interface ThinkingReviewStats {
  thinkingAnyCount: number;
  thinkingFullCount: number;
  thinkingPartialCount: number;
  thinkingRate: number;
  stepFilledCounts: Record<string, number>;
  reviewedCount: number;
  reviewRate: number;
  scoredCount: number;
  avgCoachScore: number | null;
  scoreBuckets: ScoreBucket[];
}

/**
 * 思考卡完成率主口径：至少填写 1 个费曼步骤即计入已开始思考；
 * 副口径区分六步全填与部分填写；平均星级仅统计 score > 0 的点评。
 */
export function computeThinkingReviewStats(
  excerpts: readonly Excerpt[],
  notesByPath?: ReadonlyMap<string, StatsExcerptNotes>
): ThinkingReviewStats {
  const stepFilledCounts: Record<string, number> = {};
  for (const field of THINKING_FIELDS) stepFilledCounts[field.key] = 0;
  const scoreBuckets: ScoreBucket[] = [
    { label: "4.5 – 5 ★", min: 4.5, max: 5, count: 0 },
    { label: "3.5 – 4 ★", min: 3.5, max: 4.49, count: 0 },
    { label: "2.5 – 3 ★", min: 2.5, max: 3.49, count: 0 },
    { label: "≤ 2 ★", min: 0.5, max: 2.49, count: 0 }
  ];

  let thinkingAnyCount = 0;
  let thinkingFullCount = 0;
  let reviewedCount = 0;
  let scoredCount = 0;
  let scoreSum = 0;

  for (const excerpt of excerpts) {
    const notes = notesByPath?.get(excerpt.path);
    const thinking = notes?.thinking ?? null;
    let filledSteps = 0;
    if (thinking) {
      for (const field of THINKING_FIELDS) {
        const value = thinking[field.key];
        if (typeof value === "string" && value.trim() !== "") {
          filledSteps += 1;
          stepFilledCounts[field.key] += 1;
        }
      }
    }
    if (filledSteps > 0) thinkingAnyCount += 1;
    if (filledSteps === THINKING_FIELDS.length) thinkingFullCount += 1;

    const review = notes?.review;
    if (review) {
      reviewedCount += 1;
      const score = Number(review.score);
      if (Number.isFinite(score) && score > 0) {
        scoredCount += 1;
        scoreSum += score;
        const bucket = scoreBuckets.find((item) => score >= item.min && score <= item.max);
        if (bucket) bucket.count += 1;
      }
    }
  }

  const total = excerpts.length;
  return {
    thinkingAnyCount,
    thinkingFullCount,
    thinkingPartialCount: thinkingAnyCount - thinkingFullCount,
    thinkingRate: total > 0 ? Math.round((thinkingAnyCount / total) * 100) : 0,
    stepFilledCounts,
    reviewedCount,
    reviewRate: total > 0 ? Math.round((reviewedCount / total) * 100) : 0,
    scoredCount,
    avgCoachScore: scoredCount > 0 ? Number((scoreSum / scoredCount).toFixed(1)) : null,
    scoreBuckets
  };
}

/* =====================================================================
   8) 高频标签 Top 8（复用 aggregateTags / sortTagStats）
   ===================================================================== */

export interface TopTagItem extends TagStatItem {
  /** 占全部摘抄的百分比（四舍五入整数）。 */
  share: number;
}

export interface TopTagsSummary {
  totalTagsCount: number;
  topTags: TopTagItem[];
}

export function buildTopTagsSummary(
  excerpts: readonly Excerpt[],
  limit = TOP_TAGS_LIMIT
): TopTagsSummary {
  const aggregation = aggregateTags(excerpts);
  const total = excerpts.length;
  const topTags = sortTagStats(aggregation.items, "count")
    .slice(0, Math.max(0, limit))
    .map((item) => ({
      ...item,
      share: total > 0 ? Math.round((item.count / total) * 100) : 0
    }));
  return { totalTagsCount: aggregation.items.length, topTags };
}

/* =====================================================================
   9) 组合结果（与 view / 原型字段一一对应）
   ===================================================================== */

export interface ReadingStatsInput {
  books: readonly Book[];
  excerpts: readonly Excerpt[];
  configuredMoods: readonly string[];
  moodColors?: Readonly<Record<string, string>>;
  today?: Date | string | null;
  weeklyRange?: StatsWeeklyRange;
  heatmapRange?: StatsHeatmapRange;
  notesByPath?: ReadonlyMap<string, StatsExcerptNotes>;
}

export interface ReadingStatsResult {
  todayKey: string;
  totalEx: number;
  totalBooks: number;
  missingDateCount: number;
  futureDateCount: number;
  abnormalDateCount: number;
  rolling12mActiveDays: number;
  currentStreak: number;
  longestStreak: number;
  weeklySeries: WeeklyBucket[];
  thisWeekCount: number;
  weekDelta: number;
  heatmap: HeatmapData;
  heatmapYears: string[];
  statusItems: StatusDistributionItem[];
  legacyBoolStatusCount: number;
  readingBooks: number;
  finishedBooks: number;
  wantBooks: number;
  pausedBooks: number;
  unsetStatusBooks: number;
  yearItems: YearDistributionItem[];
  categoryItems: CategoryDistributionItem[];
  moodRows: MoodDistributionRow[];
  thinkingAnyCount: number;
  thinkingFullCount: number;
  thinkingPartialCount: number;
  thinkingRate: number;
  stepFilledCounts: Record<string, number>;
  reviewedCount: number;
  reviewRate: number;
  scoredCount: number;
  avgCoachScore: number | null;
  scoreBuckets: ScoreBucket[];
  totalTagsCount: number;
  topTags: TopTagItem[];
}

export function computeReadingStats(input: ReadingStatsInput): ReadingStatsResult {
  const anchor = resolveToday(input.today);
  const weeklyRange = input.weeklyRange ?? DEFAULT_STATS_WEEKLY_RANGE;
  const heatmapYears = collectHeatmapYearOptions(input.excerpts, anchor);
  const requestedHeatmapRange = input.heatmapRange ?? DEFAULT_STATS_HEATMAP_RANGE;
  const heatmapRange: StatsHeatmapRange =
    requestedHeatmapRange === "rolling12m" || heatmapYears.includes(requestedHeatmapRange)
      ? requestedHeatmapRange
      : DEFAULT_STATS_HEATMAP_RANGE;

  const classification = classifyExcerptDates(input.excerpts, anchor);
  const streaks = computeStreaks(classification.byDay, anchor);
  const weeklySeries = buildWeeklySeries(classification.byDay, anchor, weeklyRange);
  const weekActivity = computeWeekActivity(classification.byDay, anchor);
  const heatmap = buildHeatmap(classification.byDay, anchor, heatmapRange, input.books);
  const status = buildStatusDistribution(input.books);
  const thinking = computeThinkingReviewStats(input.excerpts, input.notesByPath);
  const tags = buildTopTagsSummary(input.excerpts);

  return {
    todayKey: formatDateKey(anchor),
    totalEx: input.excerpts.length,
    totalBooks: input.books.length,
    missingDateCount: classification.missingDateCount,
    futureDateCount: classification.futureDateCount,
    abnormalDateCount: classification.abnormalDateCount,
    rolling12mActiveDays: countRolling12mActiveDays(classification.byDay, anchor),
    currentStreak: streaks.currentStreak,
    longestStreak: streaks.longestStreak,
    weeklySeries,
    thisWeekCount: weekActivity.thisWeekCount,
    weekDelta: weekActivity.weekDelta,
    heatmap,
    heatmapYears,
    statusItems: status.items,
    legacyBoolStatusCount: status.legacyBoolCount,
    readingBooks: status.readingCount,
    finishedBooks: status.finishedCount,
    wantBooks: status.wantCount,
    pausedBooks: status.pausedCount,
    unsetStatusBooks: status.unsetCount,
    yearItems: buildYearDistribution(input.books),
    categoryItems: buildCategoryDistribution(input.books, input.excerpts),
    moodRows: buildMoodDistribution(input.configuredMoods, input.excerpts, input.moodColors),
    thinkingAnyCount: thinking.thinkingAnyCount,
    thinkingFullCount: thinking.thinkingFullCount,
    thinkingPartialCount: thinking.thinkingPartialCount,
    thinkingRate: thinking.thinkingRate,
    stepFilledCounts: thinking.stepFilledCounts,
    reviewedCount: thinking.reviewedCount,
    reviewRate: thinking.reviewRate,
    scoredCount: thinking.scoredCount,
    avgCoachScore: thinking.avgCoachScore,
    scoreBuckets: thinking.scoreBuckets,
    totalTagsCount: tags.totalTagsCount,
    topTags: tags.topTags
  };
}
