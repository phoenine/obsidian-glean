/**
 * 端到端管线测试：用内存 mock vault 验证
 * 扫描已有书籍/摘抄 → 新建书籍 → 新建摘抄 → 编辑书籍。
 * 由 scripts/test-pipeline.mjs 打包后运行。
 */
import { App, TFile } from "./mocks/obsidian-mock.ts";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import type { ZhaiZhaiSettings } from "../src/types.ts";
import {
  aggregateMoods,
  aggregateTags,
  exploreSelectionForTag,
  filterExploreExcerpts
} from "../src/utils/explore-logic.ts";
import { computeReadingStats } from "../src/utils/stats-logic.ts";

let failures = 0;

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

function includes(content: string, needle: string, name: string): void {
  check(`${name} 包含 ${JSON.stringify(needle.slice(0, 30))}…`, content.includes(needle), `content:\n${content}`);
}

const settings: ZhaiZhaiSettings = {
  booksFolder: "Books",
  excerptsFolder: "读书卡片",
  moods: ["冷静", "警醒", "成长", "认知", "治愈"],
  defaultStatus: "在读",
  includeThinkingCallouts: true,
  includeDataviewSection: true,
  wrapNameInBookBrackets: true,
  homeFile: "Database/藏书阁.base",
  aiModel: { runtime: "disabled", apiBaseUrl: "", apiKey: "", model: "" }
};

const seedBook = `---
start: 2026/05/21
book_key: super-parenting
cover:
name: 分心的孩子这样教
author:
  - 爱德华·哈洛韦尔
description:
score:
category: ADHD
source:
  - IPAD
status: true
---

## 读书卡片

\`\`\`dataviewjs
const current = dv.current();
\`\`\`
`;

const seedExcerpt = `---
created: 2026/04/11
book_key: super-parenting
quote: 优势取向可以带来希望、热情和正向能量，而缺陷取向则会消灭希望、浇熄热情，并让正向能量消失。
book: "[[《分心的孩子这样教》]]"
insight:
chapter: 4
page: 23
tags:
  - ADHD
mood: 冷静
---

## 思考卡片

---

> [!note] Topic
> 
`;

const app = new App({
  "Books/《分心的孩子这样教》.md": seedBook,
  "读书卡片/文章摘要_2026-04-11-11-45-10.md": seedExcerpt
});

const books = new BookService(app, () => settings);
const excerpts = new ExcerptService(app, () => settings);

// ---- 扫描已有数据 ----
console.log("扫描已有书籍与摘抄");
const seeded = books.listBooks();
check("扫描到 1 本书", seeded.length === 1, `got ${seeded.length}`);
check("书名解析", seeded[0].name === "分心的孩子这样教");
check("作者解析为数组", Array.isArray(seeded[0].author) && seeded[0].author[0] === "爱德华·哈洛韦尔");
check("分类解析", seeded[0].category === "ADHD");
check("legacy boolean status 归一化为「读完」", seeded[0].status === "读完");
check("legacy boolean status 保留原始布尔标记（供统计轻标注）", seeded[0].rawStatus === true);
check("摘抄计数为 1", seeded[0].excerptCount === 1, `got ${seeded[0].excerptCount}`);
check("book_key 解析", seeded[0].bookKey === "super-parenting");

const seededExcerpts = excerpts.listExcerpts();
check("扫描到 1 张摘抄卡", seededExcerpts.length === 1);
check("quote 解析", seededExcerpts[0].quote === "优势取向可以带来希望、热情和正向能量，而缺陷取向则会消灭希望、浇熄热情，并让正向能量消失。");
check("chapter/page 解析为数字", seededExcerpts[0].chapter === 4 && seededExcerpts[0].page === 23);
check("tags/mood 解析", seededExcerpts[0].tags?.[0] === "ADHD" && seededExcerpts[0].mood === "冷静");
check("created 解析", seededExcerpts[0].created === "2026/04/11");

