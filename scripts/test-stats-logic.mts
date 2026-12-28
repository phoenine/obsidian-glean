/**
 * P2 读书统计纯逻辑测试：日期解析与异常分流、自然周趋势（空周 / 范围切换）、
 * 活跃日历热力图（53 周 / 年份切换 / 色阶）、活跃天数与当前 / 最长连续天数、
 * 书目状态 / 年份 / 分类分布、心情分布、思考卡六步与 AI 教练点评统计、
 * 高频标签 Top 8、空库 / 稀疏态防 NaN 与顶部 Tab 状态。
 * 通过 scripts/test-stats-logic.mjs 用 esbuild 打包后运行。
 */
import {
  addDays,
  buildCategoryDistribution,
  buildHeatmap,
  buildMoodDistribution,
  buildStatusDistribution,
  buildTopTagsSummary,
  buildWeeklySeries,
  buildYearDistribution,
  classifyExcerptDates,
  collectHeatmapYearOptions,
  computeReadingStats,
  computeStreaks,
  computeThinkingReviewStats,
  computeWeekActivity,
  countRolling12mActiveDays,
  DEFAULT_STATS_HEATMAP_RANGE,
  DEFAULT_STATS_WEEKLY_RANGE,
  formatDateKey,
  formatShortDate,
  normalizeBookStatus,
  parseLocalDate,
  resolveToday,
  startOfIsoWeek,
  type ReadingStatsResult
} from "../src/utils/stats-logic.ts";
import { activeTopTab } from "../src/utils/view-logic.ts";
import { THINKING_FIELDS, type ThinkingCard } from "../src/utils/thinking-card.ts";
import type { CoachReview } from "../src/utils/coach-review.ts";
import type { Book, Excerpt } from "../src/types.ts";

let failures = 0;

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

function book(partial: Partial<Book> & Pick<Book, "name">): Book {
  return {
    file: null as unknown as Book["file"],
    path: `Books/《${partial.name}》.md`,
    bookKey: partial.name,
    author: [],
    source: [],
    excerptCount: 0,
    ...partial
  };
}

function excerpt(partial: Partial<Excerpt> & Pick<Excerpt, "path">): Excerpt {
  return {
    file: null as unknown as Excerpt["file"],
    ...partial
  };
}

function allNumbersFinite(value: unknown, path = "root"): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? null : `${path}=${String(value)}`;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const bad = allNumbersFinite(value[i], `${path}[${i}]`);
      if (bad) return bad;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const bad = allNumbersFinite(nested, `${path}.${key}`);
      if (bad) return bad;
    }
  }
  return null;
}

const fullThinking = (overrides: Partial<ThinkingCard> = {}): ThinkingCard => ({
  topic: "主题",
  initial: "初理解",
  kid: "讲给孩子",
  gap: "知识缺口",
  analogy: "类比",
  final: "最终解释",
  ...overrides
});

const emptyThinking = (): ThinkingCard => ({
  topic: "",
  initial: "",
  kid: "",
  gap: "",
  analogy: "",
  final: ""
});

const review = (score: number): CoachReview => ({
  score,
  praise: "亮点",
  gaps: "",
  questions: []
});

const TODAY = "2026/12/24";

console.log("本地日期解析与自然周工具");
const parsed = parseLocalDate("2026/12/24");
check("解析 YYYY/MM/DD", parsed !== null && parsed.getFullYear() === 2026 && parsed.getMonth() === 11 && parsed.getDate() === 24);
const parsedDash = parseLocalDate(" 2026-1-2 ");
check("解析 YYYY-M-D 并去空白", parsedDash !== null && parsedDash.getMonth() === 0 && parsedDash.getDate() === 2);
const parsedTrailing = parseLocalDate("2026/12/23T10:20:30");
check("允许日期后跟随时间", parsedTrailing !== null && parsedTrailing.getDate() === 23);
check("非法日历日期返回 null", parseLocalDate("2026/02/30") === null && parseLocalDate("2025/02/29") === null);
check("月份 / 日期越界返回 null", parseLocalDate("2026/13/01") === null && parseLocalDate("2026/04/31") === null);
check("空值 / 非字符串 / 文本返回 null", parseLocalDate("") === null && parseLocalDate(undefined) === null && parseLocalDate(123) === null && parseLocalDate("not-a-date") === null);
check("formatDateKey 补零", formatDateKey(new Date(2026, 0, 5)) === "2026/01/05");
check("formatShortDate 补零", formatShortDate(new Date(2026, 0, 5)) === "01/05");
check("addDays 跨月跨年", formatDateKey(addDays(new Date(2026, 11, 31), 1)) === "2027/01/01" && formatDateKey(addDays(new Date(2026, 2, 1), -1)) === "2026/02/28");
check("startOfIsoWeek 周一起点", formatDateKey(startOfIsoWeek(new Date(2026, 11, 24))) === "2026/12/21");
check("startOfIsoWeek 周日归到上周一", formatDateKey(startOfIsoWeek(new Date(2026, 11, 20))) === "2026/12/14");
check("resolveToday 支持固定字符串与 Date", formatDateKey(resolveToday(TODAY)) === TODAY && formatDateKey(resolveToday(new Date(2026, 11, 24, 15, 30))) === TODAY);

