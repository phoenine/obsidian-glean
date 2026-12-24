/**
 * 拾墨主工作区纯逻辑测试：布局档位、顶部导航、筛选、摘抄导航、展示派生、
 * 旧侧栏 leaf 迁移、正文 mtime 缓存与加载状态判断。
 * 由 node 原生 TypeScript 类型剥离直接运行。
 */
import {
  WIDE_LAYOUT_MIN_WIDTH,
  NARROW_LAYOUT_MAX_WIDTH,
  activeTopTab,
  buildExcerptNavigation,
  canReuseExcerptNotesCache,
  canStartCoachReview,
  classifyZhaiZhaiLeaves,
  collectMoodOptions,
  computeStarRatings,
  countReadingBooks,
  coverPaletteIndex,
  decideExcerptNotesLoad,
  excerptPlaceLabel,
  extractReadingYear,
  filterBookExcerpts,
  filterBooks,
  filterExcerpts,
  hasExcerptDraftConflict,
  hasThinkingContent,
  isExcerptNotesCacheFresh,
  isExcerptNotesReady,
  isMainAreaLeaf,
  isThinkingDraftDirty,
  readFileMtime,
  resolveActiveExcerpt,
  resolveLayoutTier
} from "../src/utils/view-logic.ts";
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

console.log("容器宽度档位（940 / 620 断点）");
check("常量与原型断点一致", WIDE_LAYOUT_MIN_WIDTH === 940 && NARROW_LAYOUT_MAX_WIDTH === 619);
check("1240px → wide", resolveLayoutTier(1240) === "wide");
check("940px → wide", resolveLayoutTier(940) === "wide");
check("939px → split", resolveLayoutTier(939) === "split");
check("620px → split", resolveLayoutTier(620) === "split");
check("619px → narrow", resolveLayoutTier(619) === "narrow");
check("0px → narrow", resolveLayoutTier(0) === "narrow");

console.log("顶部横向导航高亮");
check("books → 书架", activeTopTab("books", "excerpts") === "books");
check("book-detail → 书架", activeTopTab("book-detail", "excerpts") === "books");
check("excerpts → 全部摘抄", activeTopTab("excerpts", "book-detail") === "excerpts");
check("excerpt-detail 从全部摘抄进入 → 全部摘抄", activeTopTab("excerpt-detail", "excerpts") === "excerpts");
check("excerpt-detail 从书籍详情进入 → 书架", activeTopTab("excerpt-detail", "book-detail") === "books");

console.log("书架筛选与统计");
const books: Book[] = [
  book({ name: "认知觉醒", author: ["周岭"], category: "自我管理", status: "在读", score: 4.8 }),
  book({ name: "分心的孩子这样教", author: ["爱德华·哈洛韦尔"], category: "ADHD", status: "读完", score: 4.2 }),
  book({ name: "金字塔原理", author: ["芭芭拉·明托"], category: "写作表达", status: "想读", score: 4 })
];
check("空查询 + 全部", filterBooks(books, "", "all").length === 3);
check("按书名搜索", filterBooks(books, "觉醒", "all").map((b) => b.name).join() === "认知觉醒");
check("按作者搜索", filterBooks(books, "明托", "all").map((b) => b.name).join() === "金字塔原理");
check("按分类搜索（大小写不敏感）", filterBooks(books, "adhd", "all").map((b) => b.name).join() === "分心的孩子这样教");
check("按状态筛选", filterBooks(books, "", "在读").map((b) => b.name).join() === "认知觉醒");
check("搜索 + 状态组合", filterBooks(books, "分心", "在读").length === 0);
check("在读书籍计数", countReadingBooks(books) === 1);
const yearBooks: Book[] = [
  book({ name: "认知觉醒", author: ["周岭"], category: "自我管理", status: "在读", start: "2026/05/22" }),
  book({ name: "精力管理", author: ["吉姆·洛尔"], category: "自我管理", status: "读完", start: "2024-08-13" })
];
check("按阅读年份搜索（YYYY/MM/DD）", filterBooks(yearBooks, "2026", "all").map((b) => b.name).join() === "认知觉醒");
check("按阅读年份搜索（YYYY-MM-DD）", filterBooks(yearBooks, "2024", "all").map((b) => b.name).join() === "精力管理");