// ---- 新建书籍 ----
console.log("新建书籍");
const created = await books.createBook({
  name: "认知觉醒",
  author: ["周岭"],
  description: "开启自我改变的原动力",
  score: "4.8",
  category: "自我管理",
  source: ["Kindle"],
  status: "在读",
  start: "2026/05/22",
  cover: "https://example.com/cover.jpg",
  bookKey: ""
});
check("书籍文件已创建", created instanceof TFile && created.path === "Books/《认知觉醒》.md", created?.path);
const bookContent = await app.vault.read(created);
includes(bookContent, "book_key: ", "书籍 frontmatter");
includes(bookContent, "name: 认知觉醒", "书籍 frontmatter");
includes(bookContent, "score: 4.8", "书籍 frontmatter");
includes(bookContent, "  - 周岭", "作者列表");
includes(bookContent, "## 读书卡片", "读书卡片标题");
includes(bookContent, "```dataviewjs", "dataview 围栏");
includes(bookContent, 'dv.pages(\'"读书卡片"\')', "dataview 指向摘抄目录");
check("dataview 模板无残留占位符", !bookContent.includes("{{EXCERPTS_FOLDER}}"));
check("封面 URL 保留", bookContent.includes("cover: https://example.com/cover.jpg"));

const generatedKey = /book_key: ([A-F0-9]{32})/.exec(bookContent);
check("自动生成 32 位大写 book_key", generatedKey !== null, `key=${generatedKey?.[1]}`);

// 同名书籍重复创建应拒绝
const dup = await books.createBook({
  name: "认知觉醒", author: [], description: "", score: "", category: "",
  source: [], status: "在读", start: "2026/05/22", cover: "", bookKey: ""
});
check("同名书籍不会重复创建", dup === null);

// ---- 新建摘抄 ----
console.log("新建摘抄");
const newBook = books.getBookByPath("Books/《认知觉醒》.md");
check("能通过路径找到新书", newBook !== null);
const excerptFile = await excerpts.createExcerpt({
  book: newBook!,
  quote: "真正的觉醒是一种发自内心的渴望。",
  chapter: "1",
  page: "12",
  insight: "行动是消除焦虑的良药",
  tags: ["觉醒", "行动"],
  mood: "成长"
});
check("摘抄文件已创建", excerptFile instanceof TFile && excerptFile.path.startsWith("读书卡片/文章摘要_"), excerptFile?.path);
const excerptContent = await app.vault.read(excerptFile);
includes(excerptContent, "quote: 真正的觉醒是一种发自内心的渴望。", "摘抄 frontmatter");
includes(excerptContent, "book: \"[[《认知觉醒》]]\"", "书签 wikilink");
includes(excerptContent, "  - 觉醒", "标签列表");
includes(excerptContent, "mood: 成长", "心情");
includes(excerptContent, "chapter: 1", "章节");
includes(excerptContent, "page: 12", "页码");
includes(excerptContent, "## 思考卡片", "思考卡片标题");
includes(excerptContent, "> [!note] Topic", "callout 骨架");

// ---- 扫描结果 ----
console.log("再次扫描");
const afterCreate = books.listBooks();
check("现在有 2 本书", afterCreate.length === 2);
const createdBook = afterCreate.find((book) => book.bookKey === generatedKey?.[1]);
check("新书摘抄计数为 1", createdBook?.excerptCount === 1, `got ${createdBook?.excerptCount}`);
const allExcerpts = excerpts.listExcerpts();
check("现在有 2 张摘抄卡", allExcerpts.length === 2);
check("按时间倒序（新卡在前）", allExcerpts[0].path === excerptFile.path);

// ---- 思考卡片 ----
console.log("思考卡片（创建 / 读取 / 写回）");
const thinkingFile = await excerpts.createExcerpt({
  book: newBook!,
  quote: "思考卡片联动测试。",
  chapter: "", page: "", insight: "", tags: [], mood: ""
}, {
  topic: "觉醒需要练习",
  initial: "我以为是顿悟",
  kid: "像学骑车",
  gap: "元认知是什么",
  analogy: "拉开窗帘",
  final: "刻意练习可得"
});
const thinkingContent = await app.vault.read(thinkingFile);
includes(thinkingContent, "> [!note] Topic\n> 觉醒需要练习", "思考卡片 topic 写入 callout");
includes(thinkingContent, "> [!success] Final Explanation\n> 刻意练习可得", "思考卡片 final 写入 callout");
check("思考卡片不残留空骨架", !thinkingContent.includes("> \n\n---\n\n## "));