console.log("摘抄日期异常分流（缺失 / 不可解析 / 未来日期）");
const todayDate = resolveToday(TODAY);
const mixedExcerpts: Excerpt[] = [
  excerpt({ path: "e1.md", created: "2026/12/24", bookKey: "A", mood: "冷静", tags: ["# 觉醒"] }),
  excerpt({ path: "e2.md", created: "2026/12/22", bookKey: "A", mood: "成长", tags: ["觉醒"] }),
  excerpt({ path: "e3.md", created: "2026/12/22", bookKey: "B", mood: "顿悟", tags: ["行动"] }),
  excerpt({ path: "e4.md", created: "2026/12/21", bookKey: "B", mood: "", tags: [] }),
  excerpt({ path: "e5.md", created: "2026/12/20", bookKey: "A" }),
  excerpt({ path: "e6.md", created: "2027/01/15", bookKey: "A", mood: "警醒", tags: ["觉醒"] }),
  excerpt({ path: "e7.md", created: "", bookKey: "B", mood: "治愈", tags: ["治愈"] }),
  excerpt({ path: "e8.md", created: "坏日期", bookKey: "B", tags: ["行动"] }),
  excerpt({ path: "e9.md", created: "2026/02/30", bookKey: "A" })
];
const classification = classifyExcerptDates(mixedExcerpts, todayDate);
check("有效日期条数", classification.validTimed.length === 5);
check("缺失 / 不可解析 3 条", classification.missingDateCount === 3, `got ${classification.missingDateCount}`);
check("未来日期 1 条", classification.futureDateCount === 1);
check("异常日期合计 4 条", classification.abnormalDateCount === 4);
check("未来日期不进入时间桶", !classification.byDay.has("2027/01/15"));
check("缺失日期不进入时间桶", !classification.byDay.has(""));
check("按日期分桶条数", classification.byDay.get("2026/12/22")?.length === 2 && classification.byDay.get("2026/12/24")?.length === 1);

console.log("当前连续 / 最长连续天数（今日宽容）");
const byDayOf = (dates: string[]): Map<string, Excerpt[]> => {
  const map = new Map<string, Excerpt[]>();
  dates.forEach((date, index) => {
    const list = map.get(date) ?? [];
    list.push(excerpt({ path: `d${index}.md`, created: date, bookKey: "A" }));
    map.set(date, list);
  });
  return map;
};
const streakToday = computeStreaks(byDayOf(["2026/12/22", "2026/12/23", "2026/12/24"]), todayDate);
check("今日有摘抄从今日回溯", streakToday.currentStreak === 3 && streakToday.longestStreak === 3);
const streakYesterday = computeStreaks(byDayOf(["2026/12/22", "2026/12/23"]), todayDate);
check("今日暂无但昨日有 → 从昨日回溯宽容保留", streakYesterday.currentStreak === 2 && streakYesterday.longestStreak === 2);
const streakBroken = computeStreaks(byDayOf(["2026/12/20", "2026/12/21", "2026/12/22"]), todayDate);
check("今日与昨日都无摘抄 → 当前连续为 0，最长保留历史值", streakBroken.currentStreak === 0 && streakBroken.longestStreak === 3);
const streakLongest = computeStreaks(byDayOf(["2026/12/01", "2026/12/02", "2026/12/03", "2026/12/04", "2026/12/23"]), todayDate);
check("最长连续来自全部有效历史日期", streakLongest.currentStreak === 1 && streakLongest.longestStreak === 4);
const streakMonthBoundary = computeStreaks(byDayOf(["2026/11/30", "2026/12/01", "2026/12/02"]), resolveToday("2026/12/02"));
check("跨月连续正确", streakMonthBoundary.currentStreak === 3 && streakMonthBoundary.longestStreak === 3);
const streakEmpty = computeStreaks(new Map(), todayDate);
check("无任何有效日期 → 0 / 0", streakEmpty.currentStreak === 0 && streakEmpty.longestStreak === 0);

console.log("自然周趋势（周一至周日、空周补 0、范围切换）");
const weekByDay = byDayOf(["2026/12/22", "2026/12/24", "2026/12/20", "2025/12/30"]);
const weeks3m = buildWeeklySeries(weekByDay, todayDate, "3m");
const weeks1m = buildWeeklySeries(weekByDay, todayDate, "1m");
check("默认近一月 4 桶（含本周）", weeks1m.length === 4 && DEFAULT_STATS_WEEKLY_RANGE === "1m");
check("近三月 13 桶（含本周）", weeks3m.length === 13);
check("近一月首周为本週一往前 3 周（11/30）", weeks1m[0].key === "2026/11/30");
check("近三月首周为本週一往前 12 周（09/28）", weeks3m[0].key === "2026/09/28");
const weeksYear = buildWeeklySeries(weekByDay, todayDate, "year");
check("今年覆盖 2026/01/01 所在周至本周（52 桶）", weeksYear.length === 52, `got ${weeksYear.length}`);
check("今年首周从 2025/12/29（周一）开始", weeksYear[0].key === "2025/12/29" && weeksYear[0].label === "12/29");
check("今年模式包含跨年首周摘抄", weeksYear[0].count === 1);
check("首周日期区间文本", weeksYear[0].rangeText === "12/29 – 01/04");
const currentWeek = weeks1m[weeks1m.length - 1];
check("当前周键为本週一且高亮「本周」", currentWeek.key === "2026/12/21" && currentWeek.label === "本周" && currentWeek.isCurrent === true);
check("仅当前周标记 isCurrent", weeks1m.filter((week) => week.isCurrent).length === 1);
check("本周聚合周二与周四摘抄", currentWeek.count === 2 && currentWeek.excerpts.length === 2);
check("本周涉及书目去重", currentWeek.bookKeys.join(",") === "A");
const prevWeek = weeks1m[weeks1m.length - 2];
check("周日归入上周（12/14 – 12/20）", prevWeek.key === "2026/12/14" && prevWeek.count === 1 && prevWeek.rangeText === "12/14 – 12/20");
check("空周保留并计数 0", weeks1m.filter((week) => week.count === 0).length === 2 && weeks3m.filter((week) => week.count === 0).length === 11);
const sparseWeek = buildWeeklySeries(new Map(), todayDate, "1m");
check("空数据也保留 4 个 0 周", sparseWeek.length === 4 && sparseWeek.every((week) => week.count === 0));
check("所有桶起止为周一至周日", weeks1m.every((week) => week.start.getDay() === 1 && week.end.getDay() === 0 && (week.end.getTime() - week.start.getTime()) === 6 * 86400000));