console.log("摘抄筛选");
const excerpts: Excerpt[] = [
  excerpt({ path: "a.md", bookKey: "A", quote: "真正的觉醒是渴望。", insight: "行动", tags: ["觉醒"], mood: "成长" }),
  excerpt({ path: "b.md", bookKey: "B", quote: "给大脑减负。", insight: "外脑", tags: ["ADHD", "外脑"], mood: "冷静" }),
  excerpt({ path: "c.md", bookKey: "A", quote: "先慢下来。", insight: "", tags: [], mood: "" })
];
check("全部", filterExcerpts(excerpts, { query: "", bookFilter: "all", moodFilter: "all" }).length === 3);
check("按原文搜索", filterExcerpts(excerpts, { query: "觉醒", bookFilter: "all", moodFilter: "all" }).map((e) => e.path).join() === "a.md");
check("按感悟搜索", filterExcerpts(excerpts, { query: "外脑", bookFilter: "all", moodFilter: "all" }).map((e) => e.path).join() === "b.md");
check("按标签搜索", filterExcerpts(excerpts, { query: "adhd", bookFilter: "all", moodFilter: "all" }).map((e) => e.path).join() === "b.md");
check("按书筛选", filterExcerpts(excerpts, { query: "", bookFilter: "A", moodFilter: "all" }).map((e) => e.path).join() === "a.md,c.md");
check("按心情筛选", filterExcerpts(excerpts, { query: "", bookFilter: "all", moodFilter: "成长" }).map((e) => e.path).join() === "a.md");
check("三个条件组合", filterExcerpts(excerpts, { query: "慢", bookFilter: "A", moodFilter: "冷静" }).length === 0);
check("书内搜索匹配原文/感悟", filterBookExcerpts(excerpts.slice(0, 2), "行动").map((e) => e.path).join() === "a.md");
check("书内空查询返回全部副本", filterBookExcerpts(excerpts, "") !== excerpts && filterBookExcerpts(excerpts, "").length === 3);

console.log("章节页码与心情选项");
check("chapter 0 不显示", excerptPlaceLabel({ chapter: 0, page: 10 }) === "第10页");
check("章节 + 页码", excerptPlaceLabel({ chapter: 4, page: 23 }) === "第4章，第23页");
check("仅章节", excerptPlaceLabel({ chapter: 2 }) === "第2章");
check("都未填返回空串", excerptPlaceLabel({}) === "");
check(
  "心情选项合并设置项与数据自定义项",
  collectMoodOptions(["冷静"], excerpts).join(",") === "冷静,成长"
);
check(
  "心情选项去重去空白",
  collectMoodOptions([" 治愈 ", "治愈", ""], [{ mood: "治愈" }, { mood: " " }]).join(",") === "治愈"
);

console.log("Master-Detail 选中与上一张/下一张导航");
check("选中项存在则保留", resolveActiveExcerpt(excerpts, "b.md")?.path === "b.md");
check("选中项被筛掉回落到第一张", resolveActiveExcerpt(excerpts, "missing.md")?.path === "a.md");
check("空列表返回 null", resolveActiveExcerpt([], "a.md") === null);

const navMiddle = buildExcerptNavigation(excerpts, "b.md");
check("中间项有前后", navMiddle.index === 1 && navMiddle.total === 3 && navMiddle.prev?.path === "a.md" && navMiddle.next?.path === "c.md");
const navFirst = buildExcerptNavigation(excerpts, "a.md");
check("第一项无上一张", navFirst.prev === null && navFirst.next?.path === "b.md");
const navLast = buildExcerptNavigation(excerpts, "c.md");
check("最后一项无下一张", navLast.prev?.path === "b.md" && navLast.next === null);
const navMissing = buildExcerptNavigation(excerpts, "missing.md");
check("当前项缺失 index=-1 并禁用前后", navMissing.index === -1 && navMissing.prev === null && navMissing.next === null);
const navSingle = buildExcerptNavigation([excerpts[0]], "a.md");
check("单张摘抄前后都禁用", navSingle.index === 0 && navSingle.prev === null && navSingle.next === null);