const readBack = await excerpts.readThinkingCard(thinkingFile);
check("readThinkingCard 读回 topic", readBack.topic === "觉醒需要练习");
check("readThinkingCard 读回 analogy", readBack.analogy === "拉开窗帘");
check("readThinkingCard 读回 final", readBack.final === "刻意练习可得");

// 更新已有摘抄的思考卡片
await excerpts.writeThinkingCard(thinkingFile, {
  topic: "更新后的主题",
  initial: "", kid: "", gap: "", analogy: "", final: ""
});
const updatedContent = await app.vault.read(thinkingFile);
includes(updatedContent, "> [!note] Topic\n> 更新后的主题", "writeThinkingCard 更新 topic");
includes(updatedContent, "quote: 思考卡片联动测试。", "writeThinkingCard 保留 frontmatter");
check("writeThinkingCard 清空旧内容", !updatedContent.includes("刻意练习可得"));
const readUpdated = await excerpts.readThinkingCard(thinkingFile);
check("写回后可读回新内容", readUpdated.topic === "更新后的主题" && readUpdated.final === "");

console.log("教练点评写入摘抄文末");
await excerpts.writeCoachReview(thinkingFile, {
  score: 4,
  praise: "类比已经落地。",
  gaps: "知识缺口还可以再具体一点。",
  questions: ["修补具体是补哪一块？"]
});
const reviewedContent = await app.vault.read(thinkingFile);
includes(reviewedContent, "> [!quote] 教练点评", "点评 callout 标题");
includes(reviewedContent, "> ★★★★☆", "五档星标");
includes(reviewedContent, "> **亮点**", "亮点小标题");
includes(reviewedContent, "> 类比已经落地。", "点评亮点");
check("点评在思考卡片之后", reviewedContent.indexOf("## 思考卡片") < reviewedContent.indexOf("教练点评"));
const notes = await excerpts.readExcerptNotes(thinkingFile);
check("readExcerptNotes 读回分数", notes.review?.score === 4);
check("readExcerptNotes 读回亮点", notes.review?.praise === "类比已经落地。");
await excerpts.writeThinkingCard(thinkingFile, {
  topic: "写思考后点评还在",
  initial: "", kid: "", gap: "", analogy: "", final: ""
});
const afterThinkingWrite = await app.vault.read(thinkingFile);
includes(afterThinkingWrite, "> [!quote] 教练点评", "更新思考卡片后点评仍在");
includes(afterThinkingWrite, "> ★★★★☆", "更新思考卡片后星标仍在");
includes(afterThinkingWrite, "> 写思考后点评还在", "更新思考卡片后主题已改");

// 从真实 KnowledgeOS 骨架文件读取空思考卡
const realExcerpt = await excerpts.createExcerpt({
  book: newBook!,
  quote: "骨架测试。",
  chapter: "", page: "", insight: "", tags: [], mood: ""
});
const realEmpty = await excerpts.readThinkingCard(realExcerpt);
check("空骨架读回全空字段", realEmpty.topic === "" && realEmpty.kid === "" && realEmpty.final === "");

// ---- 路径路由辅助 ----
console.log("路径路由辅助（数据层）");
check("isBookPath 识别书籍目录", books.isBookPath("Books/《认知觉醒》.md") === true);
check("isBookPath 拒绝摘抄目录", books.isBookPath("读书卡片/文章摘要_x.md") === false);
check("isExcerptPath 识别摘抄目录", excerpts.isExcerptPath("读书卡片/文章摘要_x.md") === true);
check("isExcerptPath 拒绝书籍目录", excerpts.isExcerptPath("Books/《认知觉醒》.md") === false);
const byFile = excerpts.getExcerptByFile(excerptFile);
check("getExcerptByFile 解析单个摘抄", byFile !== null && byFile.quote === "真正的觉醒是一种发自内心的渴望。");
check("getExcerptByFile 拒绝非摘抄文件", excerpts.getExcerptByFile(new TFile("Books/《认知觉醒》.md", "《认知觉醒》", "md", "《认知觉醒》.md")) === null);