console.log("活跃日历热力图（53 周 / 年份 / 5 级色阶 / 峰值 / 月份标记）");
const heatBooks: Book[] = [
  book({ name: "认知觉醒", bookKey: "A" }),
  book({ name: "系统之美", bookKey: "B" })
];
const heatExcerpts: Excerpt[] = [
  ...Array.from({ length: 4 }, (_, index) => excerpt({ path: `p${index}.md`, created: "2026/12/22", bookKey: index % 2 === 0 ? "A" : "B" })),
  excerpt({ path: "p4.md", created: "2026/12/21", bookKey: "A" }),
  excerpt({ path: "p5.md", created: "2026/12/21", bookKey: "B" }),
  excerpt({ path: "p6.md", created: "2026/12/19", bookKey: "B" }),
  excerpt({ path: "p6b.md", created: "2026/12/18", bookKey: "A" }),
  excerpt({ path: "p6c.md", created: "2026/12/18", bookKey: "A" }),
  excerpt({ path: "p6d.md", created: "2026/12/18", bookKey: "B" }),
  excerpt({ path: "p7.md", created: "2025/12/30", bookKey: "A" }),
  excerpt({ path: "p8.md", created: "2026/12/24", bookKey: "unknown-key" })
];
const heatClass = classifyExcerptDates(heatExcerpts, todayDate);
const rolling = buildHeatmap(heatClass.byDay, todayDate, DEFAULT_STATS_HEATMAP_RANGE, heatBooks);
check("近 12 月 53 周 × 7 天 = 371 格", rolling.cells.length === 371 && rolling.weekCount === 53);
check("范围起点为 52 周前周一、终点为今天", rolling.rangeStartKey === "2025/12/22" && rolling.rangeEndKey === "2026/12/24");
check("首格为周一、末格为周日占位", rolling.cells[0].key === "2025/12/22" && rolling.cells[0].weekday === "周一" && rolling.cells[0].inRange === true && rolling.cells[370].key === "2026/12/27" && rolling.cells[370].inRange === false && rolling.cells[370].level === -1);
check("范围外未来日不计数", rolling.cells.filter((cell) => !cell.inRange).length === 3 && rolling.cells.filter((cell) => !cell.inRange).every((cell) => cell.count === 0));
check("范围外占位格零摘抄", rolling.cells.filter((cell) => !cell.inRange).every((cell) => cell.level === -1));
const byKey = new Map(rolling.cells.map((cell) => [cell.key, cell]));
check("0 条为第 0 级", byKey.get("2026/12/23")?.count === 0 && byKey.get("2026/12/23")?.level === 0);
check("1 条为第 1 级", byKey.get("2026/12/19")?.level === 1);
check("2 条为第 2 级", byKey.get("2026/12/21")?.level === 2);
check("3 条为第 3 级", byKey.get("2026/12/18")?.count === 3 && byKey.get("2026/12/18")?.level === 3);
check("4+ 条统一为第 4 级", byKey.get("2026/12/22")?.count === 4 && byKey.get("2026/12/22")?.level === 4);
check("今日标记", byKey.get("2026/12/24")?.isToday === true && rolling.cells.filter((cell) => cell.isToday).length === 1);
check("峰值日摘要", rolling.maxDay?.key === "2026/12/22" && rolling.maxDay?.weekday === "周二" && rolling.maxDay?.count === 4);
check("峰值日涉及书目去重且映射书名", byKey.get("2026/12/22")?.booksTouched.slice().sort().join(",") === "系统之美,认知觉醒");
check("未知 bookKey 不产生书名", byKey.get("2026/12/24")?.booksTouched.length === 0);
check("活跃天数与范围内总条数", rolling.activeDays === 6 && rolling.totalInRange === 12, `active=${rolling.activeDays} total=${rolling.totalInRange}`);
check("月份标记含跨年标签", rolling.monthMarks.some((mark) => mark.label === "25/12月"));
check("月份标记不重叠（相邻 ≥3 列）", rolling.monthMarks.every((mark, index) => index === 0 || mark.col - rolling.monthMarks[index - 1].col >= 3));
check("近 12 月活跃天数与 KPI 函数一致", countRolling12mActiveDays(heatClass.byDay, todayDate) === rolling.activeDays);

const heat2026 = buildHeatmap(heatClass.byDay, todayDate, "2026", heatBooks);
const inRange2026 = heat2026.cells.filter((cell) => cell.inRange);
check("2026 年份范围起止 1/1 ~ 今天", heat2026.rangeStartKey === "2026/01/01" && heat2026.rangeEndKey === "2026/12/24" && inRange2026[0].key === "2026/01/01" && inRange2026[inRange2026.length - 1].key === "2026/12/24");
check("2026 年份网格为整周", heat2026.cells.length % 7 === 0 && heat2026.weekCount === heat2026.cells.length / 7);
check("2026 年份不包含 2025 摘抄", inRange2026.every((cell) => !cell.key.startsWith("2025/")) && !inRange2026.some((cell) => cell.key === "2025/12/30"));
check("2026 年份活跃日与合计", heat2026.activeDays === 5 && heat2026.totalInRange === 11);