console.log("展示派生");
check("空思考卡无内容", hasThinkingContent(undefined) === false && hasThinkingContent(null) === false);
check("全空字符串无内容", hasThinkingContent({ topic: "", initial: " ", kid: "", gap: "", analogy: "", final: "" }) === false);
check("任意字段有内容", hasThinkingContent({ topic: "", initial: "", kid: "", gap: "", analogy: "比喻", final: "" }) === true);
const idx1 = coverPaletteIndex("认知觉醒", 8);
check("封面调色板下标稳定且合法", idx1 === coverPaletteIndex("认知觉醒", 8) && idx1 >= 0 && idx1 < 8);
check("封面调色板空数量回退 0", coverPaletteIndex("x", 0) === 0);

console.log("旧侧栏 leaf 迁移（主工作区 rootSplit vs 侧栏）");
const rootSplit = { id: "root" };
const rightRoot = { id: "right" };
const leftRoot = { id: "left" };
const popoutRoot = { id: "popout" };
function leafWithRoot(id: string, root: unknown, throwOnGetRoot = false) {
  return {
    id,
    getRoot: () => {
      if (throwOnGetRoot) throw new Error("detached");
      return root;
    }
  };
}
const mainLeaf = leafWithRoot("main", rootSplit);
const rightSidebarLeaf = leafWithRoot("right-sidebar", rightRoot);
const leftSidebarLeaf = leafWithRoot("left-sidebar", leftRoot);
const popoutLeaf = leafWithRoot("popout", popoutRoot);
const extraMainLeaf = leafWithRoot("extra-main", rootSplit);
const brokenLeaf = leafWithRoot("broken", null, true);

check("主区 leaf 判定为可复用", isMainAreaLeaf(mainLeaf, rootSplit) === true);
check("右侧栏 leaf 判定为非主区", isMainAreaLeaf(rightSidebarLeaf, rootSplit) === false);
check("左侧栏 leaf 判定为非主区", isMainAreaLeaf(leftSidebarLeaf, rootSplit) === false);
check("弹窗 leaf 判定为非主区", isMainAreaLeaf(popoutLeaf, rootSplit) === false);
check("rootSplit 缺失时一律视为非主区", isMainAreaLeaf(mainLeaf, null) === false);
check("getRoot 抛错时安全视为非主区", isMainAreaLeaf(brokenLeaf, rootSplit) === false);

const mixedLeaves = [rightSidebarLeaf, mainLeaf, leftSidebarLeaf, extraMainLeaf, popoutLeaf];
const classified = classifyZhaiZhaiLeaves(mixedLeaves, rootSplit);
check("多 leaf 时只复用第一枚主区 leaf", classified.reusable === mainLeaf);
check(
  "侧栏 / 弹窗 / 多余主区 leaf 全部进入待清理列表",
  classified.stale.length === 4
    && classified.stale.includes(rightSidebarLeaf)
    && classified.stale.includes(leftSidebarLeaf)
    && classified.stale.includes(popoutLeaf)
    && classified.stale.includes(extraMainLeaf)
);
const sidebarOnly = classifyZhaiZhaiLeaves([rightSidebarLeaf, leftSidebarLeaf], rootSplit);
check("仅有旧侧栏 leaf 时没有可复用主区 leaf", sidebarOnly.reusable === null);
check("仅有旧侧栏 leaf 时全部待 detach", sidebarOnly.stale.length === 2);
const emptyClassified = classifyZhaiZhaiLeaves([], rootSplit);
check("无 leaf 时为空结果", emptyClassified.reusable === null && emptyClassified.stale.length === 0);