// ---- 更新摘抄 quote / insight ----
console.log("更新摘抄 quote / insight");
await excerpts.updateExcerptFields(excerptFile, { quote: "更新后的摘抄内容。", insight: "更新后的感悟" });
const updatedExcerptContent = await app.vault.read(excerptFile);
includes(updatedExcerptContent, "quote: 更新后的摘抄内容。", "quote 已更新");
includes(updatedExcerptContent, "insight: 更新后的感悟", "insight 已更新");
includes(updatedExcerptContent, "book_key: ", "book_key 保留");
includes(updatedExcerptContent, "## 思考卡片", "正文思考卡片保留");
const reParsed = excerpts.getExcerptByFile(excerptFile);
check("更新后重新解析", reParsed?.quote === "更新后的摘抄内容。" && reParsed?.insight === "更新后的感悟");

// ---- 标签归一化解析 ----
console.log("标签归一化解析");
const taggedExcerptFile = await excerpts.createExcerpt({
  book: newBook!,
  quote: "带井号的标签测试。",
  chapter: "", page: "", insight: "", tags: ["# 觉醒", "  行动  ", "# ", "成长"], mood: "认知"
});
const parsedTagged = excerpts.getExcerptByFile(taggedExcerptFile);
check(
  "parseExcerpt 归一化前导 # 与空格并过滤空标签",
  parsedTagged?.tags?.join(",") === "觉醒,行动,成长",
  `tags=${JSON.stringify(parsedTagged?.tags)}`
);
check("标签归一化不改写底层 frontmatter", (await app.vault.read(taggedExcerptFile)).includes("  - \"# 觉醒\""));

// ---- 删除摘抄 ----
console.log("删除摘抄（FileManager.trashFile + 计数同步）");
const deleteTarget = await excerpts.createExcerpt({
  book: newBook!,
  quote: "待删除的摘抄卡片。",
  chapter: "2", page: "18", insight: "待删除的感悟", tags: ["清理"], mood: "冷静"
});
const deleteBookKey = newBook!.bookKey;
const beforeDeleteAll = excerpts.listExcerpts();
const beforeDeleteBook = books.getBookByKey(deleteBookKey);
const bookNoteBeforeDelete = await app.vault.read(newBook!.file);
check("删除前全部摘抄包含目标卡片", beforeDeleteAll.some((item) => item.path === deleteTarget.path));
check(
  "删除前书籍摘抄计数包含目标卡片",
  (beforeDeleteBook?.excerptCount ?? 0) === beforeDeleteAll.filter((item) => item.bookKey === deleteBookKey).length
);
const trashedBefore = app.fileManager.trashedPaths.length;
await excerpts.deleteExcerpt(deleteTarget);
check(
  "deleteExcerpt 通过 FileManager.trashFile 删除",
  app.fileManager.trashedPaths.length === trashedBefore + 1
    && app.fileManager.trashedPaths[app.fileManager.trashedPaths.length - 1] === deleteTarget.path
);
check(
  "删除后文件从 vault 移除",
  app.vault.getAbstractFileByPath(deleteTarget.path) === null
    && !app.vault.getFiles().some((file) => file.path === deleteTarget.path)
);
const afterDeleteAll = excerpts.listExcerpts();
check("删除后全部摘抄列表不再包含目标卡片", !afterDeleteAll.some((item) => item.path === deleteTarget.path));
check(
  "删除后按书摘抄列表移除目标卡片",
  excerpts.listExcerptsForBook(deleteBookKey).every((item) => item.path !== deleteTarget.path)
);
const afterDeleteBook = books.getBookByKey(deleteBookKey);
check(
  "删除后书籍摘抄计数同步减少",
  afterDeleteBook?.excerptCount === (beforeDeleteBook?.excerptCount ?? 0) - 1,
  `before=${beforeDeleteBook?.excerptCount} after=${afterDeleteBook?.excerptCount}`
);
check(
  "重建服务重新扫描不复活已删卡片",
  new ExcerptService(app, () => settings).listExcerpts().every((item) => item.path !== deleteTarget.path)
    && new BookService(app, () => settings).getBookByKey(deleteBookKey)?.excerptCount === afterDeleteBook?.excerptCount
);
check("删除摘抄不改写书籍笔记（dataviewjs 动态查询）", (await app.vault.read(newBook!.file)) === bookNoteBeforeDelete);