const heat2025 = buildHeatmap(heatClass.byDay, todayDate, "2025", heatBooks);
const inRange2025 = heat2025.cells.filter((cell) => cell.inRange);
check("2025 历史年份覆盖全年", heat2025.rangeStartKey === "2025/01/01" && heat2025.rangeEndKey === "2025/12/31" && inRange2025.length === 365);
check("2025 历史年份统计正确", heat2025.activeDays === 1 && heat2025.totalInRange === 1 && heat2025.maxDay?.key === "2025/12/30");
check("年份切换选项含当前年、上一年与数据旧年份", collectHeatmapYearOptions([
  ...heatExcerpts,
  excerpt({ path: "old.md", created: "2024/05/01" }),
  excerpt({ path: "future.md", created: "2028/01/01" })
], todayDate).join(",") === "2026,2025,2024");
check("无数据年份选项仍含当前年与上一年", collectHeatmapYearOptions([], todayDate).join(",") === "2026,2025");

console.log("书目状态归一化与分布");
check("布尔 true → 读完", normalizeBookStatus(true) === "读完");
check("布尔 false → 在读", normalizeBookStatus(false) === "在读");
check("字符串状态去空白", normalizeBookStatus("  在读 ") === "在读");
check("空值归空串", normalizeBookStatus(undefined) === "" && normalizeBookStatus(null) === "" && normalizeBookStatus("  ") === "");
const statusBooks: Book[] = [
  book({ name: "书1", status: "在读" }),
  book({ name: "书2", status: "在读", rawStatus: false }),
  book({ name: "书3", status: "读完", rawStatus: true }),
  book({ name: "书4", status: "想读" }),
  book({ name: "书5", status: "搁置" }),
  book({ name: "书6", status: "重读", rawStatus: "重读" }),
  book({ name: "书7", status: undefined, rawStatus: undefined }),
  book({ name: "书8", status: "  ", rawStatus: "  " })
];
const statusDist = buildStatusDistribution(statusBooks);
check("旧版布尔状态计数 2 本", statusDist.legacyBoolCount === 2, `got ${statusDist.legacyBoolCount}`);
check("标准状态顺序且含自定义与未设状态", statusDist.items.map((item) => `${item.label}:${item.count}`).join(",") === "在读:2,读完:1,想读:1,搁置:1,重读:1,未设状态:2");
check("各项占比四舍五入", statusDist.items.every((item) => item.share === Math.round((item.count / 8) * 100)));
check("标准状态与自定义 / 未设状态标记", statusDist.items.filter((item) => item.isStandard).length === 4 && statusDist.items.filter((item) => item.label === "未设状态").length === 1);
const unsetStatusItem = statusDist.items[statusDist.items.length - 1];
check("未设状态键与标签", unsetStatusItem.key === "__unset__" && unsetStatusItem.label === "未设状态" && unsetStatusItem.isStandard === false);
check("状态计数摘要", statusDist.readingCount === 2 && statusDist.finishedCount === 1 && statusDist.wantCount === 1 && statusDist.pausedCount === 1 && statusDist.unsetCount === 2);
const emptyStatus = buildStatusDistribution([]);
check("空书目状态分布无 NaN", emptyStatus.items.length === 0 && emptyStatus.legacyBoolCount === 0);

console.log("阅读年份与分类分布");
const yearBooks: Book[] = [
  book({ name: "甲", start: "2026/05/22", category: "自我管理" }),
  book({ name: "乙", start: "2026-01-02", category: "自我管理" }),
  book({ name: "丙", start: "2024-08-13", category: "写作表达" }),
  book({ name: "丁", start: "abc", category: " " }),
  book({ name: "戊", start: undefined, category: undefined })
];
const years = buildYearDistribution(yearBooks);
check("年份倒序且未填年份置底", years.map((item) => `${item.label}:${item.count}`).join(",") === "2026 年:2,2024 年:1,未填年份:2");
check("年份占比与书名列表", years[0].share === 40 && years[0].bookNames.join(",") === "甲,乙" && years[2].isUnset === true && years[2].bookNames.join(",") === "丁,戊");
check("空书目年份为空数组", buildYearDistribution([]).length === 0);
const catExcerpts: Excerpt[] = [
  excerpt({ path: "c1.md", bookKey: "甲" }),
  excerpt({ path: "c2.md", bookKey: "甲" }),
  excerpt({ path: "c3.md", bookKey: "乙" }),
  excerpt({ path: "c4.md", bookKey: "丙" }),
  excerpt({ path: "c5.md", bookKey: "丁" })
];
const categories = buildCategoryDistribution(yearBooks, catExcerpts);
check("分类按书目数降序、未分类置底", categories.map((item) => `${item.label}:${item.count}`).join(",") === "自我管理:2,写作表达:1,未分类:2");
check("分类关联摘抄数（含未分类累计）", categories[0].excerptCount === 3 && categories[1].excerptCount === 1 && categories[2].excerptCount === 1);
check("分类占比", categories.every((item) => item.share === Math.round((item.count / 5) * 100)));
check("未分类标记与空分类字段", categories[2].isUnset === true && categories[2].category === "");
const fallbackCat = buildCategoryDistribution([book({ name: "无摘抄书", category: "其他", excerptCount: 3 })], []);
check("无摘抄记录时回退 Book.excerptCount", fallbackCat[0].excerptCount === 3);
check("空书目分类为空数组", buildCategoryDistribution([], []).length === 0);
const tieCategories = buildCategoryDistribution([
  book({ name: "a", category: "B类" }),
  book({ name: "b", category: "A类" })
], []);
check("同数量分类按名称排序", tieCategories.map((item) => item.label).join(",") === "A类,B类");