console.log("摘抄正文 mtime 缓存与加载状态");
check("读取 TFile.stat.mtime", readFileMtime({ stat: { mtime: 1700000000000 } }) === 1700000000000);
check("mtime 缺失返回 null", readFileMtime({ stat: {} }) === null);
check("文件缺失返回 null", readFileMtime(null) === null && readFileMtime(undefined) === null);
check("非法 mtime 返回 null", readFileMtime({ stat: { mtime: Number.NaN } }) === null);

check("mtime 一致视为新鲜", isExcerptNotesCacheFresh(100, 100) === true);
check("mtime 不一致视为过期", isExcerptNotesCacheFresh(100, 101) === false);
check("任一方 mtime 未知不可复用", isExcerptNotesCacheFresh(null, 100) === false && isExcerptNotesCacheFresh(100, null) === false);
check("双方 mtime 未知不可复用", isExcerptNotesCacheFresh(null, null) === false);

check("无草稿不构成冲突", hasExcerptDraftConflict(false, 100, 101) === false);
check("有草稿且 mtime 未变不冲突", hasExcerptDraftConflict(true, 100, 100) === false);
check("有草稿且 mtime 变化视为冲突", hasExcerptDraftConflict(true, 100, 101) === true);
check("有草稿且缓存 mtime 未知视为冲突", hasExcerptDraftConflict(true, null, 100) === true);
check("无草稿且 mtime 一致可复用缓存", canReuseExcerptNotesCache(100, 100) === true);
check("无草稿但 mtime 变化必须重读", canReuseExcerptNotesCache(100, 101) === false);
check("有草稿但磁盘未变仍可复用缓存", canReuseExcerptNotesCache(100, 100, true) === true);
check("有草稿且磁盘已变必须重读（保留草稿）", canReuseExcerptNotesCache(100, 101, true) === false);

check("无缓存状态 → 加载", decideExcerptNotesLoad(undefined, 100) === "load");
check("loading 状态 → 等待，避免并发重复读取", decideExcerptNotesLoad({ status: "loading", mtime: 100 }, 100) === "wait");
check("error 状态不自动重试", decideExcerptNotesLoad({ status: "error", mtime: 100 }, 100) === "error");
check("error 状态显式 retry → 加载", decideExcerptNotesLoad({ status: "error", mtime: 100 }, 100, { retry: true }) === "load");
check("loaded 且 mtime 一致 → 复用", decideExcerptNotesLoad({ status: "loaded", mtime: 100 }, 100) === "reuse");
check("loaded 且 mtime 变化 → 重新加载", decideExcerptNotesLoad({ status: "loaded", mtime: 100 }, 101) === "load");
check("loaded 且 mtime 未知 → 重新加载", decideExcerptNotesLoad({ status: "loaded", mtime: null }, 100) === "load");
check(
  "loaded 且 mtime 一致但有草稿时无冲突可复用",
  decideExcerptNotesLoad({ status: "loaded", mtime: 100 }, 100, { hasUnsavedDraft: true }) === "reuse"
);
check(
  "loaded 且 mtime 变化且有草稿 → 重新读取持久化内容",
  decideExcerptNotesLoad({ status: "loaded", mtime: 100 }, 101, { hasUnsavedDraft: true }) === "load"
);

check("仅 loaded 状态允许编辑与发起 AI 点评", isExcerptNotesReady("loaded") === true);
check("loading 状态禁止编辑与 AI 点评", isExcerptNotesReady("loading") === false && isExcerptNotesReady(undefined) === false);
check("error 状态禁止编辑与 AI 点评", isExcerptNotesReady("error") === false);
check("loaded 且无并发请求可发起点评", canStartCoachReview("a.md", new Set(), "loaded") === true);
check("loading 时拦截 AI 点评", canStartCoachReview("a.md", new Set(), "loading") === false);
check("error 时拦截 AI 点评", canStartCoachReview("a.md", new Set(), "error") === false);
check("未加载状态（undefined）拦截 AI 点评", canStartCoachReview("a.md", new Set(), undefined) === false);
check("同一目标路径并发请求被拦截", canStartCoachReview("a.md", new Set(["a.md"]), "loaded") === false);
check("目标路径为空被拦截", canStartCoachReview("  ", new Set(), "loaded") === false);

