/**
 * 摘摘主工作区纯逻辑测试：布局档位、顶部导航、筛选、摘抄导航与展示派生。
 * 由 node 原生 TypeScript 类型剥离直接运行。
 */
import {
  WIDE_LAYOUT_MIN_WIDTH,
  NARROW_LAYOUT_MAX_WIDTH,
  activeTopTab,
  buildExcerptNavigation,
  collectMoodOptions,
  countReadingBooks,
  coverPaletteIndex,
  excerptPlaceLabel,
  filterBookExcerpts,
  filterBooks,
  filterExcerpts,
  hasThinkingContent,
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

console.log("");
if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all view-logic tests passed");
