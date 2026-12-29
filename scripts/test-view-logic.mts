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
  decideNotesScanRefresh,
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
  isThinkingCardEffectivelyBlank,
  isThinkingDraftDirty,
  collectExcerptAttachments,
  planExcerptDeletion,
  readFileMtime,
  resolveActiveExcerpt,
  resolveLayoutTier,
  resolveViewedExcerptPath,
  summarizeExcerptQuote
} from "../src/utils/view-logic.ts";
import { normalizeTagLabel, normalizeTagLabels } from "../src/utils/tags.ts";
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
check("explore → 心情与标签", activeTopTab("explore", "excerpts") === "explore");
check("excerpt-detail 从聚合进入 → 心情与标签", activeTopTab("excerpt-detail", "explore") === "explore");
check("stats → 统计", activeTopTab("stats", "excerpts") === "stats");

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

console.log("统计页正文扫描与当前摘抄视图刷新判定");
check(
  "独立详情：选中路径 / 待加载路径均可识别为正在查看的摘抄",
  resolveViewedExcerptPath({ mode: "excerpt-detail", selectedExcerptPath: "a.md", pendingExcerptPath: null }) === "a.md"
    && resolveViewedExcerptPath({ mode: "excerpt-detail", selectedExcerptPath: null, pendingExcerptPath: "b.md" }) === "b.md"
);
check(
  "全部摘抄 Master-Detail：选中项视为正在查看的摘抄",
  resolveViewedExcerptPath({ mode: "excerpts", selectedExcerptPath: "a.md" }) === "a.md"
);
check(
  "聚合钻取识别选中项，聚合总览不视为查看摘抄",
  resolveViewedExcerptPath({ mode: "explore", selectedExcerptPath: "a.md", exploreOverview: false }) === "a.md"
    && resolveViewedExcerptPath({ mode: "explore", selectedExcerptPath: "a.md", exploreOverview: true }) === null
);
check(
  "统计 / 书架视图不视为正在查看摘抄正文",
  resolveViewedExcerptPath({ mode: "stats", selectedExcerptPath: "a.md" }) === null
    && resolveViewedExcerptPath({ mode: "books", selectedExcerptPath: "a.md" }) === null
    && resolveViewedExcerptPath({ mode: "book-detail", selectedExcerptPath: "a.md" }) === null
);

