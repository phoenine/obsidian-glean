/**
 * P1 按心情 / 标签聚合浏览纯逻辑测试：
 * 聚合分组与计数、标签归一化 / 搜索 / 排序 / 长尾折叠、钻取筛选、
 * 多标签 AND 交集与共现标签、排序、状态流转与详情返回上下文、
 * 删除后的计数联动派生。
 * 由 node 原生 TypeScript 类型剥离直接运行。
 */
import {
  MOOD_UNSET_KEY,
  TAG_UNSET_KEY,
  TAG_COLLAPSE_LIMIT,
  MAX_INTERSECT_TAGS,
  getMoodTone,
  getMoodHint,
  aggregateMoods,
  moodBarPercent,
  aggregateTags,
  sortTagStats,
  tagTier,
  computeTagOverview,
  exploreOverviewSelection,
  exploreSelectionForMood,
  exploreSelectionForTag,
  exploreSelectionForUntagged,
  exploreBaseExcerpts,
  filterExploreExcerpts,
  exploreSiblingExcerpts,
  collectExploreBookOptions,
  collectExploreTagFilterOptions,
  collectExploreMoodFilterOptions,
  collectCoOccurringTags,
  canAddIntersectTag,
  addIntersectTag,
  removeIntersectTag,
  exploreBreadcrumbLabel,
  exploreGroupName,
  explorePrefill,
  exploreHighlightTags,
  hasExploreSubFilters
} from "../src/utils/explore-logic.ts";
import { planExcerptDeletion } from "../src/utils/view-logic.ts";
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