console.log("心情分布（默认 5 种 + 自定义 + 未设心情）");
const configuredMoods = ["冷静", "警醒", "成长", "认知", "治愈"];
const moodExcerpts: Excerpt[] = [
  excerpt({ path: "m1.md", mood: "冷静", bookKey: "A" }),
  excerpt({ path: "m2.md", mood: "冷静", bookKey: "B" }),
  excerpt({ path: "m3.md", mood: "成长", bookKey: "A" }),
  excerpt({ path: "m4.md", mood: "顿悟", bookKey: "A" }),
  excerpt({ path: "m5.md", mood: "", bookKey: "A" }),
  excerpt({ path: "m6.md", mood: "  ", bookKey: "B" })
];
const moodRows = buildMoodDistribution(configuredMoods, moodExcerpts);
check("默认 5 种心情始终展示", moodRows.slice(0, 5).map((row) => row.label).join(",") === "冷静,警醒,成长,认知,治愈");
check(
  "自定义心情追加并使用确定性自动色点（非统一紫色 custom-dot）",
  moodRows[5].label === "顿悟"
    && moodRows[5].isCustom === true
    && /^#[0-9a-f]{6}$/.test(moodRows[5].dotColor)
    && moodRows[5].dotColor !== "#9b62cc"
    && /^#[0-9a-f]{6}$/.test(moodRows[5].darkDotColor)
    && moodRows[5].count === 1
);
check(
  "默认心情使用定稿方案 A 色点（浅色 #3e84e6 / 深色 #74b0fc）",
  moodRows[0].dotColor === "#3e84e6"
    && moodRows[0].darkDotColor === "#74b0fc"
    && moodRows[0].count === 2
    && moodRows[0].share === 33
    && moodRows[0].bookCount === 2
);
check("零计数默认心情保留", moodRows[1].count === 0 && moodRows[1].share === 0);
check(
  "未设心情置底并沿用 unset 色点（浅色 #aab6ac / 深色 #657467）",
  moodRows[6].key === "__unset__"
    && moodRows[6].isUnset === true
    && moodRows[6].count === 2
    && moodRows[6].share === 33
    && moodRows[6].dotColor === "#aab6ac"
    && moodRows[6].darkDotColor === "#657467"
);
check("空数据心情 5 行零占比且无未设行", (() => {
  const rows = buildMoodDistribution(configuredMoods, []);
  return rows.length === 5 && rows.every((row) => row.count === 0 && row.share === 0);
})());

console.log("思考卡六步完成率与 AI 教练点评统计");
const thinkingExcerpts: Excerpt[] = [
  excerpt({ path: "t1.md" }),
  excerpt({ path: "t2.md" }),
  excerpt({ path: "t3.md" }),
  excerpt({ path: "t4.md" }),
  excerpt({ path: "t5.md" }),
  excerpt({ path: "t6.md" })
];
const notesMap = new Map<string, { thinking?: ThinkingCard | null; review?: CoachReview | null }>([
  ["t1.md", { thinking: fullThinking(), review: review(5) }],
  ["t2.md", { thinking: fullThinking({ kid: "", gap: "", analogy: "", final: "" }), review: review(4.5) }],
  ["t3.md", { thinking: emptyThinking(), review: review(0) }],
  ["t5.md", { thinking: fullThinking({ initial: "", kid: "", gap: "", analogy: "", final: "" }), review: null }],
  ["t6.md", { thinking: null, review: review(2.5) }]
]);
const trStats = computeThinkingReviewStats(thinkingExcerpts, notesMap);
check("至少填 1 步计入已开始思考（3 / 6）", trStats.thinkingAnyCount === 3 && trStats.thinkingRate === 50);
check("六步全填 1 条、部分填写 2 条", trStats.thinkingFullCount === 1 && trStats.thinkingPartialCount === 2);
check("六步各自填写率计数", trStats.stepFilledCounts.topic === 3 && trStats.stepFilledCounts.initial === 2 && trStats.stepFilledCounts.kid === 1 && trStats.stepFilledCounts.gap === 1 && trStats.stepFilledCounts.analogy === 1 && trStats.stepFilledCounts.final === 1);
check("六步字段顺序与标签沿用 THINKING_FIELDS", THINKING_FIELDS.map((field) => field.label).join(",") === "主题,初理解,讲给孩子,知识缺口,类比,最终解释");
check("点评条数与占比", trStats.reviewedCount === 4 && trStats.reviewRate === 67);
check("平均星级仅统计 score > 0 的点评", trStats.scoredCount === 3 && trStats.avgCoachScore === 4);
check("评分分档 4.5–5 / 3.5–4 / 2.5–3 / ≤2", trStats.scoreBuckets.map((bucket) => bucket.count).join(",") === "2,0,1,0");
const boundaryStats = computeThinkingReviewStats(
  [4.5, 4.4, 3.5, 3.49, 2.5, 2.49, 2, 0.5, 0, -1].map((score, index) =>
    excerpt({ path: `b${index}.md` })
  ),
  new Map([4.5, 4.4, 3.5, 3.49, 2.5, 2.49, 2, 0.5, 0, -1].map((score, index) => [
    `b${index}.md`,
    { thinking: emptyThinking(), review: review(score) }
  ]))
);
check("分档边界归属", boundaryStats.scoreBuckets.map((bucket) => bucket.count).join(",") === "1,2,2,3");
check("0 / 负分点评计入点评条数但不进平均与分档", boundaryStats.reviewedCount === 10 && boundaryStats.scoredCount === 8 && boundaryStats.avgCoachScore === 2.9);
const noReviewStats = computeThinkingReviewStats([excerpt({ path: "n1.md" })], new Map());
check("无点评时均分为 null 且无 NaN", noReviewStats.reviewedCount === 0 && noReviewStats.reviewRate === 0 && noReviewStats.avgCoachScore === null && noReviewStats.scoreBuckets.every((bucket) => bucket.count === 0));
const emptyTR = computeThinkingReviewStats([], undefined);
check("空摘抄思考与点评统计为 0", emptyTR.thinkingRate === 0 && emptyTR.reviewRate === 0 && emptyTR.avgCoachScore === null);