check(
  "扫描中：当前 Master-Detail 选中项正文落地 → 立即刷新当前视图",
  decideNotesScanRefresh({
    mode: "excerpts",
    viewingPath: "new.md",
    landedPath: "new.md",
    landed: true,
    scanFinished: false
  }) === "current"
);
check(
  "扫描中：当前独立详情正文落地 → 立即刷新当前视图",
  decideNotesScanRefresh({
    mode: "excerpt-detail",
    viewingPath: "new.md",
    landedPath: "new.md",
    landed: true,
    scanFinished: false
  }) === "current"
);
check(
  "扫描中：非当前查看的旧摘抄落地 → 不触发渲染风暴",
  decideNotesScanRefresh({
    mode: "excerpts",
    viewingPath: "new.md",
    landedPath: "old.md",
    landed: true,
    scanFinished: false
  }) === "none"
);
check(
  "扫描全部结束时最后落地的是旧摘抄，当前摘抄视图仍刷新（不绑定最后完成路径）",
  decideNotesScanRefresh({
    mode: "excerpts",
    viewingPath: "new.md",
    landedPath: "old.md",
    landed: true,
    scanFinished: true
  }) === "current"
    && decideNotesScanRefresh({
      mode: "excerpt-detail",
      viewingPath: "new.md",
      landedPath: "old.md",
      landed: true,
      scanFinished: true
    }) === "current"
    && decideNotesScanRefresh({
      mode: "explore",
      viewingPath: "new.md",
      landedPath: "old.md",
      landed: true,
      scanFinished: true
    }) === "current"
);
check(
  "扫描中过期的落地任务不触发即时刷新",
  decideNotesScanRefresh({
    mode: "excerpts",
    viewingPath: "new.md",
    landedPath: "new.md",
    landed: false,
    scanFinished: false
  }) === "none"
);
check(
  "扫描结束时即使任务被取代也刷新当前摘抄视图一次",
  decideNotesScanRefresh({
    mode: "excerpts",
    viewingPath: "new.md",
    landedPath: "old.md",
    landed: false,
    scanFinished: true
  }) === "current"
);
check(
  "stats 模式仅扫描全部结束时刷新统计页",
  decideNotesScanRefresh({
    mode: "stats",
    viewingPath: null,
    landedPath: "a.md",
    landed: true,
    scanFinished: false
  }) === "none"
    && decideNotesScanRefresh({
      mode: "stats",
      viewingPath: null,
      landedPath: "a.md",
      landed: false,
      scanFinished: true
    }) === "stats"
);
check(
  "书架 / 书籍详情不因扫描结束触发无关刷新",
  decideNotesScanRefresh({
    mode: "books",
    viewingPath: null,
    landedPath: "a.md",
    landed: true,
    scanFinished: true
  }) === "none"
    && decideNotesScanRefresh({
      mode: "book-detail",
      viewingPath: null,
      landedPath: "a.md",
      landed: true,
      scanFinished: true
    }) === "none"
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

console.log("标签归一化（统一纯标签文本）");
check("去掉前导 # 与空格", normalizeTagLabel("# 觉醒") === "觉醒");
check("去掉多个前导 # 与首尾空白", normalizeTagLabel("  ## 边界感  ") === "边界感");
check("普通标签保持不变", normalizeTagLabel("原生家庭") === "原生家庭");
check("纯空白与纯 # 归一化为空", normalizeTagLabel("   ") === "" && normalizeTagLabel("# ") === "");
check("null / undefined 归一化为空", normalizeTagLabel(null) === "" && normalizeTagLabel(undefined) === "");
check(
  "标签列表归一化并过滤空项",
  normalizeTagLabels(["# 觉醒", "  行动  ", "#", "", " ## 边界感"]).join(",") === "觉醒,行动,边界感"
);
check(
  "标签列表归一化后按首次出现顺序去重",
  normalizeTagLabels(["# 觉醒", "觉醒", "行动", "# 行动", "边界感"]).join(",") === "觉醒,行动,边界感"
);
check("空标签列表返回空数组", normalizeTagLabels(undefined).length === 0 && normalizeTagLabels([]).length === 0);

console.log("删除确认弹窗摘要与关联内容提示");
check("空白摘抄摘要显示占位", summarizeExcerptQuote("") === "（无摘抄正文）");
check("空白字符摘抄摘要显示占位", summarizeExcerptQuote("  \n\t ") === "（无摘抄正文）");
check("摘要压缩连续空白", summarizeExcerptQuote("第一行\n\n第二行\t第三行") === "第一行 第二行 第三行");
check("短摘要原样返回", summarizeExcerptQuote("真正的觉醒是一种内心的渴望。") === "真正的觉醒是一种内心的渴望。");
const longQuote = "摘".repeat(90);
const summarized = summarizeExcerptQuote(longQuote);
check("超长摘要截断为 78 字 + 省略号", summarized === `${"摘".repeat(78)}…` && summarized.length === 79);

const emptyCard = { topic: "", initial: "", kid: "", gap: "", analogy: "", final: "" };
check("无感悟 / 无思考 / 无点评不显示关联内容", collectExcerptAttachments({ insight: "" }, emptyCard, null).length === 0);
check(
  "按实际内容显示个人感悟 / 思考卡片 / 教练点评",
  collectExcerptAttachments(
    { insight: "我的感悟" },
    savedCard,
    { score: 4, praise: "亮点", gaps: "", questions: [] }
  ).join(",") === "个人感悟,思考卡片,教练点评"
);
check(
  "空白感悟不计入关联内容",
  collectExcerptAttachments({ insight: "  " }, null, null).length === 0
);

console.log("删除摘抄后的选中卡片与视图回退");
const allPaths = ["a.md", "b.md", "c.md"];
const planMasterMiddle = planExcerptDeletion({
  mode: "excerpts",
  selectedPath: "b.md",
  deletedPath: "b.md",
  returnTo: "excerpts",
  hasSourceBook: false,
  allPaths,
  filteredPaths: allPaths,
  bookPaths: []
});
check(
  "Master-Detail 删除选中卡片切到相邻下一张",
  planMasterMiddle.selectedPath === "c.md" && planMasterMiddle.mode === "excerpts"
);
const planMasterLast = planExcerptDeletion({
  mode: "excerpts",
  selectedPath: "c.md",
  deletedPath: "c.md",
  returnTo: "excerpts",
  hasSourceBook: false,
  allPaths,
  filteredPaths: allPaths,
  bookPaths: []
});
check(
  "Master-Detail 删除最后一张切到相邻上一张",
  planMasterLast.selectedPath === "b.md" && planMasterLast.mode === "excerpts"
);
const planMasterOnly = planExcerptDeletion({
  mode: "excerpts",
  selectedPath: "a.md",
  deletedPath: "a.md",
  returnTo: "excerpts",
  hasSourceBook: false,
  allPaths: ["a.md"],
  filteredPaths: ["a.md"],
  bookPaths: []
});
check(
  "Master-Detail 删除唯一卡片进入空态",
  planMasterOnly.selectedPath === null && planMasterOnly.mode === "excerpts"
);
const planMasterOther = planExcerptDeletion({
  mode: "excerpts",
  selectedPath: "a.md",
  deletedPath: "b.md",
  returnTo: "excerpts",
  hasSourceBook: false,
  allPaths,
  filteredPaths: allPaths,
  bookPaths: []
});
check(
  "删除非选中卡片保持当前选中",
  planMasterOther.selectedPath === "a.md" && planMasterOther.mode === "excerpts"
);
const planMasterFiltered = planExcerptDeletion({
  mode: "excerpts",
  selectedPath: "a.md",
  deletedPath: "a.md",
  returnTo: "excerpts",
  hasSourceBook: false,
  allPaths,
  filteredPaths: ["a.md", "c.md"],
  bookPaths: []
});
check(
  "Master-Detail 相邻卡片从当前筛选结果中选取",
  planMasterFiltered.selectedPath === "c.md"
);
const planDetailNext = planExcerptDeletion({
  mode: "excerpt-detail",
  selectedPath: "b.md",
  deletedPath: "b.md",
  returnTo: "excerpts",
  hasSourceBook: false,
  allPaths,
  filteredPaths: allPaths,
  bookPaths: []
});
check(
  "独立详情删除后切到相邻下一张",
  planDetailNext.selectedPath === "c.md" && planDetailNext.mode === "excerpt-detail"
);
const planDetailBook = planExcerptDeletion({
  mode: "excerpt-detail",
  selectedPath: "b.md",
  deletedPath: "b.md",
  returnTo: "book-detail",
  hasSourceBook: true,
  allPaths,
  filteredPaths: allPaths,
  bookPaths: ["a.md", "b.md"]
});
check(
  "从书籍详情进入详情时按同书范围切到上一张",
  planDetailBook.selectedPath === "a.md" && planDetailBook.mode === "excerpt-detail"
);
const planDetailBookEmpty = planExcerptDeletion({
  mode: "excerpt-detail",
  selectedPath: "b.md",
  deletedPath: "b.md",
  returnTo: "book-detail",
  hasSourceBook: true,
  allPaths,
  filteredPaths: allPaths,
  bookPaths: ["b.md"]
});
check(
  "同书最后一张删除后回到书籍详情",
  planDetailBookEmpty.selectedPath === null && planDetailBookEmpty.mode === "book-detail"
);
const planDetailEmpty = planExcerptDeletion({
  mode: "excerpt-detail",
  selectedPath: "a.md",
  deletedPath: "a.md",
  returnTo: "excerpts",
  hasSourceBook: false,
  allPaths: ["a.md"],
  filteredPaths: ["a.md"],
  bookPaths: []
});
check(
  "独立详情最后一张删除后回到全部摘抄空态",
  planDetailEmpty.selectedPath === null && planDetailEmpty.mode === "excerpts"
);
const planBookDetail = planExcerptDeletion({
  mode: "book-detail",
  selectedPath: "b.md",
  deletedPath: "b.md",
  returnTo: "book-detail",
  hasSourceBook: true,
  allPaths,
  filteredPaths: allPaths,
  bookPaths: ["a.md", "b.md"]
});
check(
  "书籍详情删除摘抄保持书籍详情并清理失效选中",
  planBookDetail.selectedPath === null && planBookDetail.mode === "book-detail"
);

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

console.log("思考卡实质为空判定（空白卡兜底阈值 < 10 字）");
check(
  "空对象与全空白卡片视为实质为空",
  isThinkingCardEffectivelyBlank(null)
    && isThinkingCardEffectivelyBlank(undefined)
    && isThinkingCardEffectivelyBlank({ topic: "", initial: "  ", kid: "", gap: "", analogy: "", final: "" })
);
check(
  "六步去首尾空白合计 9 字视为实质为空，10 字视为非空",
  isThinkingCardEffectivelyBlank({ topic: "12345", initial: "6789", kid: "", gap: "", analogy: "", final: "" })
    && !isThinkingCardEffectivelyBlank({ topic: "12345", initial: "67890", kid: "", gap: "", analogy: "", final: "" })
);

console.log("");
if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all view-logic tests passed");