function book(partial: Partial<Book> & Pick<Book, "name" | "bookKey">): Book {
  return {
    file: null as unknown as Book["file"],
    path: `Books/《${partial.name}》.md`,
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

const books: Book[] = [
  book({ name: "认知觉醒", bookKey: "A" }),
  book({ name: "掌控谈话", bookKey: "B" }),
  book({ name: "精力管理", bookKey: "C" })
];

const excerpts: Excerpt[] = [
  excerpt({
    path: "e1.md", bookKey: "A", created: "2026/08/21", mood: "治愈",
    quote: "真正的自由是建立边界感。", insight: "边界不是割裂", tags: ["原生家庭", "边界感", "自我觉察"]
  }),
  excerpt({
    path: "e2.md", bookKey: "A", created: "2026/08/19", mood: "认知",
    quote: "创伤不会消失。", insight: "觉察", tags: ["# 原生家庭", "自我觉察", "自我觉察"]
  }),
  excerpt({
    path: "e3.md", bookKey: "B", created: "2026/08/14", mood: "警醒",
    quote: "愧疚感会绑架你。", insight: "责任错位", tags: ["原生家庭", "边界感"]
  }),
  excerpt({
    path: "e4.md", bookKey: "B", created: "2026/02/14", mood: "冷静",
    quote: "先理解再说服。", insight: "情绪标注", tags: ["沟通", "边界感", "情绪标注"]
  }),
  excerpt({
    path: "e5.md", bookKey: "C", created: "2024/08/22", mood: "警醒",
    quote: "管理精力而非时间。", insight: "恢复", tags: ["精力管理", "恢复节律"]
  }),
  excerpt({
    path: "e6.md", bookKey: "A", created: "2026/10/29", mood: "",
    quote: "留白二十分钟。", insight: "睡前", tags: []
  }),
  excerpt({
    path: "e7.md", bookKey: "B", created: "2025/07/02", mood: "治愈",
    quote: "情绪是信号。", insight: "看见价值", tags: ["自我觉察", "情绪调节"]
  }),
  excerpt({
    path: "e8.md", bookKey: "C", created: "2026/01/01", mood: "专注",
    quote: "专注需要边界。", insight: "自定义心情", tags: ["边界感"]
  })
];

const configuredMoods = ["冷静", "警醒", "成长", "认知", "治愈"];

console.log("心情聚合（默认 5 种 + 自定义心情 + 未设心情）");
const moodAgg = aggregateMoods(configuredMoods, excerpts);
check(
  "动态选项：默认 5 种在前，自定义心情追加",
  moodAgg.items.map((item) => item.mood).join(",") === "冷静,警醒,成长,认知,治愈,专注",
  moodAgg.items.map((item) => item.mood).join(",")
);
const moodByKey = new Map(moodAgg.items.map((item) => [item.mood, item]));
const calm = moodByKey.get("冷静")!;
const growth = moodByKey.get("成长")!;
const healing = moodByKey.get("治愈")!;
const custom = moodByKey.get("专注")!;
check("治愈：2 条摘抄 / 跨 2 本书 / 25% 占比", healing.count === 2 && healing.bookCount === 2 && healing.share === 25);
check("最新一条摘抄摘要按 created 倒序取值", healing.latestQuote === "真正的自由是建立边界感。");
check("默认心情 4 字语义提示", healing.hint === "安抚 · 接纳" && moodByKey.get("认知")!.hint === "觉察 · 洞察" && moodByKey.get("警醒")!.hint === "提醒 · 反思" && moodByKey.get("成长")!.hint === "行动 · 精进" && calm.hint === "抽离 · 审视");
check("自定义心情显示「自定义心情」并使用 default 色板", custom.hint === "自定义心情" && custom.tone === "default" && getMoodHint("专注") === "自定义心情");
check("自定义心情仍计入条数与占比", custom.count === 1 && custom.share === 13 && custom.bookCount === 1);
check("零条心情卡片保持 0 条 / 0 本书 / 空摘要", growth.count === 0 && growth.bookCount === 0 && growth.share === 0 && growth.latestQuote === "");
check("未设心情入口统计 1 条 / 跨 1 本书", moodAgg.unset.count === 1 && moodAgg.unset.bookCount === 1 && moodAgg.unset.label === "未设心情");
check("已有心情数只统计有条目的心情", moodAgg.items.filter((item) => item.count > 0).length === 5);
check("默认心情色板映射", getMoodTone("治愈") === "治愈" && getMoodTone("#") === "default" && getMoodTone("") === "default");
check("占比细条非空至少 8%，空心情为 0", moodBarPercent(custom) === 13 && moodBarPercent(growth) === 0 && moodBarPercent({ count: 1, share: 0 }) === 8);
check(
  "无摘抄时占比为 0 且未设心情为 0",
  (() => {
    const empty = aggregateMoods(configuredMoods, []);
    return empty.items.length === 5 && empty.items.every((item) => item.share === 0) && empty.unset.count === 0;
  })()
);

console.log("标签聚合（归一化无 # / 去重 / 跨书数 / 无标签）");
const tagAgg = aggregateTags(excerpts);
const tagByKey = new Map(tagAgg.items.map((item) => [item.tag, item]));
check("前导 # 被归一化且同一摘抄重复标签只计一次", tagByKey.get("原生家庭")!.count === 3 && tagByKey.get("原生家庭")!.bookCount === 2);
check("标签总数 8，不含 # 前缀", tagAgg.items.length === 8 && tagAgg.items.every((item) => !item.tag.startsWith("#")));
check("边界感：4 条摘抄 / 跨 3 本书", tagByKey.get("边界感")!.count === 4 && tagByKey.get("边界感")!.bookCount === 3);
check("自我觉察：3 条 / 跨 2 本（去重后不重复计条）", tagByKey.get("自我觉察")!.count === 3 && tagByKey.get("自我觉察")!.bookCount === 2);
check("无标签入口：1 条 / 跨 1 本书", tagAgg.untagged.count === 1 && tagAgg.untagged.bookCount === 1);
const sortFixture = [
  { tag: "B", count: 2, bookCount: 1 },
  { tag: "A", count: 2, bookCount: 1 },
  { tag: "C", count: 2, bookCount: 2 },
  { tag: "D", count: 1, bookCount: 3 }
];
check(
  "按频次排序：同频次先比跨书数，再比名称",
  sortTagStats(sortFixture, "count").map((item) => item.tag).join(",") === "C,A,B,D"
);
check(
  "按名称排序",
  sortTagStats(sortFixture, "name").map((item) => item.tag).join(",") === "A,B,C,D"
);
check("标签三档视觉权重：高频 ≥3 / 中频 2 / 长尾 1", tagTier(3) === "hot" && tagTier(2) === "medium" && tagTier(1) === "tail");

console.log("标签搜索与长尾折叠");
const manyTags = Array.from({ length: 16 }, (_, index) => ({
  tag: `标签${String(index + 1).padStart(2, "0")}`,
  count: 16 - index,
  bookCount: 1
}));
const collapsed = computeTagOverview(manyTags, { search: "", sort: "count", expanded: false });
check("默认展示前 12 个高频标签", collapsed.visible.length === TAG_COLLAPSE_LIMIT && collapsed.visible.length === 12);
check("折叠其余 4 个长尾标签", collapsed.shouldCollapse === true && collapsed.hiddenTailCount === 4 && collapsed.matched.length === 16);
const expanded = computeTagOverview(manyTags, { search: "", sort: "count", expanded: true });
check("展开后展示全部标签且不再折叠", expanded.visible.length === 16 && expanded.hiddenTailCount === 0 && expanded.shouldCollapse === false);
const searchedTail = computeTagOverview(manyTags, { search: "标签16", sort: "count", expanded: false });
check("搜索时检索全部标签且不受折叠限制", searchedTail.matched.length === 1 && searchedTail.visible[0]?.tag === "标签16" && searchedTail.shouldCollapse === false);
const caseSensitive = computeTagOverview(
  [{ tag: "ADHD", count: 2, bookCount: 1 }, { tag: "边界感", count: 1, bookCount: 1 }],
  { search: "adhd", sort: "count", expanded: false }
);
check("标签搜索不区分大小写", caseSensitive.matched.length === 1 && caseSensitive.matched[0]?.tag === "ADHD");
const noMatch = computeTagOverview(manyTags, { search: "不存在", sort: "name", expanded: false });
check("搜索无匹配返回空结果", noMatch.matched.length === 0 && noMatch.visible.length === 0 && noMatch.shouldCollapse === false);
const searchedSorted = computeTagOverview(
  [{ tag: "B", count: 1, bookCount: 1 }, { tag: "A", count: 5, bookCount: 1 }],
  { search: "a", sort: "name", expanded: false }
);
check("搜索命中结果遵循当前排序", searchedSorted.visible.map((item) => item.tag).join(",") === "A");

console.log("聚合选择状态流转（总览 ↔ 心情 / 标签 / 无标签）");
const moodSelection = exploreSelectionForMood("治愈");
const tagSelection = exploreSelectionForTag("# 边界感")!;
const untaggedSelection = exploreSelectionForUntagged();
const overviewSelection = exploreOverviewSelection();
check("心情钻取选择", moodSelection.view === "mood" && moodSelection.mood === "治愈" && moodSelection.tags.length === 0);
check("标签钻取选择会先去 # 与空白，非法标签返回 null", tagSelection.view === "tag" && tagSelection.tags.join(",") === "边界感" && exploreSelectionForTag("#  ") === null);
check("无标签钻取选择", untaggedSelection.view === "tag" && untaggedSelection.untagged === true && untaggedSelection.tags.length === 0);
check("返回总览重置为 overview", overviewSelection.view === "overview" && overviewSelection.mood === null && overviewSelection.tags.length === 0 && overviewSelection.untagged === false);
check("未设心情选择", exploreSelectionForMood(MOOD_UNSET_KEY).mood === MOOD_UNSET_KEY);

console.log("聚合钻取基础集与多标签 AND 交集");
check("心情钻取基础集", exploreBaseExcerpts(excerpts, moodSelection).map((item) => item.path).join(",") === "e1.md,e7.md");
check("未设心情钻取基础集", exploreBaseExcerpts(excerpts, exploreSelectionForMood(MOOD_UNSET_KEY)).map((item) => item.path).join(",") === "e6.md");
check("自定义心情钻取基础集", exploreBaseExcerpts(excerpts, exploreSelectionForMood("专注")).map((item) => item.path).join(",") === "e8.md");
check("总览视图无钻取基础集", exploreBaseExcerpts(excerpts, overviewSelection).length === 0);
check("单标签钻取基础集（跨书）", exploreBaseExcerpts(excerpts, tagSelection).map((item) => item.path).join(",") === "e1.md,e3.md,e4.md,e8.md");
check(
  "多标签 AND 交集只保留同时命中全部标签的摘抄",
  exploreBaseExcerpts(excerpts, { view: "tag", mood: null, tags: ["边界感", "自我觉察"], untagged: false }).map((item) => item.path).join(",") === "e1.md"
);
check(
  "三标签交集",
  exploreBaseExcerpts(excerpts, { view: "tag", mood: null, tags: ["边界感", "自我觉察", "原生家庭"], untagged: false }).map((item) => item.path).join(",") === "e1.md"
);
check(
  "无交集时返回空数组",
  exploreBaseExcerpts(excerpts, { view: "tag", mood: null, tags: ["边界感", "恢复节律"], untagged: false }).length === 0
);
check(
  "无标签钻取基础集",
  exploreBaseExcerpts(excerpts, untaggedSelection).map((item) => item.path).join(",") === "e6.md"
);
check("空标签列表不返回全部摘抄", exploreBaseExcerpts(excerpts, { view: "tag", mood: null, tags: [], untagged: false }).length === 0);
check(
  "已选标签在匹配前也会归一化去 #",
  exploreBaseExcerpts(excerpts, { view: "tag", mood: null, tags: ["# 边界感"], untagged: false }).length === 4
);

console.log("钻取内搜索 / 按书 / 交叉筛选与排序");
const defaultFilters = { search: "", bookFilter: "all", crossFilter: "all", sort: "newest" as const };
const moodAll = filterExploreExcerpts(excerpts, books, moodSelection, defaultFilters);
check("心情钻取默认按最新创建倒序", moodAll.map((item) => item.path).join(",") === "e1.md,e7.md");
check("搜索匹配原文 / 感悟 / 标签", filterExploreExcerpts(excerpts, books, moodSelection, { ...defaultFilters, search: "边界感" }).map((item) => item.path).join(",") === "e1.md"
  && filterExploreExcerpts(excerpts, books, moodSelection, { ...defaultFilters, search: "看见价值" }).map((item) => item.path).join(",") === "e7.md"
  && filterExploreExcerpts(excerpts, books, moodSelection, { ...defaultFilters, search: "情绪" }).map((item) => item.path).join(",") === "e7.md");
check("搜索匹配书名", filterExploreExcerpts(excerpts, books, moodSelection, { ...defaultFilters, search: "认知觉醒" }).map((item) => item.path).join(",") === "e1.md");
check("按书筛选（仅当前集合涉及的书）", filterExploreExcerpts(excerpts, books, moodSelection, { ...defaultFilters, bookFilter: "B" }).map((item) => item.path).join(",") === "e7.md");
check("心情钻取按标签交叉筛选", filterExploreExcerpts(excerpts, books, moodSelection, { ...defaultFilters, crossFilter: "边界感" }).map((item) => item.path).join(",") === "e1.md");
check("标签钻取按心情交叉筛选（含未设心情）", filterExploreExcerpts(excerpts, books, tagSelection, { ...defaultFilters, crossFilter: "警醒" }).map((item) => item.path).join(",") === "e3.md"
  && filterExploreExcerpts(excerpts, books, tagSelection, { ...defaultFilters, crossFilter: MOOD_UNSET_KEY }).length === 0);
check("多条件组合（搜索 + 按书 + 交叉筛选）", filterExploreExcerpts(excerpts, books, tagSelection, { ...defaultFilters, search: "边界", bookFilter: "C", crossFilter: "专注" }).map((item) => item.path).join(",") === "e8.md");
check("最早创建排序", filterExploreExcerpts(excerpts, books, tagSelection, { ...defaultFilters, sort: "oldest" }).map((item) => item.path).join(",") === "e8.md,e4.md,e3.md,e1.md");
check("按书名排序（同书内保持最新在前）", filterExploreExcerpts(excerpts, books, tagSelection, { ...defaultFilters, sort: "book" }).map((item) => item.path).join(",") === "e8.md,e1.md,e3.md,e4.md");
const untaggedCrossFixture = [
  excerpt({ path: "x1.md", bookKey: "A", created: "2026/01/01", mood: "治愈", tags: [] }),
  excerpt({ path: "x2.md", bookKey: "A", created: "2026/01/02", mood: "治愈", tags: ["边界感"] })
];
check(
  "心情钻取交叉筛选「无标签」",
  filterExploreExcerpts(untaggedCrossFixture, books, moodSelection, { ...defaultFilters, crossFilter: TAG_UNSET_KEY }).map((item) => item.path).join(",") === "x1.md"
);
check(
  "标签钻取交叉筛选「未设心情」",
  filterExploreExcerpts(
    [excerpt({ path: "y1.md", bookKey: "A", created: "2026/01/01", mood: "", tags: ["边界感"] })],
    books,
    tagSelection,
    { ...defaultFilters, crossFilter: MOOD_UNSET_KEY }
  ).map((item) => item.path).join(",") === "y1.md"
);
check("清空筛选判定：仅排序变化不算筛选", hasExploreSubFilters({ ...defaultFilters, sort: "book" }) === false && hasExploreSubFilters({ ...defaultFilters, search: "x" }) === true && hasExploreSubFilters({ ...defaultFilters, crossFilter: "警醒" }) === true);

console.log("钻取筛选选项");
const bookOptions = collectExploreBookOptions(excerpts, books);
check(
  "按书选项只列当前集合涉及的书与条数",
  collectExploreBookOptions(exploreBaseExcerpts(excerpts, tagSelection), books).map((item) => `${item.bookKey}:${item.name}:${item.count}`).join(",") === "A:认知觉醒:1,B:掌控谈话:2,C:精力管理:1",
  JSON.stringify(collectExploreBookOptions(exploreBaseExcerpts(excerpts, tagSelection), books))
);
check("按书选项按出现顺序且总数正确", bookOptions.length === 3);
const moodTagCross = collectExploreTagFilterOptions(exploreBaseExcerpts(excerpts, moodSelection));
check(
  "心情钻取标签交叉选项计数与排序",
  moodTagCross.options[0]?.tag === "自我觉察" && moodTagCross.options[0]?.count === 2 && moodTagCross.untaggedCount === 0
);
const tagMoodCross = collectExploreMoodFilterOptions(exploreBaseExcerpts(excerpts, tagSelection), configuredMoods);
check(
  "标签钻取心情交叉选项沿用配置顺序并带自定义心情",
  tagMoodCross.options.map((item) => `${item.mood}:${item.count}`).join(",") === "冷静:1,警醒:1,治愈:1,专注:1" && tagMoodCross.unsetCount === 0,
  JSON.stringify(tagMoodCross)
);
check(
  "交叉选项对无标签 / 未设心情分别计数",
  collectExploreTagFilterOptions([excerpt({ path: "z.md", tags: [] })]).untaggedCount === 1
    && collectExploreMoodFilterOptions([excerpt({ path: "z.md", mood: "" })], configuredMoods).unsetCount === 1
);

console.log("多标签交集弹层（共现标签）与上限");
const boundaryBase = exploreBaseExcerpts(excerpts, tagSelection);
const coTags = collectCoOccurringTags(boundaryBase, ["边界感"]);
check("只列出与当前结果集存在交集的标签，排除已选标签", coTags.every((item) => item.tag !== "边界感") && coTags.length === 4);
check("共现标签按交集条数倒序", coTags[0]?.tag === "原生家庭" && coTags[0]?.count === 2);
check(
  "共现标签交集条数正确（原生家庭 2 / 沟通 1 / 情绪标注 1 / 自我觉察 1）",
  coTags.map((item) => `${item.tag}:${item.count}`).join(",") === "原生家庭:2,沟通:1,情绪标注:1,自我觉察:1",
  coTags.map((item) => `${item.tag}:${item.count}`).join(",")
);
check(
  "叠加第二标签后共现标签只来自交集结果集",
  collectCoOccurringTags(exploreBaseExcerpts(excerpts, { view: "tag", mood: null, tags: ["边界感", "自我觉察"], untagged: false }), ["边界感", "自我觉察"]).map((item) => `${item.tag}:${item.count}`).join(",") === "原生家庭:1"
);
check("最多叠加 3 个标签", MAX_INTERSECT_TAGS === 3 && canAddIntersectTag(["A", "B"], "C") === true && canAddIntersectTag(["A", "B", "C"], "D") === false);
check("已选标签不可重复叠加、空标签不可叠加", canAddIntersectTag(["边界感"], "边界感") === false && canAddIntersectTag(["边界感"], "  ") === false);
check("叠加标签去 # 并保持顺序", addIntersectTag(["边界感"], "# 自我觉察").join(",") === "边界感,自我觉察");
check("超过上限时 addIntersectTag 不改变集合", addIntersectTag(["A", "B", "C"], "D").join(",") === "A,B,C");
check("逐个移除已选标签", removeIntersectTag(["边界感", "自我觉察", "原生家庭"], "自我觉察").join(",") === "边界感,原生家庭");

console.log("详情返回上下文 / 面包屑 / 高亮 / 新建预填");
check(
  "详情面包屑：心情 · 治愈",
  exploreBreadcrumbLabel(moodSelection) === "心情 · 治愈"
);
check(
  "详情面包屑：未设心情",
  exploreBreadcrumbLabel(exploreSelectionForMood(MOOD_UNSET_KEY)) === "心情 · 未设心情"
);
check(
  "详情面包屑：标签 · 边界感 / 多标签交集",
  exploreBreadcrumbLabel(tagSelection) === "标签 · 边界感"
    && exploreBreadcrumbLabel({ view: "tag", mood: null, tags: ["边界感", "自我觉察"], untagged: false }) === "标签 · 边界感 + 自我觉察"
);
check("详情面包屑：标签 · 无标签", exploreBreadcrumbLabel(untaggedSelection) === "标签 · 无标签");
check("详情面包屑：总览", exploreBreadcrumbLabel(overviewSelection) === "心情与标签");
check("空态分组名去掉维度前缀", exploreGroupName(moodSelection) === "治愈" && exploreGroupName({ view: "tag", mood: null, tags: ["边界感", "自我觉察"], untagged: false }) === "边界感 + 自我觉察" && exploreGroupName(untaggedSelection) === "无标签" && exploreGroupName(exploreSelectionForMood(MOOD_UNSET_KEY)) === "未设心情");
check("新建摘抄预填：心情钻取预填当前心情", JSON.stringify(explorePrefill(moodSelection)) === JSON.stringify({ mood: "治愈", tags: [] }));
check("新建摘抄预填：未设心情不预填", JSON.stringify(explorePrefill(exploreSelectionForMood(MOOD_UNSET_KEY))) === JSON.stringify({ mood: "", tags: [] }));
check("新建摘抄预填：标签钻取预填当前标签交集", JSON.stringify(explorePrefill({ view: "tag", mood: null, tags: ["边界感", "自我觉察"], untagged: false })) === JSON.stringify({ mood: "", tags: ["边界感", "自我觉察"] }));
check("新建摘抄预填：无标签 / 总览不预填", JSON.stringify(explorePrefill(untaggedSelection)) === JSON.stringify({ mood: "", tags: [] }) && JSON.stringify(explorePrefill(overviewSelection)) === JSON.stringify({ mood: "", tags: [] }));
check("聚合列表卡高亮命中标签：标签钻取 / 心情交叉筛选", exploreHighlightTags(tagSelection, defaultFilters).join(",") === "边界感"
  && exploreHighlightTags(moodSelection, { crossFilter: "边界感" }).join(",") === "边界感"
  && exploreHighlightTags(moodSelection, { crossFilter: TAG_UNSET_KEY }).length === 0
  && exploreHighlightTags(untaggedSelection, defaultFilters).length === 0);

console.log("删除后的选中切换与计数联动");
const boundaryPaths = boundaryBase.map((item) => item.path);
const planExploreMiddle = planExcerptDeletion({
  mode: "explore", selectedPath: "e3.md", deletedPath: "e3.md", returnTo: "explore",
  hasSourceBook: false, allPaths: excerpts.map((item) => item.path),
  filteredPaths: boundaryPaths, bookPaths: []
});
check("聚合 Master-Detail 删除选中卡切至相邻下一张", planExploreMiddle.selectedPath === "e4.md" && planExploreMiddle.mode === "explore");
const planExploreLast = planExcerptDeletion({
  mode: "explore", selectedPath: "e8.md", deletedPath: "e8.md", returnTo: "explore",
  hasSourceBook: false, allPaths: excerpts.map((item) => item.path),
  filteredPaths: boundaryPaths, bookPaths: []
});
check("聚合 Master-Detail 删除最后一张切至相邻上一张", planExploreLast.selectedPath === "e4.md" && planExploreLast.mode === "explore");
const planExploreOther = planExcerptDeletion({
  mode: "explore", selectedPath: "e1.md", deletedPath: "e3.md", returnTo: "explore",
  hasSourceBook: false, allPaths: excerpts.map((item) => item.path),
  filteredPaths: boundaryPaths, bookPaths: []
});
check("聚合内删除非选中卡片保持当前选中", planExploreOther.selectedPath === "e1.md" && planExploreOther.mode === "explore");
const planExploreEmpty = planExcerptDeletion({
  mode: "explore", selectedPath: "e6.md", deletedPath: "e6.md", returnTo: "explore",
  hasSourceBook: false, allPaths: ["e6.md"], filteredPaths: ["e6.md"], bookPaths: []
});
check("聚合内删除唯一卡片进入空态（selectedPath=null，仍留在聚合）", planExploreEmpty.selectedPath === null && planExploreEmpty.mode === "explore");
const planExploreDetailNext = planExcerptDeletion({
  mode: "excerpt-detail", selectedPath: "e3.md", deletedPath: "e3.md", returnTo: "explore",
  hasSourceBook: false, allPaths: excerpts.map((item) => item.path),
  filteredPaths: boundaryPaths, bookPaths: []
});
check("从聚合进入独立详情删除后切到聚合结果集内的相邻卡", planExploreDetailNext.selectedPath === "e4.md" && planExploreDetailNext.mode === "excerpt-detail");
const planExploreDetailLast = planExcerptDeletion({
  mode: "excerpt-detail", selectedPath: "e6.md", deletedPath: "e6.md", returnTo: "explore",
  hasSourceBook: false, allPaths: excerpts.map((item) => item.path),
  filteredPaths: ["e6.md"], bookPaths: []
});
check("聚合详情删除最后一张回到聚合钻取空态", planExploreDetailLast.selectedPath === null && planExploreDetailLast.mode === "explore");

const overviewSiblingExcerpts = exploreSiblingExcerpts(excerpts, books, overviewSelection, defaultFilters);
const overviewSiblingPaths = overviewSiblingExcerpts.map((item) => item.path);
const allPathsForOverview = excerpts.map((item) => item.path);
check(
  "总览进入详情：兄弟集合为全部摘抄（与详情翻页一致）",
  overviewSiblingPaths.join(",") === allPathsForOverview.join(",")
);
const planOverviewDetailNext = planExcerptDeletion({
  mode: "excerpt-detail", selectedPath: "e3.md", deletedPath: "e3.md", returnTo: "explore",
  hasSourceBook: false, allPaths: allPathsForOverview,
  filteredPaths: overviewSiblingPaths, bookPaths: []
});
check(
  "总览进入详情删除当前卡：按全部摘抄切到相邻下一张且不退回总览",
  planOverviewDetailNext.selectedPath === "e4.md" && planOverviewDetailNext.mode === "excerpt-detail",
  JSON.stringify(planOverviewDetailNext)
);
const planOverviewDetailLast = planExcerptDeletion({
  mode: "excerpt-detail", selectedPath: "e8.md", deletedPath: "e8.md", returnTo: "explore",
  hasSourceBook: false, allPaths: allPathsForOverview,
  filteredPaths: overviewSiblingPaths, bookPaths: []
});
check(
  "总览进入详情删除末张：切到全部摘抄中的上一张且不退回总览",
  planOverviewDetailLast.selectedPath === "e7.md" && planOverviewDetailLast.mode === "excerpt-detail",
  JSON.stringify(planOverviewDetailLast)
);
const planOverviewDetailOnly = planExcerptDeletion({
  mode: "excerpt-detail", selectedPath: "e6.md", deletedPath: "e6.md", returnTo: "explore",
  hasSourceBook: false, allPaths: ["e6.md"],
  filteredPaths: ["e6.md"], bookPaths: []
});
check(
  "总览进入详情删除唯一卡：无相邻卡时回到聚合总览",
  planOverviewDetailOnly.selectedPath === null && planOverviewDetailOnly.mode === "explore"
);
check(
  "钻取态详情兄弟集合仍限定在当前聚合结果集",
  exploreSiblingExcerpts(excerpts, books, tagSelection, defaultFilters).map((item) => item.path).join(",") === "e1.md,e3.md,e4.md,e8.md"
);

const remaining = excerpts.filter((item) => item.path !== "e6.md");
const afterDeleteMood = aggregateMoods(configuredMoods, remaining);
const afterDeleteTags = aggregateTags(remaining);
const beforeMoodAgg = aggregateMoods(configuredMoods, excerpts);
check("删除后总摘抄数减 1（顶部全部摘抄与概览联动）", remaining.length === excerpts.length - 1);
check("删除唯一未设心情摘抄后未设心情计数归零", beforeMoodAgg.unset.count === 1 && afterDeleteMood.unset.count === 0 && afterDeleteMood.unset.bookCount === 0);
check("删除唯一无标签摘抄后无标签计数归零", tagAgg.untagged.count === 1 && afterDeleteTags.untagged.count === 0 && afterDeleteTags.untagged.bookCount === 0);
check("剩余心情占比随总数重新计算", afterDeleteMood.items.find((item) => item.mood === "治愈")!.share === 29);
check("删除后标签总数不变（被删卡本就无标签）", afterDeleteTags.items.length === tagAgg.items.length);
const remainingBook = book({ name: "认知觉醒", bookKey: "A", excerptCount: remaining.filter((item) => item.bookKey === "A").length });
check("删除后按书计数 / 书籍摘抄计数同步减少", collectExploreBookOptions(exploreBaseExcerpts(remaining, moodSelection), books).length === 2 && remainingBook.excerptCount === 2);
const afterDeleteTagBase = exploreBaseExcerpts(remaining, untaggedSelection);
check("删除后当前无标签钻取基础集为空", afterDeleteTagBase.length === 0);

console.log("");
if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all explore-logic tests passed");