console.log("高频标签 Top 8 摘要");
const tagExcerpts: Excerpt[] = [
  excerpt({ path: "g1.md", bookKey: "A", tags: ["# 觉醒", "觉醒", "行动"] }),
  excerpt({ path: "g2.md", bookKey: "A", tags: ["觉醒", "认知"] }),
  excerpt({ path: "g3.md", bookKey: "B", tags: ["觉醒"] }),
  ...["边界感", "精力管理", "育儿", "写作", "系统", "反馈", "提问", "记忆"].map((tag, index) =>
    excerpt({ path: `g${index + 4}.md`, bookKey: index % 2 === 0 ? "A" : "B", tags: [tag] })
  ),
  excerpt({ path: "g20.md", bookKey: "B", tags: [] })
];
const tagSummary = buildTopTagsSummary(tagExcerpts);
check("仅展示 Top 8", tagSummary.topTags.length === 8);
check("全部标签数（归一化去 # 去重）", tagSummary.totalTagsCount === 11, `got ${tagSummary.totalTagsCount}`);
check("Top 标签无 # 前缀且按频次降序", tagSummary.topTags[0].tag === "觉醒" && tagSummary.topTags[0].count === 3 && tagSummary.topTags.every((item) => !item.tag.startsWith("#")));
check("Top 标签占比四舍五入", tagSummary.topTags[0].share === Math.round((3 / tagExcerpts.length) * 100));
check("同频标签按跨书数 / 名称稳定排序", tagSummary.topTags.slice(1).every((item, index, list) => index === 0 || list[index - 1].count > item.count || (list[index - 1].count === item.count && list[index - 1].bookCount >= item.bookCount)));
const fewerTags = buildTopTagsSummary(tagExcerpts, 2);
check("limit 可截断且总标签数不变", fewerTags.topTags.length === 2 && fewerTags.totalTagsCount === 11);
const noTags = buildTopTagsSummary([excerpt({ path: "nt.md", tags: [] })]);
check("无标签返回空摘要", noTags.totalTagsCount === 0 && noTags.topTags.length === 0);

console.log("组合统计：异常日期排除与统计口径隔离");
const combinedBooks: Book[] = [
  book({ name: "认知觉醒", bookKey: "A", start: "2026/05/22", category: "自我管理", status: "在读" }),
  book({ name: "系统之美", bookKey: "B", start: "2024-03-01", category: "系统", status: "读完" }),
  book({ name: "无分类书", bookKey: "C", start: "", status: "读完", rawStatus: true })
];
const combinedExcerpts: Excerpt[] = [
  excerpt({ path: "x1.md", created: "2026/12/24", bookKey: "A", mood: "冷静", tags: ["觉醒"] }),
  excerpt({ path: "x2.md", created: "2026/12/23", bookKey: "A", mood: "成长", tags: ["行动"] }),
  excerpt({ path: "x3.md", created: "2026/12/22", bookKey: "B", mood: "顿悟", tags: ["觉醒"] }),
  excerpt({ path: "x4.md", created: "2026/12/22", bookKey: "B", mood: "顿悟", tags: ["觉醒", "系统"] }),
  excerpt({ path: "x5.md", created: "2026/11/01", bookKey: "C", mood: "", tags: [] }),
  excerpt({ path: "x6.md", created: "2026/10/01", bookKey: "C" }),
  excerpt({ path: "x7.md", created: "2027/02/01", bookKey: "A", mood: "警醒", tags: ["未来"] }),
  excerpt({ path: "x8.md", created: "", bookKey: "A", mood: "治愈", tags: ["无日期"] }),
  excerpt({ path: "x9.md", created: "bad", bookKey: "B", mood: "治愈", tags: [] })
];
const combinedNotes = new Map<string, { thinking?: ThinkingCard | null; review?: CoachReview | null }>([
  ["x1.md", { thinking: fullThinking(), review: review(5) }],
  ["x7.md", { thinking: null, review: review(4) }],
  ["x8.md", { thinking: null, review: review(3.5) }],
  ["x9.md", { thinking: fullThinking(), review: null }]
]);
const stats = computeReadingStats({
  books: combinedBooks,
  excerpts: combinedExcerpts,
  configuredMoods,
  today: TODAY,
  weeklyRange: DEFAULT_STATS_WEEKLY_RANGE,
  heatmapRange: DEFAULT_STATS_HEATMAP_RANGE,
  notesByPath: combinedNotes
});
check("默认周范围与默认热力图范围", DEFAULT_STATS_WEEKLY_RANGE === "1m" && DEFAULT_STATS_HEATMAP_RANGE === "rolling12m");
check("总摘抄数仍包含异常 / 未来日期", stats.totalEx === 9);
check("异常日期 3 条（2 缺失 / 不可解析 + 1 未来）", stats.missingDateCount === 2 && stats.futureDateCount === 1 && stats.abnormalDateCount === 3);
check("时间轴排除未来与缺失日期（本周 4 条）", stats.thisWeekCount === 4 && stats.weekDelta === 4);
check("热力图排除异常日期（活跃 5 天）", stats.heatmap.activeDays === 5 && stats.heatmap.totalInRange === 6);
check("近 12 月活跃天数", stats.rolling12mActiveDays === 5);
check("当前连续 3 天（12/22–12/24）且最长 3 天", stats.currentStreak === 3 && stats.longestStreak === 3);
check("心情统计仍包含异常 / 未来日期", stats.moodRows.find((row) => row.label === "治愈")?.count === 2 && stats.moodRows.find((row) => row.label === "警醒")?.count === 1);
check("标签统计仍包含异常 / 未来日期", stats.totalTagsCount === 5 && stats.topTags.some((tag) => tag.tag === "未来" && tag.count === 1));
check("状态分布与旧版布尔标注", stats.legacyBoolStatusCount === 1 && stats.finishedBooks === 2);
check("分类分布仍基于全部书目与摘抄", stats.categoryItems.find((item) => item.label === "未分类")?.excerptCount === 2);
check("思考与点评统计包含异常日期摘抄", stats.thinkingAnyCount === 2 && stats.thinkingRate === 22 && stats.reviewedCount === 3 && stats.avgCoachScore === 4.2);
check("评分分档统计", stats.scoreBuckets.map((bucket) => bucket.count).join(",") === "1,2,0,0");
check("热力图年份选项", stats.heatmapYears.join(",") === "2026,2025");
const yearRangeStats = computeReadingStats({
  books: combinedBooks,
  excerpts: combinedExcerpts,
  configuredMoods,
  today: TODAY,
  weeklyRange: "1m",
  heatmapRange: "2025",
  notesByPath: combinedNotes
});
check("切换近一月 / 2025 年范围生效", yearRangeStats.weeklySeries.length === 4 && yearRangeStats.heatmap.rangeStartKey === "2025/01/01" && yearRangeStats.heatmap.activeDays === 0);
check("非法热力图范围回退近 12 月", (() => {
  const fallback = computeReadingStats({
    books: combinedBooks,
    excerpts: combinedExcerpts,
    configuredMoods,
    today: TODAY,
    heatmapRange: "not-a-year"
  });
  return fallback.heatmap.rangeStartKey === "2025/12/22";
})());