const trashCountBeforeGuards = app.fileManager.trashedPaths.length;
let rejectedBookDelete = false;
try {
  await excerpts.deleteExcerpt(newBook!.file);
} catch {
  rejectedBookDelete = true;
}
check(
  "拒绝删除非摘抄目录文件且不调用 trashFile",
  rejectedBookDelete && app.fileManager.trashedPaths.length === trashCountBeforeGuards
);
let rejectedMissingDelete = false;
try {
  await excerpts.deleteExcerpt(new TFile("读书卡片/不存在.md", "不存在", "md", "不存在.md"));
} catch {
  rejectedMissingDelete = true;
}
check(
  "拒绝删除不存在文件且不调用 trashFile",
  rejectedMissingDelete && app.fileManager.trashedPaths.length === trashCountBeforeGuards
);

// ---- 编辑书籍 ----
console.log("编辑书籍");
const toEdit = books.getBookByKey("super-parenting")!;
await books.updateBook(toEdit.file, {
  name: "分心的孩子这样教",
  author: ["爱德华·哈洛韦尔"],
  description: "帮助分心儿童与家庭",
  score: "4.2",
  category: "ADHD",
  source: ["IPAD"],
  status: "读完",
  start: "2026/05/21",
  cover: "",
  bookKey: "super-parenting"
});
const editedContent = await app.vault.read(toEdit.file);
includes(editedContent, "score: 4.2", "编辑后评分更新");
includes(editedContent, "status: 读完", "编辑后状态更新");
includes(editedContent, "description: 帮助分心儿童与家庭", "编辑后简介更新");
includes(editedContent, "## 读书卡片", "编辑后正文保留");
includes(editedContent, "const current = dv.current();", "编辑后 dataviewjs 正文保留");

const edited = books.getBookByKey("super-parenting");
check("编辑后重新解析", edited?.score === 4.2 && edited?.status === "读完");

// ---- 关闭 callout/dataview 开关 ----
console.log("开关关闭时");
const minimalSettings = { ...settings, includeThinkingCallouts: false, includeDataviewSection: false };
const booksMin = new BookService(app, () => minimalSettings);
const excerptsMin = new ExcerptService(app, () => minimalSettings);
const minimalBook = await booksMin.createBook({
  name: "极简主义", author: [], description: "", score: "", category: "",
  source: [], status: "在读", start: "2026/05/22", cover: "", bookKey: ""
});
const minimalBookContent = await app.vault.read(minimalBook!);
check("不写入 dataview 区块", !minimalBookContent.includes("dataviewjs"));
const minimalExcerpt = await excerptsMin.createExcerpt({
  book: booksMin.getBookByPath("Books/《极简主义》.md")!,
  quote: "少即是多。",
  chapter: "", page: "", insight: "", tags: [], mood: ""
});
const minimalExcerptContent = await app.vault.read(minimalExcerpt);
check("不写入 callout 骨架", !minimalExcerptContent.includes("思考卡片"));