const savedCard = { topic: "主题", initial: "初理解", kid: "讲给孩子", gap: "缺口", analogy: "类比", final: "最终解释" };
check("思考草稿与已保存完全一致不算未保存草稿", isThinkingDraftDirty({ ...savedCard }, savedCard) === false);
check("思考草稿改了一个字段即视为未保存草稿", isThinkingDraftDirty({ ...savedCard, analogy: "新类比" }, savedCard) === true);
check("空白差异也会被识别为草稿改动", isThinkingDraftDirty({ ...savedCard, topic: "主题 " }, savedCard) === true);

console.log("阅读年份提取与 v4 五星评分（0.5 步进）");
check("YYYY/MM/DD 提取年份", extractReadingYear("2026/05/22") === "2026");
check("YYYY-MM-DD 提取年份", extractReadingYear("2024-08-13") === "2024");
check("首尾空白容忍", extractReadingYear("  2020-1-2  ") === "2020");
check("空值与缺失返回 null", extractReadingYear(undefined) === null && extractReadingYear(null) === null && extractReadingYear("") === null);
check("非日期字符串返回 null", extractReadingYear("abc") === null && extractReadingYear("26/05") === null);

const noScore = computeStarRatings(undefined);
check("未评分标记且 5 颗星均为空", noScore.hasScore === false && noScore.fills.length === 5 && noScore.fills.every((p) => p === 0));
check("null / 空串 / 非数字均视为未评分", computeStarRatings(null).hasScore === false && computeStarRatings("").hasScore === false && computeStarRatings("abc").hasScore === false);

const four = computeStarRatings(4);
check("整数 4 分：4 满星 + 末星空，展示 4", four.hasScore && four.effective === 4 && four.displayScore === "4" && four.fills.join() === "100,100,100,100,0");
const threeHalf = computeStarRatings(3.5);
check("3.5 分：3 满星 + 第 4 颗半星（50%）", threeHalf.effective === 3.5 && threeHalf.displayScore === "3.5" && threeHalf.fills.join() === "100,100,100,50,0");
const threeEight = computeStarRatings(3.8);
check("3.8 分按 0.5 步进显示 4 星，分值仍展示 3.8", threeEight.effective === 4 && threeEight.displayScore === "3.8" && threeEight.fills.join() === "100,100,100,100,0");
const fourEight = computeStarRatings("4.8");
check("字符串 4.8 分按 0.5 步进显示 5 星，分值仍展示 4.8", fourEight.effective === 5 && fourEight.displayScore === "4.8" && fourEight.fills.join() === "100,100,100,100,100");
const threeTwo = computeStarRatings(3.2);
check("3.2 分按 0.5 步进落到 3 星", threeTwo.effective === 3 && threeTwo.fills.join() === "100,100,100,0,0");
const threeThree = computeStarRatings(3.3);
check("3.3 分按 0.5 步进落到 3.5 星（半星）", threeThree.effective === 3.5 && threeThree.fills.join() === "100,100,100,50,0");
const zeroScore = computeStarRatings(0);
check("0 分仍是有评分：5 颗星空底", zeroScore.hasScore && zeroScore.effective === 0 && zeroScore.displayScore === "0" && zeroScore.fills.every((p) => p === 0));
const clampedHigh = computeStarRatings(7);
check("超过 5 分钳制到 5 星", clampedHigh.effective === 5 && clampedHigh.raw === 5 && clampedHigh.displayScore === "5");
const clampedLow = computeStarRatings(-2);
check("负分钳制到 0 星", clampedLow.effective === 0 && clampedLow.raw === 0 && clampedLow.displayScore === "0");
check("4.0 分展示为整数 4", computeStarRatings(4.0).displayScore === "4");
check("3.50 分去尾零展示 3.5", computeStarRatings(3.5).displayScore === "3.5");
check("评分组件固定 5 颗星槽位", four.fills.length === 5 && fourEight.fills.length === 5);

console.log("");
if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all view-logic tests passed");