console.log("KPI 本周 / 上周独立于图表范围（当年第一自然周 / 跨年周）");
const firstWeekExcerpts: Excerpt[] = [
  excerpt({ path: "fw1.md", created: "2025/12/23" }),
  excerpt({ path: "fw2.md", created: "2025/12/25" }),
  excerpt({ path: "fw3.md", created: "2025/12/28" }),
  excerpt({ path: "fw4.md", created: "2025/12/30" }),
  excerpt({ path: "fw5.md", created: "2026/01/02" }),
  excerpt({ path: "fw6.md", created: "2026/01/05" })
];
const firstWeekToday = resolveToday("2026/01/02");
const firstWeekYearStats = computeReadingStats({
  books: [],
  excerpts: firstWeekExcerpts,
  configuredMoods,
  today: firstWeekToday,
  weeklyRange: "year"
});
check(
  "当年第一自然周「今年」仅当前周 1 桶（且仅计 created <= today）",
  firstWeekYearStats.weeklySeries.length === 1
    && firstWeekYearStats.weeklySeries[0].key === "2025/12/29"
    && firstWeekYearStats.weeklySeries[0].count === 2
);
check(
  "当年第一自然周 KPI：本周 2 条 / 上周 3 条 / 较上周 -1",
  firstWeekYearStats.thisWeekCount === 2 && firstWeekYearStats.weekDelta === -1
);
const firstWeek3mStats = computeReadingStats({
  books: [],
  excerpts: firstWeekExcerpts,
  configuredMoods,
  today: firstWeekToday,
  weeklyRange: "3m"
});
const firstWeek1mStats = computeReadingStats({
  books: [],
  excerpts: firstWeekExcerpts,
  configuredMoods,
  today: firstWeekToday,
  weeklyRange: "1m"
});
check(
  "切换近三月 / 近一月范围时 KPI 与「今年」一致",
  firstWeek3mStats.thisWeekCount === 2
    && firstWeek3mStats.weekDelta === -1
    && firstWeek1mStats.thisWeekCount === 2
    && firstWeek1mStats.weekDelta === -1
    && firstWeek3mStats.weeklySeries.length === 13
    && firstWeek1mStats.weeklySeries.length === 4
);
const firstWeekByDay = classifyExcerptDates(firstWeekExcerpts, firstWeekToday).byDay;
const firstWeekActivity = computeWeekActivity(firstWeekByDay, firstWeekToday);
check(
  "computeWeekActivity 直接从有效日期集合汇总本周 / 上周",
  firstWeekActivity.thisWeekCount === 2
    && firstWeekActivity.lastWeekCount === 3
    && firstWeekActivity.weekDelta === -1
);
const emptyFirstWeek = computeReadingStats({
  books: [],
  excerpts: [],
  configuredMoods,
  today: firstWeekToday,
  weeklyRange: "year"
});
check(
  "当年第一自然周空周：图表保留 1 个 0 桶且 KPI 为 0 / 0",
  emptyFirstWeek.weeklySeries.length === 1
    && emptyFirstWeek.weeklySeries[0].count === 0
    && emptyFirstWeek.thisWeekCount === 0
    && emptyFirstWeek.weekDelta === 0
);
const crossYearExcerpts: Excerpt[] = [
  excerpt({ path: "cy1.md", created: "2026/12/22" }),
  excerpt({ path: "cy2.md", created: "2026/12/23" }),
  excerpt({ path: "cy3.md", created: "2026/12/30" }),
  excerpt({ path: "cy4.md", created: "2026/12/31" }),
  excerpt({ path: "cy5.md", created: "2027/01/01" })
];
const crossYearStats = computeReadingStats({
  books: [],
  excerpts: crossYearExcerpts,
  configuredMoods,
  today: "2027/01/01",
  weeklyRange: "year"
});
check(
  "跨年自然周（2026/12/28–2027/01/03）：今年图 1 桶，本周 3 条 / 上周 2 条 / 差值 +1",
  crossYearStats.weeklySeries.length === 1
    && crossYearStats.weeklySeries[0].key === "2026/12/28"
    && crossYearStats.weeklySeries[0].count === 3
    && crossYearStats.thisWeekCount === 3
    && crossYearStats.weekDelta === 1
);