// ---- 聚合浏览派生与删除联动（真实服务扫描） ----
console.log("聚合浏览派生与删除联动（真实服务扫描）");
const aggTarget = await excerpts.createExcerpt({
  book: books.getBookByPath("Books/《极简主义》.md")!,
  quote: "聚合联动摘抄。",
  chapter: "", page: "", insight: "", tags: ["# 聚合标签", "聚合标签"], mood: "治愈"
});
const aggBeforeAll = excerpts.listExcerpts();
const aggBeforeExcerpt = aggBeforeAll.find((item) => item.path === aggTarget.path);
const aggBeforeTags = aggregateTags(aggBeforeAll);
const aggBeforeMoods = aggregateMoods(settings.moods, aggBeforeAll);
const aggBookKey = books.getBookByPath("Books/《极简主义》.md")!.bookKey;
const aggBeforeBookCount = books.getBookByKey(aggBookKey)?.excerptCount ?? 0;
const aggTagBefore = aggBeforeTags.items.find((item) => item.tag === "聚合标签");
const healingBefore = aggBeforeMoods.items.find((item) => item.mood === "治愈")?.count ?? 0;
check("新建摘抄解析后标签去 # 并去重", aggBeforeExcerpt?.tags?.join(",") === "聚合标签");
check("聚合标签计数 1 / 跨 1 本书", aggTagBefore?.count === 1 && aggTagBefore?.bookCount === 1);
const aggTagSelection = exploreSelectionForTag("聚合标签")!;
check(
  "按标签聚合钻取命中新建摘抄",
  filterExploreExcerpts(
    aggBeforeAll,
    books.listBooks(),
    aggTagSelection,
    { search: "", bookFilter: "all", crossFilter: "all", sort: "newest" }
  ).map((item) => item.path).join(",") === aggTarget.path
);
await excerpts.deleteExcerpt(aggTarget);
const aggAfterAll = excerpts.listExcerpts();
const aggAfterTags = aggregateTags(aggAfterAll);
const aggAfterMoods = aggregateMoods(settings.moods, aggAfterAll);
const aggAfterBookCount = books.getBookByKey(aggBookKey)?.excerptCount ?? 0;
check("删除后聚合标签消失", !aggAfterTags.items.some((item) => item.tag === "聚合标签"));
check("删除后治愈心情计数减 1", (aggAfterMoods.items.find((item) => item.mood === "治愈")?.count ?? 0) === healingBefore - 1);
check("删除后全部摘抄与书籍计数同步减少", aggAfterAll.length === aggBeforeAll.length - 1 && aggAfterBookCount === aggBeforeBookCount - 1);
check(
  "删除后标签聚合钻取结果为空",
  filterExploreExcerpts(
    aggAfterAll,
    books.listBooks(),
    aggTagSelection,
    { search: "", bookFilter: "all", crossFilter: "all", sort: "newest" }
  ).length === 0
);

// ---- 读书统计派生（真实服务扫描 + 正文读取） ----
console.log("读书统计派生（真实服务扫描 + 正文读取）");
await app.vault.create(
  "Books/《旧版布尔状态书》.md",
  "---\nname: 旧版布尔状态书\nbook_key: legacy-bool-status\nstatus: true\ncategory: 统计\nstart: 2025/03/01\n---\n"
);
const statsBooks = books.listBooks();
const statsExcerpts = excerpts.listExcerpts();
const statsNotes = new Map<string, { thinking?: { topic: string; initial: string; kid: string; gap: string; analogy: string; final: string }; review?: { score: number; praise: string; gaps: string; questions: string[] } | null }>();
for (const item of statsExcerpts) {
  statsNotes.set(item.path, await excerpts.readExcerptNotes(item.file));
}
const readingStats = computeReadingStats({
  books: statsBooks,
  excerpts: statsExcerpts,
  configuredMoods: settings.moods,
  today: new Date(),
  notesByPath: statsNotes
});
check("统计识别旧版布尔状态归一化标注", readingStats.legacyBoolStatusCount === 1, `got ${readingStats.legacyBoolStatusCount}`);
check("统计总数与扫描结果一致", readingStats.totalEx === statsExcerpts.length && readingStats.totalBooks === statsBooks.length);
check("统计读到思考卡完成率", readingStats.thinkingAnyCount >= 1 && readingStats.thinkingRate > 0);
check("统计读到教练点评与平均星级", readingStats.reviewedCount >= 1 && readingStats.avgCoachScore !== null);
check("统计分布与标签摘要非空", readingStats.categoryItems.length > 0 && readingStats.topTags.length > 0 && readingStats.heatmap.cells.length > 0);

console.log("");
if (failures > 0) {
  console.error(`${failures} pipeline test(s) failed`);
  process.exit(1);
}
console.log("all pipeline tests passed");