console.log("历史闰年热力图（2024 年 366 天含 2 月 29 日）");
const leapToday = resolveToday("2026/06/01");
const leapEmptyHeatmap = buildHeatmap(new Map(), leapToday, "2024");
const leapInRangeCells = leapEmptyHeatmap.cells.filter((cell) => cell.inRange);
const leapFeb29Cell = leapEmptyHeatmap.cells.find((cell) => cell.key === "2024/02/29");
check(
  "2024 历史年份范围起止 1/1 ~ 12/31 且范围内共 366 天",
  leapEmptyHeatmap.rangeStartKey === "2024/01/01"
    && leapEmptyHeatmap.rangeEndKey === "2024/12/31"
    && leapInRangeCells.length === 366
);
check(
  "2024 热力图包含 2 月 29 日（周四）且为范围内有效格",
  leapFeb29Cell !== undefined
    && leapFeb29Cell.inRange === true
    && leapFeb29Cell.weekday === "周四"
    && leapFeb29Cell.level === 0
);
const leapExcerpts: Excerpt[] = [
  excerpt({ path: "leap1.md", created: "2024/02/29", bookKey: "LEAP" })
];
const leapStats = computeReadingStats({
  books: [book({ name: "闰年书", bookKey: "LEAP" })],
  excerpts: leapExcerpts,
  configuredMoods,
  today: leapToday,
  heatmapRange: "2024"
});
const leapStatsFeb29 = leapStats.heatmap.cells.find((cell) => cell.key === "2024/02/29");
check(
  "2024 闰年热力图统计 2 月 29 日摘抄并保留年份选项",
  leapStats.heatmapYears.includes("2024")
    && leapStats.heatmap.activeDays === 1
    && leapStats.heatmap.totalInRange === 1
    && leapStatsFeb29?.count === 1
    && leapStatsFeb29?.level === 1
);

console.log("空库与稀疏态：无 NaN / Infinity / 零高度坍塌");
const emptyStats: ReadingStatsResult = computeReadingStats({
  books: [],
  excerpts: [],
  configuredMoods,
  today: TODAY
});
check("空库所有数值均为有限值", allNumbersFinite(emptyStats) === null, allNumbersFinite(emptyStats) ?? undefined);
check("空库关键指标为 0 / null", emptyStats.totalEx === 0 && emptyStats.totalBooks === 0 && emptyStats.thisWeekCount === 0 && emptyStats.weekDelta === 0 && emptyStats.currentStreak === 0 && emptyStats.longestStreak === 0 && emptyStats.thinkingRate === 0 && emptyStats.reviewRate === 0 && emptyStats.avgCoachScore === null);
check("空库仍保留 4 周 0 桶与 53 周网格", emptyStats.weeklySeries.length === 4 && emptyStats.weeklySeries.every((week) => week.count === 0) && emptyStats.heatmap.cells.length === 371 && emptyStats.heatmap.maxDay === null);
check("空库无状态 / 年份 / 分类 / 标签摘要", emptyStats.statusItems.length === 0 && emptyStats.yearItems.length === 0 && emptyStats.categoryItems.length === 0 && emptyStats.topTags.length === 0 && emptyStats.totalTagsCount === 0);
check("空库心情默认 5 行且无未设心情", emptyStats.moodRows.length === 5 && emptyStats.moodRows.every((row) => row.count === 0 && row.share === 0));
const sparseStats = computeReadingStats({
  books: [book({ name: "稀疏书", bookKey: "S", status: "读完", rawStatus: true, excerptCount: 1 })],
  excerpts: [excerpt({ path: "s1.md", created: "", bookKey: "S", mood: "", tags: [] })],
  configuredMoods,
  today: TODAY
});
check("稀疏数据 + 缺失日期无 NaN / Infinity", allNumbersFinite(sparseStats) === null, allNumbersFinite(sparseStats) ?? undefined);
check("稀疏数据计数与空态", sparseStats.totalEx === 1 && sparseStats.totalBooks === 1 && sparseStats.abnormalDateCount === 1 && sparseStats.heatmap.activeDays === 0 && sparseStats.weeklySeries.every((week) => week.count === 0));
check("稀疏数据仍有完整热力图网格与状态 / 分类 / 年份记录", sparseStats.heatmap.cells.length === 371 && sparseStats.statusItems.length === 1 && sparseStats.categoryItems.length === 1 && sparseStats.categoryItems[0].label === "未分类" && sparseStats.yearItems.length === 1 && sparseStats.yearItems[0].label === "未填年份");

console.log("顶部 Tab 状态（统计）");
check("stats → 统计", activeTopTab("stats", "excerpts") === "stats");
check("stats 忽略摘抄返回来源", activeTopTab("stats", "explore") === "stats");
check("其余 Tab 不回归", activeTopTab("books", "excerpts") === "books" && activeTopTab("excerpts", "book-detail") === "excerpts" && activeTopTab("explore", "excerpts") === "explore");

console.log("");
if (failures > 0) {
  console.error(`${failures} stats test(s) failed`);
  process.exit(1);
}
console.log("all stats-logic tests passed");
