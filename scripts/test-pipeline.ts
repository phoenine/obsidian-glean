/**
 * 端到端管线测试：用内存 mock vault 验证
 * 扫描已有书籍/摘抄 → 新建书籍 → 新建摘抄 → 编辑书籍。
 * 由 scripts/test-pipeline.mjs 打包后运行。
 */
import { App, TFile, TFolder } from "./mocks/obsidian-mock.ts";
import { parse as parseYaml } from "yaml";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { normalizeSettings } from "../src/settings.ts";
import type { ExcerptFieldUpdates, ZhaiZhaiSettings } from "../src/types.ts";
import { validateFolderPath } from "../src/utils/folder-path.ts";
import { ensureVaultFolder } from "../src/utils/vault-folders.ts";
import { ExcerptEditSessionStore, validateExcerptEditSession } from "../src/utils/excerpt-edit.ts";
import { ExcerptSaveConflictError } from "../src/utils/excerpt-frontmatter.ts";
import {
  aggregateMoods,
  aggregateTags,
  exploreSelectionForTag,
  filterExploreExcerpts
} from "../src/utils/explore-logic.ts";
import { computeReadingStats } from "../src/utils/stats-logic.ts";
import { filterExcerpts } from "../src/utils/view-logic.ts";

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
  moodColors: {
    "冷静": "#3e84e6",
    "警醒": "#e35c5c",
    "成长": "#d9941e",
    "认知": "#9b62cc",
    "治愈": "#269ea1"
  },
  defaultStatus: "在读",
  bookCardsMode: "embed",
  includeDataviewSection: true,
  wrapNameInBookBrackets: true,
  homeFile: "",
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
includes(bookContent, "```zhaizhai-book", "内置卡片块围栏");
includes(bookContent, "sort: random", "内置卡片块默认随机排序");
check("默认新书不写入 dataviewjs 模板", !bookContent.includes("dataviewjs") && !bookContent.includes("{{EXCERPTS_FOLDER}}"));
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
check("摘抄文件已创建", excerptFile instanceof TFile && excerptFile.path.startsWith("读书卡片/摘抄_"), excerptFile?.path);
const excerptContent = await app.vault.read(excerptFile);
includes(excerptContent, "quote: 真正的觉醒是一种发自内心的渴望。", "摘抄 frontmatter");
includes(excerptContent, "book: \"[[《认知觉醒》]]\"", "书签 wikilink");
includes(excerptContent, "  - 觉醒", "标签列表");
includes(excerptContent, "mood: 成长", "心情");
includes(excerptContent, "chapter: 1", "章节");
includes(excerptContent, "page: 12", "页码");
check("新建摘抄默认不预写空的思考卡片", !excerptContent.includes("## 思考卡片") && !excerptContent.includes("> [!note] Topic"), excerptContent);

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

// 新建摘抄不预写空骨架；写思考卡按需写入（无内容不新增、有内容保持既有六区块格式）
const realExcerpt = await excerpts.createExcerpt({
  book: newBook!,
  quote: "骨架测试。",
  chapter: "", page: "", insight: "", tags: [], mood: ""
});
const realExcerptContent = await app.vault.read(realExcerpt);
check("新建摘抄正文无思考卡片", !realExcerptContent.includes("## 思考卡片") && !realExcerptContent.includes("> [!note] Topic"), realExcerptContent);
const realEmpty = await excerpts.readThinkingCard(realExcerpt);
check("空骨架读回全空字段", realEmpty.topic === "" && realEmpty.kid === "" && realEmpty.final === "");
const emptyCard = { topic: "", initial: "", kid: "", gap: "", analogy: "", final: "" };
await excerpts.writeThinkingCard(realExcerpt, emptyCard);
check("writeThinkingCard 空内容不向新笔记写入空骨架", !(await app.vault.read(realExcerpt)).includes("## 思考卡片"));
await excerpts.writeThinkingCard(realExcerpt, { ...emptyCard, topic: "按需写入的主题" });
const onDemandContent = await app.vault.read(realExcerpt);
includes(onDemandContent, "> [!note] Topic\n> 按需写入的主题", "writeThinkingCard 按需写入主题");
includes(onDemandContent, "> [!abstract] Initial Understanding\n> ", "按需写入保持六区块既有格式");
includes(onDemandContent, "> [!success] Final Explanation\n> ", "按需写入包含最终解释区块");
check("按需写入保留 frontmatter", onDemandContent.includes("quote: 骨架测试。") && onDemandContent.includes("book_key: "), onDemandContent);
check("按需写入后可读回内容", (await excerpts.readThinkingCard(realExcerpt)).topic === "按需写入的主题");
await excerpts.writeThinkingCard(realExcerpt, emptyCard);
check("已有思考卡片区块的笔记写空卡仍保留既有区块", (await app.vault.read(realExcerpt)).includes("## 思考卡片"));

// 带部分思考内容的新建摘抄仍写入完整六区块格式
const partialThinkingFile = await excerpts.createExcerpt({
  book: newBook!,
  quote: "部分思考内容。",
  chapter: "", page: "", insight: "", tags: [], mood: ""
}, { ...emptyCard, topic: "只填主题" });
const partialThinkingContent = await app.vault.read(partialThinkingFile);
includes(partialThinkingContent, "## 思考卡片", "带思考内容时写入标题");
includes(partialThinkingContent, "> [!note] Topic\n> 只填主题", "带思考内容时写入字段内容");
includes(partialThinkingContent, "> [!abstract] Initial Understanding\n> ", "带思考内容时保持完整六区块格式");

// 旧笔记兼容：已有空骨架可正常读取，编辑保存后保持既有行为
const oldSkeletonFile = app.vault.getAbstractFileByPath("读书卡片/文章摘要_2026-04-11-11-45-10.md") as TFile;
const oldSkeletonCard = await excerpts.readThinkingCard(oldSkeletonFile);
check("存量旧骨架笔记可正常读取", oldSkeletonCard.topic === "" && oldSkeletonCard.final === "");
await excerpts.writeThinkingCard(oldSkeletonFile, { ...emptyCard, topic: "旧笔记新主题" });
const oldSkeletonContent = await app.vault.read(oldSkeletonFile);
includes(oldSkeletonContent, "> [!note] Topic\n> 旧笔记新主题", "旧骨架笔记编辑保存写入新内容");
check("旧骨架笔记编辑保留原 frontmatter", oldSkeletonContent.includes("quote: 优势取向可以带来希望"), oldSkeletonContent);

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
check("无思考卡片的新摘抄更新属性后不新增空骨架", !updatedExcerptContent.includes("## 思考卡片"), updatedExcerptContent);
const reParsed = excerpts.getExcerptByFile(excerptFile);
check("更新后重新解析", reParsed?.quote === "更新后的摘抄内容。" && reParsed?.insight === "更新后的感悟");

// ---- 更新摘抄属性（章节 / 页码 / 标签 / 心情），保留其他 fm 与正文 ----
console.log("更新摘抄属性（章节 / 页码 / 标签 / 心情）");
const editableBody = [
  "## 思考卡片",
  "",
  "> [!note] Topic",
  "> 编辑字段不改正文",
  "",
  "> [!quote] 教练点评",
  "> ★★★★☆",
  "> **亮点**",
  "> 保留点评",
  "",
  "## 读书卡片",
  "",
  "```dataviewjs",
  "const current = dv.current();",
  "```",
  ""
].join("\n");
const editableContent = [
  "---",
  "created: 2026/04/12",
  "book_key: super-parenting",
  "quote: 编辑前原文",
  'book: "[[《分心的孩子这样教》]]"',
  "insight: 编辑前感悟",
  "chapter: 1",
  "page: 2",
  "tags:",
  "  - 旧标签",
  "mood: 冷静",
  "custom_field: keep-me",
  "---",
  "",
  editableBody
].join("\n");
const editableFile = await app.vault.create("读书卡片/文章摘要_2026-04-12-10-00-00.md", editableContent);
const editableExcerpt = excerpts.getExcerptByFile(editableFile);
check("属性编辑样本解析", editableExcerpt?.chapter === 1 && editableExcerpt?.page === 2 && editableExcerpt?.mood === "冷静");
const moodStatsBefore = aggregateMoods(settings.moods, excerpts.listExcerpts());
const tagStatsBefore = aggregateTags(excerpts.listExcerpts());
const readingStatsBefore = computeReadingStats({
  books: books.listBooks(),
  excerpts: excerpts.listExcerpts(),
  configuredMoods: settings.moods,
  today: new Date()
});

await excerpts.updateExcerptFields(editableFile, {
  quote: "编辑后原文",
  insight: "编辑后感悟",
  chapter: "7",
  page: 89,
  tags: ["# 新标签", "新标签", " 行动 ", "", "# "],
  mood: "治愈"
});
const attrUpdatedContent = await app.vault.read(editableFile);
includes(attrUpdatedContent, "quote: 编辑后原文", "属性更新后 quote");
includes(attrUpdatedContent, "insight: 编辑后感悟", "属性更新后 insight");
includes(attrUpdatedContent, "chapter: 7", "属性更新后章节");
includes(attrUpdatedContent, "page: 89", "属性更新后页码");
includes(attrUpdatedContent, "  - 新标签", "属性更新后标签归一化且无 #");
includes(attrUpdatedContent, "  - 行动", "属性更新后第二个标签");
check(
  "属性更新后标签无 # 前缀且去重",
  !attrUpdatedContent.includes("# 新标签") && attrUpdatedContent.split("\n").filter((line) => line.trim() === "- 新标签").length === 1,
  attrUpdatedContent
);
includes(attrUpdatedContent, "mood: 治愈", "属性更新后心情");
includes(attrUpdatedContent, "custom_field: keep-me", "属性更新保留未知 frontmatter 字段");
check("属性更新保留正文（思考卡 / 教练点评 / dataviewjs）", attrUpdatedContent.endsWith(editableBody), attrUpdatedContent);
const orderKeys = ["created:", "book_key:", "quote:", "book:", "insight:", "chapter:", "page:", "tags:", "mood:", "custom_field:"];
const orderIndexes = orderKeys.map((key) => attrUpdatedContent.indexOf(`\n${key}`));
check(
  "属性更新保持 KnowledgeOS 字段顺序且未知字段在后",
  orderIndexes.every((index) => index > 0) && orderIndexes.every((index, i) => i === 0 || index > orderIndexes[i - 1]),
  `indexes=${orderIndexes.join(",")}`
);
const attrUpdatedExcerpt = excerpts.getExcerptByFile(editableFile);
check(
  "属性更新后 parseExcerpt 读回数字 / 数组 / 字符串",
  attrUpdatedExcerpt?.chapter === 7
    && attrUpdatedExcerpt?.page === 89
    && attrUpdatedExcerpt?.tags?.join(",") === "新标签,行动"
    && attrUpdatedExcerpt?.mood === "治愈",
  JSON.stringify(attrUpdatedExcerpt && {
    chapter: attrUpdatedExcerpt.chapter,
    page: attrUpdatedExcerpt.page,
    tags: attrUpdatedExcerpt.tags,
    mood: attrUpdatedExcerpt.mood
  })
);

const moodStatsAfter = aggregateMoods(settings.moods, excerpts.listExcerpts());
const tagStatsAfter = aggregateTags(excerpts.listExcerpts());
const readingStatsAfter = computeReadingStats({
  books: books.listBooks(),
  excerpts: excerpts.listExcerpts(),
  configuredMoods: settings.moods,
  today: new Date()
});
const moodCount = (stats: typeof moodStatsBefore, mood: string): number =>
  stats.items.find((item) => item.mood === mood)?.count ?? 0;
check(
  "心情更新后聚合计数重新派生",
  moodCount(moodStatsAfter, "治愈") === moodCount(moodStatsBefore, "治愈") + 1
    && moodCount(moodStatsAfter, "冷静") === moodCount(moodStatsBefore, "冷静") - 1
);
check(
  "标签更新后聚合重新派生",
  !tagStatsAfter.items.some((item) => item.tag === "旧标签")
    && tagStatsAfter.items.find((item) => item.tag === "新标签")?.count === 1
    && (tagStatsBefore.items.find((item) => item.tag === "旧标签")?.count ?? 0) === 1
);
const statsMoodCount = (stats: typeof readingStatsBefore, key: string): number =>
  stats.moodRows.find((row) => row.key === key)?.count ?? 0;
check(
  "统计页心情分布重新派生",
  statsMoodCount(readingStatsAfter, "治愈") === statsMoodCount(readingStatsBefore, "治愈") + 1
    && statsMoodCount(readingStatsAfter, "冷静") === statsMoodCount(readingStatsBefore, "冷静") - 1
);
check(
  "筛选按新心情命中更新后的摘抄",
  filterExcerpts(excerpts.listExcerpts(), { query: "", bookFilter: "all", moodFilter: "治愈" })
    .some((item) => item.path === editableFile.path)
    && !filterExcerpts(excerpts.listExcerpts(), { query: "", bookFilter: "all", moodFilter: "冷静" })
      .some((item) => item.path === editableFile.path)
);

// 仅更新部分字段时其余字段保持不变
await excerpts.updateExcerptFields(editableFile, { chapter: "8" });
const partialExcerpt = excerpts.getExcerptByFile(editableFile);
check(
  "部分更新只改动提供的字段",
  partialExcerpt?.chapter === 8
    && partialExcerpt?.page === 89
    && partialExcerpt?.quote === "编辑后原文"
    && partialExcerpt?.insight === "编辑后感悟"
    && partialExcerpt?.tags?.join(",") === "新标签,行动"
    && partialExcerpt?.mood === "治愈"
);

// 清空属性字段
await excerpts.updateExcerptFields(editableFile, {
  quote: "清空属性后的原文",
  insight: "",
  chapter: "",
  page: null,
  tags: [],
  mood: ""
});
const clearedContent = await app.vault.read(editableFile);
includes(clearedContent, "\nchapter:\n", "清空章节写成空值");
includes(clearedContent, "\npage:\n", "清空页码写成空值");
includes(clearedContent, "\ntags:\n", "清空标签写成空值");
includes(clearedContent, "\nmood:\n", "清空心情写成空值");
check("清空字段不产生 null / undefined 字符串", !clearedContent.includes("null") && !clearedContent.includes("undefined"), clearedContent);
check("清空字段后正文与未知字段仍保留", clearedContent.endsWith(editableBody) && clearedContent.includes("custom_field: keep-me"));
const clearedExcerpt = excerpts.getExcerptByFile(editableFile);
check(
  "清空字段后 parseExcerpt 读回空值",
  clearedExcerpt?.chapter === undefined
    && clearedExcerpt?.page === undefined
    && clearedExcerpt?.tags === undefined
    && clearedExcerpt?.mood === undefined
    && clearedExcerpt?.insight === undefined,
  JSON.stringify(clearedExcerpt && {
    chapter: clearedExcerpt.chapter,
    page: clearedExcerpt.page,
    tags: clearedExcerpt.tags,
    mood: clearedExcerpt.mood,
    insight: clearedExcerpt.insight
  })
);

// 非法输入拒绝且不落盘
async function rejectsExcerptUpdate(name: string, updates: ExcerptFieldUpdates): Promise<void> {
  const before = await app.vault.read(editableFile);
  let rejected = false;
  try {
    await excerpts.updateExcerptFields(editableFile, updates);
  } catch {
    rejected = true;
  }
  check(name, rejected && (await app.vault.read(editableFile)) === before);
}
await rejectsExcerptUpdate("拒绝非法章节输入 abc", { chapter: "abc" });
await rejectsExcerptUpdate("拒绝负数页码输入", { page: "-1" });
await rejectsExcerptUpdate("拒绝小数页码输入", { page: "1.5" });
await rejectsExcerptUpdate("拒绝空 quote 写回", { quote: "   " });

// ---- 旧卡旧值保留 / YAML 未知结构 / 缓存缺失滞后 / 冲突检测 / 解析失败拒写 ----
console.log("旧卡旧值只改心情不丢数据（保留原始 YAML）");
function parseFrontmatterObject(content: string): Record<string, unknown> {
  const lines = content.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (!/^---[ \t]*$/.test(lines[0] ?? "")) return {};
  let closing = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^---[ \t]*$/.test(lines[i])) {
      closing = i;
      break;
    }
  }
  if (closing === -1) return {};
  return parseYaml(lines.slice(1, closing).join("\n")) as Record<string, unknown>;
}
const oldCardBody = [
  "## 思考卡片",
  "",
  "> [!note] Topic",
  "> 旧卡正文保留",
  "",
  "> [!quote] 教练点评",
  "> ★★★★☆",
  ""
].join("\n");
const oldCardContent = [
  "---",
  "created: 2026/04/13",
  "book_key: super-parenting",
  "quote: 旧卡原文",
  'book: "[[《分心的孩子这样教》]]"',
  "insight: 旧卡感悟",
  "chapter: 序章",
  "page: iv",
  "tags:",
  "  - A，B",
  "mood: 冷静",
  "custom_map:",
  "  author: 某人",
  '  note: "A #B"',
  "  meta:",
  "    year: 2024",
  "custom_objects:",
  "  - name: alpha",
  '    val: "001"',
  "    tags:",
  '      - "平静 #1"',
  "  - name: beta",
  "    deep:",
  "      flag: true",
  "---",
  "",
  oldCardBody
].join("\n");
const oldCardFile = await app.vault.create("读书卡片/文章摘要_2026-04-13-09-00-00.md", oldCardContent);
const oldCardSnapshot = await excerpts.readExcerptEditSnapshot(oldCardFile);
check(
  "实时快照读到旧卡非数字章节 / 页码与单标签含逗号",
  oldCardSnapshot.chapter === "序章"
    && oldCardSnapshot.page === "iv"
    && JSON.stringify(oldCardSnapshot.tags) === JSON.stringify(["A，B"]),
  JSON.stringify(oldCardSnapshot)
);
const oldCardStore = new ExcerptEditSessionStore();
const oldCardSession = oldCardStore.open(oldCardFile.path, oldCardSnapshot);
check(
  "旧卡编辑草稿回显原始旧值（不被控件静默清空）",
  oldCardSession.draft.chapter === "序章"
    && oldCardSession.draft.page === "iv"
    && oldCardSession.draft.tags === "A，B",
  JSON.stringify(oldCardSession.draft)
);
oldCardSession.draft.mood = "治愈";
const oldCardChanges = validateExcerptEditSession(oldCardSession);
check(
  "旧卡只改心情时仅提交 mood 字段",
  oldCardChanges.ok
    && oldCardChanges.changes.changed.join(",") === "mood"
    && JSON.stringify(oldCardChanges.changes.updates) === JSON.stringify({ mood: "治愈" }),
  JSON.stringify(oldCardChanges)
);
if (oldCardChanges.ok) {
  await excerpts.updateExcerptFields(oldCardFile, oldCardChanges.changes.updates, {
    baseline: oldCardSession.rawBaseline
  });
}
const oldCardAfter = await app.vault.read(oldCardFile);
const oldCardFm = parseFrontmatterObject(oldCardAfter);
check(
  "旧卡只改心情后章节 / 页码 / 单标签原始值保留",
  oldCardFm.chapter === "序章"
    && oldCardFm.page === "iv"
    && JSON.stringify(oldCardFm.tags) === JSON.stringify(["A，B"])
    && oldCardFm.mood === "治愈",
  JSON.stringify({ chapter: oldCardFm.chapter, page: oldCardFm.page, tags: oldCardFm.tags, mood: oldCardFm.mood })
);
check(
  "旧卡未知嵌套映射 / 对象数组与正文原样保留",
  JSON.stringify(oldCardFm.custom_map) === JSON.stringify({ author: "某人", note: "A #B", meta: { year: 2024 } })
    && JSON.stringify(oldCardFm.custom_objects) === JSON.stringify([
      { name: "alpha", val: "001", tags: ["平静 #1"] },
      { name: "beta", deep: { flag: true } }
    ])
    && oldCardAfter.endsWith(oldCardBody),
  JSON.stringify({ custom_map: oldCardFm.custom_map, custom_objects: oldCardFm.custom_objects })
);
check(
  "旧卡未编辑字段在底层 YAML 行保持原样",
  oldCardAfter.includes("\nchapter: 序章\n")
    && oldCardAfter.includes("\npage: iv\n")
    && oldCardAfter.includes("\ntags:\n  - A，B\n")
);
await excerpts.updateExcerptFields(oldCardFile, { mood: "成长" });
const oldCardDirectFm = parseFrontmatterObject(await app.vault.read(oldCardFile));
check(
  "直接单字段更新同样保留旧卡未编辑字段",
  oldCardDirectFm.chapter === "序章"
    && oldCardDirectFm.page === "iv"
    && JSON.stringify(oldCardDirectFm.tags) === JSON.stringify(["A，B"])
    && oldCardDirectFm.mood === "成长"
);

console.log("YAML 歧义字符串编辑往返");
const yamlFieldFile = await app.vault.create("读书卡片/文章摘要_2026-04-13-10-00-00.md", [
  "---",
  "created: 2026/04/13",
  "book_key: super-parenting",
  "quote: 初始原文",
  'book: "[[《分心的孩子这样教》]]"',
  "insight:",
  "chapter:",
  "page:",
  "tags:",
  "mood:",
  "---",
  "",
  "## 正文",
  ""
].join("\n"));
await excerpts.updateExcerptFields(yamlFieldFile, {
  quote: "A #B 与 平静 #1",
  insight: "001",
  tags: ["001", "平静 #1", "A #B"],
  mood: "平静 #1"
});
const yamlFieldFm = parseFrontmatterObject(await app.vault.read(yamlFieldFile));
check(
  "真实 YAML 解析器读回歧义字符串编辑结果",
  yamlFieldFm.quote === "A #B 与 平静 #1"
    && yamlFieldFm.insight === "001"
    && JSON.stringify(yamlFieldFm.tags) === JSON.stringify(["001", "平静 #1", "A #B"])
    && yamlFieldFm.mood === "平静 #1",
  JSON.stringify({
    quote: yamlFieldFm.quote,
    insight: yamlFieldFm.insight,
    tags: yamlFieldFm.tags,
    mood: yamlFieldFm.mood
  })
);
const yamlFieldReadback = await excerpts.readExcerptEditSnapshot(yamlFieldFile);
const yamlFieldExcerpt = excerpts.getExcerptByFile(yamlFieldFile);
check(
  "服务层快照与 parseExcerpt 读回歧义字符串类型正确",
  yamlFieldReadback.quote === "A #B 与 平静 #1"
    && JSON.stringify(yamlFieldReadback.tags) === JSON.stringify(["001", "平静 #1", "A #B"])
    && yamlFieldReadback.mood === "平静 #1"
    && yamlFieldExcerpt?.tags?.join("|") === "001|平静 #1|A #B"
    && yamlFieldExcerpt?.mood === "平静 #1",
  JSON.stringify({ readback: yamlFieldReadback, tags: yamlFieldExcerpt?.tags, mood: yamlFieldExcerpt?.mood })
);

console.log("元数据缓存缺失 / 滞后不覆盖磁盘字段");
const cacheFieldFile = await app.vault.create("读书卡片/文章摘要_2026-04-14-09-00-00.md", [
  "---",
  "created: 2026/04/14",
  "book_key: super-parenting",
  "quote: 实时原文",
  'book: "[[《分心的孩子这样教》]]"',
  "insight: 实时感悟",
  "chapter: 3",
  "page: 5",
  "tags:",
  "  - 实时标签",
  "mood: 冷静",
  "status: 在读",
  "custom: keep",
  "---",
  "",
  "缓存测试正文",
  ""
].join("\n"));
const cacheObj = app.metadataCache as unknown as { getFileCache: (file: TFile) => unknown };
const originalGetFileCache = cacheObj.getFileCache.bind(app.metadataCache);
cacheObj.getFileCache = () => null;
await excerpts.updateExcerptFields(cacheFieldFile, { mood: "成长" });
const cacheMissingAfter = await app.vault.read(cacheFieldFile);
const cacheMissingFm = parseFrontmatterObject(cacheMissingAfter);
check(
  "metadataCache 缺失时更新不改丢 quote/book_key/status 等字段",
  cacheMissingFm.quote === "实时原文"
    && cacheMissingFm.book_key === "super-parenting"
    && cacheMissingFm.insight === "实时感悟"
    && cacheMissingFm.chapter === 3
    && cacheMissingFm.page === 5
    && JSON.stringify(cacheMissingFm.tags) === JSON.stringify(["实时标签"])
    && cacheMissingFm.status === "在读"
    && cacheMissingFm.custom === "keep"
    && cacheMissingFm.mood === "成长"
    && cacheMissingAfter.endsWith("缓存测试正文\n"),
  JSON.stringify(cacheMissingFm)
);
cacheObj.getFileCache = () => ({
  frontmatter: { quote: "滞后缓存原文", book_key: "stale-key", status: "错", mood: "旧心情", custom: "不要" }
});
await excerpts.updateExcerptFields(cacheFieldFile, { mood: "治愈" });
const cacheStaleFm = parseFrontmatterObject(await app.vault.read(cacheFieldFile));
check(
  "metadataCache 滞后时以实时正文合并，不覆盖真实字段",
  cacheStaleFm.quote === "实时原文"
    && cacheStaleFm.book_key === "super-parenting"
    && cacheStaleFm.status === "在读"
    && cacheStaleFm.custom === "keep"
    && cacheStaleFm.mood === "治愈",
  JSON.stringify(cacheStaleFm)
);
cacheObj.getFileCache = originalGetFileCache;

console.log("并发修改冲突检测（草稿初始快照）");
const conflictFieldFile = await app.vault.create("读书卡片/文章摘要_2026-04-15-08-00-00.md", [
  "---",
  "created: 2026/04/15",
  "book_key: super-parenting",
  "quote: 冲突原文",
  'book: "[[《分心的孩子这样教》]]"',
  "insight:",
  "chapter: 1",
  "page: 2",
  "tags:",
  "mood: 冷静",
  "---",
  "",
  "冲突测试正文",
  ""
].join("\n"));
const conflictBaseline = await excerpts.readExcerptEditSnapshot(conflictFieldFile);
await excerpts.updateExcerptFields(conflictFieldFile, { page: "7" }, { baseline: conflictBaseline });
await excerpts.updateExcerptFields(conflictFieldFile, { mood: "治愈" }, { baseline: conflictBaseline });
const conflictAfterOtherField = parseFrontmatterObject(await app.vault.read(conflictFieldFile));
check(
  "旧草稿只改心情时不会回退已保存的页码",
  conflictAfterOtherField.page === 7 && conflictAfterOtherField.mood === "治愈",
  JSON.stringify({ page: conflictAfterOtherField.page, mood: conflictAfterOtherField.mood })
);
const conflictBeforeStaleSave = await app.vault.read(conflictFieldFile);
let conflictError: unknown = null;
try {
  await excerpts.updateExcerptFields(conflictFieldFile, { page: "2" }, { baseline: conflictBaseline });
} catch (error) {
  conflictError = error;
}
const conflictAfterStaleSave = await app.vault.read(conflictFieldFile);
check(
  "同一字段磁盘值与初始快照不同则拒绝覆盖并提示冲突",
  conflictError instanceof ExcerptSaveConflictError
    && conflictError.field === "page"
    && conflictError.message.includes("页码")
    && conflictError.message.includes("草稿已保留")
    && conflictAfterStaleSave === conflictBeforeStaleSave,
  conflictError instanceof Error ? `${conflictError.name}: ${conflictError.message}` : String(conflictError)
);
const conflictFinalFm = parseFrontmatterObject(conflictAfterStaleSave);
check("冲突后磁盘页码保持已保存的新值", conflictFinalFm.page === 7 && conflictFinalFm.mood === "治愈");

console.log("frontmatter 解析失败拒绝写回");
const brokenFrontmatterFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-15-09-00-00.md",
  '---\nquote: "未闭合\n---\n\n正文保留\n'
);
const brokenBefore = await app.vault.read(brokenFrontmatterFile);
let parseRejected = false;
try {
  await excerpts.updateExcerptFields(brokenFrontmatterFile, { mood: "治愈" });
} catch {
  parseRejected = true;
}
check(
  "未闭合引号解析失败拒写且保留原内容",
  parseRejected && (await app.vault.read(brokenFrontmatterFile)) === brokenBefore
);
const missingEndFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-15-09-00-01.md",
  "---\nquote: 缺少结束分隔符\n正文\n"
);
const missingEndBefore = await app.vault.read(missingEndFile);
let missingEndRejected = false;
try {
  await excerpts.updateExcerptFields(missingEndFile, { mood: "治愈" });
} catch {
  missingEndRejected = true;
}
check(
  "缺少 frontmatter 结束分隔符拒写且保留原内容",
  missingEndRejected && (await app.vault.read(missingEndFile)) === missingEndBefore
);

// ---- L2 复核增量：多行标量 / 严格 YAML / 边界 / 旧卡类型 / 保存中状态 ----
function makeCard(options: {
  created: string;
  quoteLine?: string;
  chapterLine?: string;
  pageLine?: string;
  tagsLines?: string[];
  moodLine?: string;
  extraLines?: string[];
  body?: string;
}): string {
  return [
    "---",
    `created: ${options.created}`,
    "book_key: super-parenting",
    options.quoteLine ?? "quote: 原文",
    'book: "[[《分心的孩子这样教》]]"',
    "insight:",
    options.chapterLine ?? "chapter:",
    options.pageLine ?? "page:",
    ...(options.tagsLines ?? ["tags:"]),
    options.moodLine ?? "mood: 冷静",
    ...(options.extraLines ?? []),
    "---",
    "",
    options.body ?? "正文",
    ""
  ].join("\n");
}

console.log("多行原文外部修改冲突");
const multilineCases = [
  {
    name: "plain",
    initialQuote: "quote: hello",
    externalQuote: "quote: hello\n  external",
    initialValue: "hello",
    externalValue: "hello external"
  },
  {
    name: "quoted",
    initialQuote: 'quote: "hello"',
    externalQuote: 'quote: "hello\n  external"',
    initialValue: "hello",
    externalValue: "hello external"
  },
  {
    name: "block",
    initialQuote: "quote: |\n  hello",
    externalQuote: "quote: |\n  hello\n  external",
    initialValue: "hello\n",
    externalValue: "hello\nexternal\n"
  }
] as const;
let multilineIndex = 0;
for (const item of multilineCases) {
  const fileName = `读书卡片/文章摘要_2026-04-16-10-00-0${multilineIndex}.md`;
  multilineIndex += 1;
  const initialContent = makeCard({ created: "2026/04/16", quoteLine: item.initialQuote });
  const externalContent = makeCard({ created: "2026/04/16", quoteLine: item.externalQuote });
  const mlFile = await app.vault.create(fileName, initialContent);
  const baseline = await excerpts.readExcerptEditSnapshot(mlFile);
  check(`多行 ${item.name} 初始快照`, baseline.quote === item.initialValue, JSON.stringify(baseline.quote));
  await app.vault.process(mlFile, () => externalContent);
  const liveSnapshot = await excerpts.readExcerptEditSnapshot(mlFile);
  check(
    `多行 ${item.name} 实时快照按 YAML 规则解析`,
    liveSnapshot.quote === item.externalValue,
    JSON.stringify(liveSnapshot.quote)
  );
  const mlStore = new ExcerptEditSessionStore();
  const mlSession = mlStore.open(mlFile.path, baseline);
  mlSession.draft.quote = "my";
  const mlValidation = validateExcerptEditSession(mlSession);
  mlStore.beginSave(mlSession);
  let mlError: unknown = null;
  try {
    await excerpts.updateExcerptFields(
      mlFile,
      mlValidation.ok ? mlValidation.changes.updates : {},
      { baseline: mlSession.rawBaseline }
    );
  } catch (error) {
    mlError = error;
  }
  mlStore.failSave(mlSession, mlError instanceof Error ? mlError.message : String(mlError));
  const mlAfter = await app.vault.read(mlFile);
  check(
    `多行 ${item.name} 外部修改拒写并保留草稿`,
    mlError instanceof ExcerptSaveConflictError
      && mlError.field === "quote"
      && mlAfter === externalContent
      && mlStore.get(mlFile.path) === mlSession
      && mlSession.draft.quote === "my"
      && mlSession.saving === false
      && mlSession.error !== null,
    mlError instanceof Error ? `${mlError.name}: ${mlError.message}` : String(mlError)
  );
}
const customTagFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-16-10-01-00.md",
  makeCard({ created: "2026/04/16", quoteLine: "quote: !custom hello" })
);
const customTagBefore = await app.vault.read(customTagFile);
let customTagRejected = false;
try {
  await excerpts.updateExcerptFields(customTagFile, { mood: "治愈" });
} catch (error) {
  customTagRejected = error instanceof Error && error.message.includes("frontmatter");
}
check(
  "无法可靠识别的自定义标签节点拒写且保留原文",
  customTagRejected && (await app.vault.read(customTagFile)) === customTagBefore
);

console.log("重复键与损坏节点拒写");
const duplicateTarget = await app.vault.create(
  "读书卡片/文章摘要_2026-04-16-11-00-00.md",
  makeCard({ created: "2026/04/16" })
);
const duplicateBaseline = await excerpts.readExcerptEditSnapshot(duplicateTarget);
const duplicateStore = new ExcerptEditSessionStore();
const duplicateSession = duplicateStore.open(duplicateTarget.path, duplicateBaseline);
duplicateSession.draft.mood = "治愈";
const duplicateChanges = validateExcerptEditSession(duplicateSession);
const duplicateContent = [
  "---",
  "quote: first",
  "quote: hello",
  "mood: 冷静",
  "---",
  "",
  "原文正文",
  ""
].join("\n");
await app.vault.process(duplicateTarget, () => duplicateContent);
duplicateStore.beginSave(duplicateSession);
let duplicateError: unknown = null;
try {
  await excerpts.updateExcerptFields(
    duplicateTarget,
    duplicateChanges.ok ? duplicateChanges.changes.updates : {},
    { baseline: duplicateSession.rawBaseline }
  );
} catch (error) {
  duplicateError = error;
}
duplicateStore.failSave(duplicateSession, duplicateError instanceof Error ? duplicateError.message : String(duplicateError));
const duplicateAfter = await app.vault.read(duplicateTarget);
check(
  "重复键拒写并保持原文件与草稿",
  duplicateError instanceof Error
    && duplicateError.message.includes("重复键")
    && duplicateAfter === duplicateContent
    && duplicateStore.get(duplicateTarget.path) === duplicateSession
    && duplicateSession.draft.mood === "治愈"
    && duplicateSession.saving === false
    && duplicateSession.error !== null,
  duplicateError instanceof Error ? duplicateError.message : String(duplicateError)
);

const brokenTarget = await app.vault.create(
  "读书卡片/文章摘要_2026-04-16-11-01-00.md",
  makeCard({ created: "2026/04/16" })
);
const brokenBaseline = await excerpts.readExcerptEditSnapshot(brokenTarget);
const brokenStore = new ExcerptEditSessionStore();
const brokenSession = brokenStore.open(brokenTarget.path, brokenBaseline);
brokenSession.draft.mood = "治愈";
const brokenChanges = validateExcerptEditSession(brokenSession);
const brokenContent = [
  "---",
  "quote: hi",
  "extra: [broken",
  "mood: 冷静",
  "---",
  "",
  "损坏节点正文",
  ""
].join("\n");
await app.vault.process(brokenTarget, () => brokenContent);
brokenStore.beginSave(brokenSession);
let brokenNodeError: unknown = null;
try {
  await excerpts.updateExcerptFields(
    brokenTarget,
    brokenChanges.ok ? brokenChanges.changes.updates : {},
    { baseline: brokenSession.rawBaseline }
  );
} catch (error) {
  brokenNodeError = error;
}
brokenStore.failSave(brokenSession, brokenNodeError instanceof Error ? brokenNodeError.message : String(brokenNodeError));
const brokenAfter = await app.vault.read(brokenTarget);
check(
  "损坏 YAML 节点拒写并保持原文件与草稿",
  brokenNodeError instanceof Error
    && brokenNodeError.message.includes("frontmatter")
    && brokenAfter === brokenContent
    && brokenStore.get(brokenTarget.path) === brokenSession
    && brokenSession.draft.mood === "治愈"
    && brokenSession.saving === false,
  brokenNodeError instanceof Error ? brokenNodeError.message : String(brokenNodeError)
);

console.log("块标量内缩进 --- 边界");
const blockScalarFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-17-09-00-00.md",
  makeCard({
    created: "2026/04/17",
    extraLines: ["extra: |", "  a", "  ---", "  b", "status: true"],
    body: "## 正文\n保留"
  })
);
await excerpts.updateExcerptFields(blockScalarFile, { mood: "治愈" });
const blockScalarAfter = await app.vault.read(blockScalarFile);
const blockScalarFm = parseFrontmatterObject(blockScalarAfter);
check(
  "块标量内缩进 --- 更新后 extra / status / mood 均正确",
  blockScalarFm.extra === "a\n---\nb\n"
    && blockScalarFm.status === true
    && blockScalarFm.mood === "治愈",
  JSON.stringify({ extra: blockScalarFm.extra, status: blockScalarFm.status, mood: blockScalarFm.mood })
);
check(
  "块标量内缩进 --- 不泄漏 b/status 到正文",
  blockScalarAfter.endsWith("## 正文\n保留\n")
    && blockScalarAfter.includes("\n  ---\n  b\nstatus: true\n"),
  blockScalarAfter
);

console.log("合法旧卡：前导零 / 引号键 / 列首序列 / 布尔");
const leadingZeroFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-18-09-00-00.md",
  makeCard({ created: "2026/04/18", quoteLine: "quote: 旧卡", chapterLine: "chapter: 1", pageLine: "page: 001" })
);
const leadingZeroExcerpt = excerpts.listExcerpts().find((item) => item.path === leadingZeroFile.path);
const leadingZeroLive = await excerpts.readExcerptEditSnapshot(leadingZeroFile);
check(
  "page:001 快照与实时解析统一为 YAML 数字 1",
  leadingZeroExcerpt?.rawEditSnapshot?.page === "1" && leadingZeroLive.page === "1",
  JSON.stringify({ excerpt: leadingZeroExcerpt?.rawEditSnapshot, live: leadingZeroLive })
);
const leadingZeroStore = new ExcerptEditSessionStore();
const leadingZeroSession = leadingZeroStore.open(
  leadingZeroFile.path,
  leadingZeroExcerpt?.rawEditSnapshot ?? leadingZeroLive
);
leadingZeroSession.draft.page = "2";
const leadingZeroChanges = validateExcerptEditSession(leadingZeroSession);
leadingZeroStore.beginSave(leadingZeroSession);
await excerpts.updateExcerptFields(
  leadingZeroFile,
  leadingZeroChanges.ok ? leadingZeroChanges.changes.updates : {},
  { baseline: leadingZeroSession.rawBaseline }
);
const leadingZeroFinish = leadingZeroStore.finishSave(
  leadingZeroSession,
  leadingZeroChanges.ok ? leadingZeroChanges.changes.updates : {}
);
check(
  "未加引号 page:001 本地改为 2 不误报冲突",
  leadingZeroChanges.ok
    && leadingZeroFinish === "cleared"
    && parseFrontmatterObject(await app.vault.read(leadingZeroFile)).page === 2,
  JSON.stringify({ finish: leadingZeroFinish })
);

const quotedKeyFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-18-09-01-00.md",
  makeCard({
    created: "2026/04/18",
    quoteLine: "quote: 旧卡",
    chapterLine: "chapter: 1",
    moodLine: '"mood": old'
  })
);
const quotedKeyExcerpt = excerpts.listExcerpts().find((item) => item.path === quotedKeyFile.path);
const quotedKeyLive = await excerpts.readExcerptEditSnapshot(quotedKeyFile);
check(
  "带引号键 mood 快照与实时解析一致",
  quotedKeyExcerpt?.rawEditSnapshot?.mood === "old" && quotedKeyLive.mood === "old",
  JSON.stringify({ excerpt: quotedKeyExcerpt?.rawEditSnapshot, live: quotedKeyLive })
);
const quotedKeyStore = new ExcerptEditSessionStore();
const quotedKeySession = quotedKeyStore.open(
  quotedKeyFile.path,
  quotedKeyExcerpt?.rawEditSnapshot ?? quotedKeyLive
);
quotedKeySession.draft.chapter = "2";
const quotedKeyChanges = validateExcerptEditSession(quotedKeySession);
quotedKeyStore.beginSave(quotedKeySession);
await excerpts.updateExcerptFields(
  quotedKeyFile,
  quotedKeyChanges.ok ? quotedKeyChanges.changes.updates : {},
  { baseline: quotedKeySession.rawBaseline }
);
const quotedKeyFinish = quotedKeyStore.finishSave(
  quotedKeySession,
  quotedKeyChanges.ok ? quotedKeyChanges.changes.updates : {}
);
const quotedKeyAfter = await app.vault.read(quotedKeyFile);
check(
  "带引号键卡仅改其他字段成功且原引号键保留",
  quotedKeyChanges.ok
    && quotedKeyFinish === "cleared"
    && quotedKeyAfter.includes('"mood": old')
    && parseFrontmatterObject(quotedKeyAfter).chapter === 2
    && parseFrontmatterObject(quotedKeyAfter).mood === "old"
);
const quotedMoodStore = new ExcerptEditSessionStore();
const quotedMoodBaseline = await excerpts.readExcerptEditSnapshot(quotedKeyFile);
const quotedMoodSession = quotedMoodStore.open(quotedKeyFile.path, quotedMoodBaseline);
quotedMoodSession.draft.mood = "治愈";
const quotedMoodChanges = validateExcerptEditSession(quotedMoodSession);
quotedMoodStore.beginSave(quotedMoodSession);
await excerpts.updateExcerptFields(
  quotedKeyFile,
  quotedMoodChanges.ok ? quotedMoodChanges.changes.updates : {},
  { baseline: quotedMoodSession.rawBaseline }
);
const quotedMoodFinish = quotedMoodStore.finishSave(
  quotedMoodSession,
  quotedMoodChanges.ok ? quotedMoodChanges.changes.updates : {}
);
check(
  "带引号键 mood 本地修改不误报冲突",
  quotedMoodChanges.ok
    && quotedMoodFinish === "cleared"
    && parseFrontmatterObject(await app.vault.read(quotedKeyFile)).mood === "治愈"
);

const columnTagsFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-18-09-02-00.md",
  makeCard({
    created: "2026/04/18",
    quoteLine: "quote: 旧卡",
    tagsLines: ["tags:", "- A", "- B"]
  })
);
const columnTagsExcerpt = excerpts.listExcerpts().find((item) => item.path === columnTagsFile.path);
const columnTagsLive = await excerpts.readExcerptEditSnapshot(columnTagsFile);
check(
  "列首序列标签快照与实时解析一致",
  JSON.stringify(columnTagsExcerpt?.rawEditSnapshot?.tags) === JSON.stringify(["A", "B"])
    && JSON.stringify(columnTagsLive.tags) === JSON.stringify(["A", "B"]),
  JSON.stringify({ excerpt: columnTagsExcerpt?.rawEditSnapshot?.tags, live: columnTagsLive.tags })
);
const columnTagsStore = new ExcerptEditSessionStore();
const columnTagsSession = columnTagsStore.open(
  columnTagsFile.path,
  columnTagsExcerpt?.rawEditSnapshot ?? columnTagsLive
);
columnTagsSession.draft.mood = "治愈";
const columnTagsChanges = validateExcerptEditSession(columnTagsSession);
columnTagsStore.beginSave(columnTagsSession);
await excerpts.updateExcerptFields(
  columnTagsFile,
  columnTagsChanges.ok ? columnTagsChanges.changes.updates : {},
  { baseline: columnTagsSession.rawBaseline }
);
const columnTagsFinish = columnTagsStore.finishSave(
  columnTagsSession,
  columnTagsChanges.ok ? columnTagsChanges.changes.updates : {}
);
const columnTagsAfter = await app.vault.read(columnTagsFile);
check(
  "列首序列 tags 旧卡仅改心情成功且原标签保留",
  columnTagsChanges.ok
    && columnTagsFinish === "cleared"
    && columnTagsAfter.includes("tags:\n- A\n- B")
    && JSON.stringify(parseFrontmatterObject(columnTagsAfter).tags) === JSON.stringify(["A", "B"])
    && parseFrontmatterObject(columnTagsAfter).mood === "治愈"
);

const boolScalarFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-18-09-03-00.md",
  makeCard({ created: "2026/04/18", quoteLine: "quote: 旧卡", pageLine: "page: true" })
);
const boolScalarExcerpt = excerpts.listExcerpts().find((item) => item.path === boolScalarFile.path);
const boolScalarLive = await excerpts.readExcerptEditSnapshot(boolScalarFile);
check(
  "布尔旧值快照与实时解析一致",
  boolScalarExcerpt?.rawEditSnapshot?.page === "true" && boolScalarLive.page === "true",
  JSON.stringify({ excerpt: boolScalarExcerpt?.rawEditSnapshot?.page, live: boolScalarLive.page })
);
const boolScalarStore = new ExcerptEditSessionStore();
const boolScalarSession = boolScalarStore.open(
  boolScalarFile.path,
  boolScalarExcerpt?.rawEditSnapshot ?? boolScalarLive
);
boolScalarSession.draft.mood = "治愈";
const boolScalarChanges = validateExcerptEditSession(boolScalarSession);
boolScalarStore.beginSave(boolScalarSession);
await excerpts.updateExcerptFields(
  boolScalarFile,
  boolScalarChanges.ok ? boolScalarChanges.changes.updates : {},
  { baseline: boolScalarSession.rawBaseline }
);
const boolScalarFinish = boolScalarStore.finishSave(
  boolScalarSession,
  boolScalarChanges.ok ? boolScalarChanges.changes.updates : {}
);
check(
  "布尔旧值卡仅改心情成功且原始 page:true 保留",
  boolScalarChanges.ok
    && boolScalarFinish === "cleared"
    && (await app.vault.read(boolScalarFile)).includes("\npage: true\n")
    && parseFrontmatterObject(await app.vault.read(boolScalarFile)).page === true
);

console.log("保存期间继续输入与保存中重命名");
const typingFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-19-09-00-00.md",
  makeCard({ created: "2026/04/19", pageLine: "page: 2" })
);
const typingBaseline = await excerpts.readExcerptEditSnapshot(typingFile);
const typingStore = new ExcerptEditSessionStore();
const typingSession = typingStore.open(typingFile.path, typingBaseline);
typingSession.draft.page = "3";
const firstSave = validateExcerptEditSession(typingSession);
typingStore.beginSave(typingSession);
typingSession.draft.page = "4";
await excerpts.updateExcerptFields(
  typingFile,
  firstSave.ok ? firstSave.changes.updates : {},
  { baseline: typingSession.rawBaseline }
);
const firstFinish = typingStore.finishSave(
  typingSession,
  firstSave.ok ? firstSave.changes.updates : {}
);
check(
  "保存期间继续输入保留新草稿并更新已保存快照",
  firstFinish === "kept-newer-draft"
    && typingStore.get(typingFile.path) === typingSession
    && typingSession.saving === false
    && typingSession.draft.page === "4"
    && typingSession.rawBaseline.page === "3"
    && typingSession.baselineDraft.page === "3"
    && parseFrontmatterObject(await app.vault.read(typingFile)).page === 3,
  JSON.stringify({ finish: firstFinish, draft: typingSession.draft, baseline: typingSession.rawBaseline })
);
const secondSave = validateExcerptEditSession(typingSession);
check(
  "后续保存仅提交保存期间的新输入",
  secondSave.ok && secondSave.changes.changed.join(",") === "page" && secondSave.changes.updates.page === 4
);
typingStore.beginSave(typingSession);
await excerpts.updateExcerptFields(
  typingFile,
  secondSave.ok ? secondSave.changes.updates : {},
  { baseline: typingSession.rawBaseline }
);
const secondFinish = typingStore.finishSave(
  typingSession,
  secondSave.ok ? secondSave.changes.updates : {}
);
check(
  "再次保存后磁盘写入新值并清理会话",
  secondFinish === "cleared"
    && typingStore.get(typingFile.path) === undefined
    && parseFrontmatterObject(await app.vault.read(typingFile)).page === 4
);

const renameSaveFile = await app.vault.create(
  "读书卡片/文章摘要_2026-04-19-10-00-00.md",
  makeCard({ created: "2026/04/19", pageLine: "page: 5" })
);
const renameSaveBaseline = await excerpts.readExcerptEditSnapshot(renameSaveFile);
const renameSaveStore = new ExcerptEditSessionStore();
const renameSaveSession = renameSaveStore.open(renameSaveFile.path, renameSaveBaseline);
renameSaveSession.draft.page = "6";
const renameSaveChanges = validateExcerptEditSession(renameSaveSession);
renameSaveStore.beginSave(renameSaveSession);
renameSaveStore.rename(renameSaveFile.path, "读书卡片/文章摘要_renamed.md");
const renameSaveUpdates = renameSaveChanges.ok ? renameSaveChanges.changes.updates : {};
await excerpts.updateExcerptFields(renameSaveFile, renameSaveUpdates, {
  baseline: renameSaveSession.rawBaseline
});
const renameSaveFinish = renameSaveStore.finishSave(renameSaveSession, renameSaveUpdates);
check(
  "保存中重命名后成功收尾不残留保存中状态",
  renameSaveFinish === "cleared"
    && renameSaveSession.saving === false
    && !renameSaveStore.has(renameSaveFile.path)
    && !renameSaveStore.has("读书卡片/文章摘要_renamed.md")
    && parseFrontmatterObject(await app.vault.read(renameSaveFile)).page === 6,
  JSON.stringify({ finish: renameSaveFinish, saving: renameSaveSession.saving })
);
const afterRenameSession = renameSaveStore.open(
  "读书卡片/文章摘要_renamed.md",
  await excerpts.readExcerptEditSnapshot(renameSaveFile)
);
afterRenameSession.draft.page = "7";
const afterRenameChanges = validateExcerptEditSession(afterRenameSession);
const afterRenameBegin = renameSaveStore.beginSave(afterRenameSession);
const afterRenameUpdates = afterRenameChanges.ok ? afterRenameChanges.changes.updates : {};
await excerpts.updateExcerptFields(renameSaveFile, afterRenameUpdates, {
  baseline: afterRenameSession.rawBaseline
});
const afterRenameFinish = renameSaveStore.finishSave(afterRenameSession, afterRenameUpdates);
check(
  "重命名后可继续编辑与保存",
  afterRenameChanges.ok
    && afterRenameBegin === afterRenameSession
    && afterRenameFinish === "cleared"
    && parseFrontmatterObject(await app.vault.read(renameSaveFile)).page === 7
);

console.log("顶层统一缩进 / |+ 尾换行 / CRLF 正文 / 书籍结束线空格");
const indentedContent = [
  "---",
  "  created: 2026/04/20",
  "  book_key: super-parenting",
  "  quote: hello",
  '  book: "[[《分心的孩子这样教》]]"',
  "  insight:",
  "  chapter:",
  "  page:",
  "  tags:",
  "  mood: old",
  "  custom:",
  "    nested: true",
  "---",
  "",
  "缩进正文",
  ""
].join("\n");
const indentedFile = await app.vault.create("读书卡片/文章摘要_2026-04-20-09-00-00.md", indentedContent);
const indentedBaseline = await excerpts.readExcerptEditSnapshot(indentedFile);
await excerpts.updateExcerptFields(indentedFile, { mood: "new" }, { baseline: indentedBaseline });
const indentedAfter = await app.vault.read(indentedFile);
const indentedAfterFm = parseFrontmatterObject(indentedAfter);
check(
  "顶层统一缩进旧卡仅改心情成功写回并严格回读通过",
  indentedAfterFm.quote === "hello"
    && indentedAfterFm.mood === "new"
    && JSON.stringify(indentedAfterFm.custom) === JSON.stringify({ nested: true })
    && indentedAfter.includes("\n  quote: hello\n")
    && indentedAfter.includes("\n  mood: new\n")
    && indentedAfter.endsWith("缩进正文\n"),
  JSON.stringify(indentedAfterFm)
);
const indentedLiveAfter = await excerpts.readExcerptEditSnapshot(indentedFile);
check(
  "顶层统一缩进写回后实时快照仍读取正确",
  indentedLiveAfter.quote === "hello" && indentedLiveAfter.mood === "new",
  JSON.stringify(indentedLiveAfter)
);
const indentedTagsStore = new ExcerptEditSessionStore();
const indentedTagsSession = indentedTagsStore.open(indentedFile.path, indentedLiveAfter);
indentedTagsSession.draft.tags = "甲, 乙";
const indentedTagsValidation = validateExcerptEditSession(indentedTagsSession);
if (indentedTagsValidation.ok) {
  await excerpts.updateExcerptFields(indentedFile, indentedTagsValidation.changes.updates, {
    baseline: indentedTagsSession.rawBaseline
  });
  indentedTagsStore.finishSave(indentedTagsSession, indentedTagsValidation.changes.updates);
}
const indentedTagsAfter = await app.vault.read(indentedFile);
check(
  "顶层统一缩进下修改列表字段使用一致缩进且可回读",
  indentedTagsValidation.ok
    && indentedTagsAfter.includes("\n  tags:\n    - 甲\n    - 乙\n")
    && JSON.stringify(parseFrontmatterObject(indentedTagsAfter).tags) === JSON.stringify(["甲", "乙"])
    && parseFrontmatterObject(indentedTagsAfter).mood === "new",
  indentedTagsAfter
);

const plusInitialContent = [
  "---",
  "created: 2026/04/21",
  "book_key: super-parenting",
  "quote: |+",
  "  hello",
  "---",
  "",
  "加号正文",
  ""
].join("\n");
const plusFile = await app.vault.create("读书卡片/文章摘要_2026-04-21-09-00-00.md", plusInitialContent);
const plusBaseline = await excerpts.readExcerptEditSnapshot(plusFile);
check("末字段 |+ 初始快照包含 1 个尾换行", plusBaseline.quote === "hello\n", JSON.stringify(plusBaseline.quote));
const plusExternalContent = [
  "---",
  "created: 2026/04/21",
  "book_key: super-parenting",
  "quote: |+",
  "  hello",
  "",
  "---",
  "",
  "加号正文",
  ""
].join("\n");
await app.vault.process(plusFile, () => plusExternalContent);
const plusLive = await excerpts.readExcerptEditSnapshot(plusFile);
check("末字段 |+ 外部追加空行后快照看到 2 个尾换行", plusLive.quote === "hello\n\n", JSON.stringify(plusLive.quote));
const plusStore = new ExcerptEditSessionStore();
const plusSession = plusStore.open(plusFile.path, plusBaseline);
plusSession.draft.quote = "my";
const plusChanges = validateExcerptEditSession(plusSession);
plusStore.beginSave(plusSession);
let plusError: unknown = null;
try {
  await excerpts.updateExcerptFields(
    plusFile,
    plusChanges.ok ? plusChanges.changes.updates : {},
    { baseline: plusSession.rawBaseline }
  );
} catch (error) {
  plusError = error;
}
plusStore.failSave(plusSession, plusError instanceof Error ? plusError.message : String(plusError));
const plusAfter = await app.vault.read(plusFile);
check(
  "末字段 |+ 外部修改冲突拒写且原文件与草稿保留",
  plusError instanceof ExcerptSaveConflictError
    && plusError.field === "quote"
    && plusAfter === plusExternalContent
    && plusStore.get(plusFile.path) === plusSession
    && plusSession.draft.quote === "my"
    && plusSession.saving === false,
  plusError instanceof Error ? `${plusError.name}: ${plusError.message}` : String(plusError)
);

const crlfBodyRaw = "\r\n正文第一行\r\n\r\n正文第二行\r\n";
const crlfContent = [
  "---",
  "created: 2026/04/22",
  "book_key: super-parenting",
  "quote: 原文",
  'book: "[[《分心的孩子这样教》]]"',
  "mood: 冷静",
  "---",
  ""
].join("\r\n") + crlfBodyRaw;
const crlfFile = await app.vault.create("读书卡片/文章摘要_2026-04-22-09-00-00.md", crlfContent);
await excerpts.updateExcerptFields(crlfFile, { mood: "治愈" });
const crlfAfter = await app.vault.read(crlfFile);
check(
  "CRLF 摘抄仅改心情后正文逐字节相等且前置空行保留",
  crlfAfter.endsWith(crlfBodyRaw)
    && crlfAfter.includes("\r\n正文第一行\r\n\r\n正文第二行\r\n")
    && parseFrontmatterObject(crlfAfter).mood === "治愈",
  JSON.stringify(crlfAfter.slice(-crlfBodyRaw.length))
);

const spacedBookBodyRaw = "\n## 读书卡片\n\n正文保留\n";
const spacedBookContent = "---\nstart: 2026/01/01\nbook_key: spacedbook\nname: 旧书\nstatus: 在读\n---  \n" + spacedBookBodyRaw;
const spacedBookFile = await app.vault.create("Books/《空格结束线》.md", spacedBookContent);
await books.updateBook(spacedBookFile, {
  name: "空格结束线",
  author: ["作者"],
  description: "简介",
  score: "4",
  category: "测试",
  source: ["IPAD"],
  status: "在读",
  start: "2026/01/02",
  cover: "",
  bookKey: "spacedbook"
});
const spacedBookAfter = await app.vault.read(spacedBookFile);
const spacedBookFm = parseFrontmatterObject(spacedBookAfter);
const spacedBookDelimiters = spacedBookAfter.match(/^---[ \t]*$/gm) ?? [];
check(
  "书籍结束线带尾随空格时只保留一个新头部与正文",
  spacedBookFm.name === "空格结束线"
    && spacedBookFm.category === "测试"
    && spacedBookDelimiters.length === 2
    && (spacedBookAfter.match(/^name:/gm) ?? []).length === 1
    && (spacedBookAfter.match(/^status:/gm) ?? []).length === 1
    && spacedBookAfter.endsWith(spacedBookBodyRaw),
  JSON.stringify({ fm: spacedBookFm, delimiters: spacedBookDelimiters, tail: spacedBookAfter.slice(-40) })
);

const brokenHeadBookContent = "---\nname: 断头书\nbook_key: brokenhead\n正文\n";
const brokenHeadBookFile = await app.vault.create("Books/《断头书》.md", brokenHeadBookContent);
const brokenHeadBookBefore = await app.vault.read(brokenHeadBookFile);
let brokenHeadBookRejected = false;
try {
  await books.updateBook(brokenHeadBookFile, {
    name: "断头书",
    author: [],
    description: "",
    score: "",
    category: "",
    source: [],
    status: "在读",
    start: "2026/01/01",
    cover: "",
    bookKey: "brokenhead"
  });
} catch {
  brokenHeadBookRejected = true;
}
check(
  "疑似已有书籍头部但无法可靠切分时拒写且保留原文",
  brokenHeadBookRejected && (await app.vault.read(brokenHeadBookFile)) === brokenHeadBookBefore
);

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

// 确认弹窗打开期间，外部删除原摘抄并在同一路径创建另一张摘抄。
const staleTarget = await excerpts.createExcerpt({
  book: newBook!,
  quote: "旧摘抄，用户确认的是这一条。",
  chapter: "", page: "", insight: "", tags: [], mood: ""
});
const stalePath = staleTarget.path;
app.vault.removeFile(stalePath);
const replacementContent = seedExcerpt.replace("优势取向可以带来希望", "新摘抄必须保留");
const replacement = await app.vault.create(stalePath, replacementContent);
const trashCountBeforeReplacement = app.fileManager.trashedPaths.length;
let rejectedStaleDelete = false;
try {
  await excerpts.deleteExcerpt(staleTarget);
} catch {
  rejectedStaleDelete = true;
}
check("拒绝删除同路径下已替换的摘抄", rejectedStaleDelete);
check("旧确认不能移除新摘抄", app.fileManager.trashedPaths.length === trashCountBeforeReplacement
  && app.vault.getAbstractFileByPath(stalePath) === replacement
  && await app.vault.read(replacement) === replacementContent);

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
const minimalSettings = { ...settings, includeDataviewSection: false };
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
check("默认不写入思考卡片空骨架", !minimalExcerptContent.includes("思考卡片"));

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

// ---- P0-1：默认目录自动创建、设置目录校验与失败兜底 ----
console.log("默认目录自动创建与目录设置校验");
const emptyApp = new App({});
const emptyBooks = new BookService(emptyApp as unknown as ConstructorParameters<typeof BookService>[0], () => settings);
const emptyExcerpts = new ExcerptService(
  emptyApp as unknown as ConstructorParameters<typeof ExcerptService>[0],
  () => settings,
  emptyBooks
);
const autoBook = await emptyBooks.createBook({
  name: "自动目录书",
  author: ["作者"],
  description: "",
  score: "",
  category: "",
  source: [],
  status: "在读",
  start: "2026/05/22",
  cover: "",
  bookKey: ""
});
check(
  "空 Vault 新建书籍自动创建 Books/ 目录",
  autoBook !== null
    && autoBook.path === "Books/《自动目录书》.md"
    && emptyApp.vault.getAbstractFileByPath("Books") instanceof TFolder,
  autoBook?.path
);
const autoBookRecord = emptyBooks.getBookByPath("Books/《自动目录书》.md")!;
const autoExcerpt = await emptyExcerpts.createExcerpt({
  book: autoBookRecord,
  quote: "自动目录摘抄。",
  chapter: "",
  page: "",
  insight: "",
  tags: [],
  mood: ""
});
check(
  "空 Vault 新建摘抄自动创建 读书卡片/ 目录",
  autoExcerpt.path.startsWith("读书卡片/摘抄_")
    && emptyApp.vault.getAbstractFileByPath("读书卡片") instanceof TFolder,
  autoExcerpt.path
);
const nestedSettings: ZhaiZhaiSettings = {
  ...settings,
  booksFolder: "知识库/Books",
  excerptsFolder: "知识库/读书卡片"
};
const nestedApp = new App({});
const nestedBooks = new BookService(nestedApp as unknown as ConstructorParameters<typeof BookService>[0], () => nestedSettings);
const nestedExcerpts = new ExcerptService(
  nestedApp as unknown as ConstructorParameters<typeof ExcerptService>[0],
  () => nestedSettings,
  nestedBooks
);
const nestedBook = await nestedBooks.createBook({
  name: "嵌套目录书",
  author: [],
  description: "",
  score: "",
  category: "",
  source: [],
  status: "在读",
  start: "2026/05/22",
  cover: "",
  bookKey: ""
});
const nestedBookRecord = nestedBooks.getBookByPath("知识库/Books/《嵌套目录书》.md")!;
await nestedExcerpts.createExcerpt({
  book: nestedBookRecord,
  quote: "嵌套目录摘抄。",
  chapter: "",
  page: "",
  insight: "",
  tags: [],
  mood: ""
});
check(
  "多级目录自动逐级创建父级目录",
  nestedBook !== null
    && nestedApp.vault.getAbstractFileByPath("知识库") instanceof TFolder
    && nestedApp.vault.getAbstractFileByPath("知识库/Books") instanceof TFolder
    && nestedApp.vault.getAbstractFileByPath("知识库/读书卡片") instanceof TFolder
);
const existingFolderApp = new App({ "Books/《已有目录书》.md": "---\nname: 已有目录书\nbook_key: EXISTKEY\n---\n" });
let existingFolderError = "";
try {
  await ensureVaultFolder(
    existingFolderApp as unknown as ConstructorParameters<typeof BookService>[0],
    "Books"
  );
} catch (error) {
  existingFolderError = error instanceof Error ? error.message : String(error);
}
check("目录已存在时 ensureVaultFolder 安全跳过", existingFolderError === "");
const raceFolderApp = {
  vault: {
    getAbstractFileByPath: () => null,
    createFolder: async () => {
      throw new Error("Folder already exists.");
    }
  }
} as unknown as ConstructorParameters<typeof BookService>[0];
let raceFolderError = "";
try {
  await ensureVaultFolder(raceFolderApp, "Books");
} catch (error) {
  raceFolderError = error instanceof Error ? error.message : String(error);
}
check("createFolder 报已存在时安全兜底不失败", raceFolderError === "");

check("合法目录配置归一化去除首尾空白与多余斜杠", (() => {
  const result = validateFolderPath("  Books/子目录/ ");
  return result.ok && result.value === "Books/子目录";
})());
const invalidFolderInputs: Array<[string, unknown]> = [
  ["空字符串", ""],
  ["纯空白", "   "],
  ["绝对路径", "/Books"],
  ["盘符路径", "C:\\Books"],
  ["上级目录", "../Books"],
  ["中间上级目录", "Books/../读书卡片"],
  ["非法字符", "Books/*bad"]
];
for (const [label, input] of invalidFolderInputs) {
  check(`目录校验拒绝${label}`, validateFolderPath(input).ok === false);
}
const normalizedBadSettings = normalizeSettings({
  booksFolder: "   ",
  excerptsFolder: "/abs/读书卡片"
});
check(
  "normalizeSettings 对空/非法目录回退默认目录",
  normalizedBadSettings.booksFolder === "Books"
    && normalizedBadSettings.excerptsFolder === "Excerpts",
  JSON.stringify({ booksFolder: normalizedBadSettings.booksFolder, excerptsFolder: normalizedBadSettings.excerptsFolder })
);
const badFolderApp = new App({});
const badFolderSettings: ZhaiZhaiSettings = { ...settings, booksFolder: "   ", excerptsFolder: "/abs/读书卡片" };
const fallbackBooks = new BookService(
  badFolderApp as unknown as ConstructorParameters<typeof BookService>[0],
  () => badFolderSettings
);
const fallbackBook = await fallbackBooks.createBook({
  name: "回退目录书",
  author: [],
  description: "",
  score: "",
  category: "",
  source: [],
  status: "在读",
  start: "2026/05/22",
  cover: "",
  bookKey: ""
});
const fallbackExcerpts = new ExcerptService(
  badFolderApp as unknown as ConstructorParameters<typeof ExcerptService>[0],
  () => badFolderSettings,
  fallbackBooks
);
const fallbackExcerpt = await fallbackExcerpts.createExcerpt({
  book: fallbackBooks.getBookByPath("Books/《回退目录书》.md")!,
  quote: "回退目录摘抄。",
  chapter: "",
  page: "",
  insight: "",
  tags: [],
  mood: ""
});
check(
  "空/非法目录设置不会写入 Vault 根目录",
  fallbackBook?.path === "Books/《回退目录书》.md"
    && fallbackExcerpt.path.startsWith("Excerpts/摘抄_")
    && !badFolderApp.vault.getFiles().some((file) => !file.path.includes("/")),
  `${fallbackBook?.path} / ${fallbackExcerpt.path}`
);

// ---- P0-2：updateBook 保留未知 frontmatter / 原始注释与正文 ----
console.log("updateBook 保留未知 frontmatter 与无 key 补建");
const richOldBookBody = [
  "",
  "## 读书卡片",
  "",
  "```dataviewjs",
  "const keep = dv.current();",
  "```",
  "",
  "尾部说明保留",
  ""
].join("\n");
const richOldBookContent = [
  "---",
  "start: 2024/01/01",
  "# 书籍注释保留",
  "name: 旧书补建",
  "author:",
  "  - 作者甲",
  "custom_note: keep-me",
  "custom_map:",
  "  nested: true",
  "  list:",
  "    - a",
  "    - b",
  "custom_comment_flag: value # 行内注释",
  "---"
].join("\n") + richOldBookBody;
const richOldBookFile = await app.vault.create("Books/《旧书补建》.md", richOldBookContent);
const richBookBefore = books.getBookByPath("Books/《旧书补建》.md");
check(
  "读取无 key 旧书标记缺失且不暴露假 key",
  richBookBefore !== null && richBookBefore.bookKey === "" && richBookBefore.bookKeyMissing === true,
  JSON.stringify({ bookKey: richBookBefore?.bookKey, missing: richBookBefore?.bookKeyMissing })
);
const richUpdate = await books.updateBook(richOldBookFile, {
  name: "旧书补建",
  author: ["作者甲"],
  description: "简介更新",
  score: "4.5",
  category: "测试分类",
  source: ["Kindle"],
  status: "在读",
  start: "2024/01/02",
  cover: "",
  bookKey: ""
});
const richAfter = await app.vault.read(richOldBookFile);
const richFm = parseFrontmatterObject(richAfter);
check(
  "编辑无 key 旧书自动生成并写回 32 位大写 hex book_key",
  richUpdate.generated === true
    && /^[A-F0-9]{32}$/.test(richUpdate.bookKey)
    && richFm.book_key === richUpdate.bookKey,
  JSON.stringify({ result: richUpdate, fm: richFm.book_key })
);
check(
  "updateBook 保留未知字段/嵌套结构/注释/原始行内注释",
  richFm.custom_note === "keep-me"
    && JSON.stringify(richFm.custom_map) === JSON.stringify({ nested: true, list: ["a", "b"] })
    && richFm.custom_comment_flag === "value"
    && richAfter.includes("# 书籍注释保留")
    && richAfter.includes("custom_comment_flag: value # 行内注释"),
  richAfter.slice(0, richAfter.indexOf("\n---", 4))
);
check(
  "updateBook 更新已知字段且正文逐字保留",
  richFm.name === "旧书补建"
    && richFm.score === 4.5
    && richFm.category === "测试分类"
    && richFm.description === "简介更新"
    && richAfter.endsWith(richOldBookBody),
  JSON.stringify({ fm: richFm, tail: richAfter.slice(-richOldBookBody.length) })
);
const richBookFieldOrder = ["start:", "book_key:", "cover:", "name:", "author:", "description:", "score:", "category:", "source:", "status:", "custom_note:"];
const richBookFieldIndexes = richBookFieldOrder.map((key) => richAfter.indexOf(`\n${key}`));
check(
  "updateBook 已知字段按 KnowledgeOS 顺序输出且未知字段在后",
  richBookFieldIndexes.every((index) => index > 0)
    && richBookFieldIndexes.every((index, i) => i === 0 || index > richBookFieldIndexes[i - 1]),
  richBookFieldIndexes.join(",")
);
const existingLegacyKeyContent = "---\nstart: 2024/01/01\nbook_key: ABC123\nname: 旧 key 书\n---\n\n正文\n";
const existingLegacyKeyFile = await app.vault.create("Books/《旧 key 书》.md", existingLegacyKeyContent);
const legacyKeyUpdate = await books.updateBook(existingLegacyKeyFile, {
  name: "旧 key 书",
  author: [],
  description: "",
  score: "3",
  category: "",
  source: [],
  status: "在读",
  start: "2024/01/01",
  cover: "",
  bookKey: ""
});
const legacyKeyAfter = await app.vault.read(existingLegacyKeyFile);
check(
  "编辑已有非空旧 key 书籍不会被覆盖或重新生成",
  legacyKeyUpdate.generated === false
    && legacyKeyUpdate.bookKey === "ABC123"
    && legacyKeyAfter.includes("\nbook_key: ABC123\n"),
  legacyKeyAfter
);

// ---- P0-3：无 key 旧书补齐、摘抄不串书、读路径不碰撞 ----
console.log("book_key 缺失兼容与补齐");
const keylessAFile = await app.vault.create(
  "Books/《无钥匙甲》.md",
  "---\nname: 无钥匙甲\nauthor:\n  - 甲\nlegacy_note: A保留\n---\n\n甲书正文\n"
);
const keylessBFile = await app.vault.create(
  "Books/《无钥匙乙》.md",
  "---\nname: 无钥匙乙\nauthor:\n  - 乙\nlegacy_note: B保留\n---\n\n乙书正文\n"
);
const legacyExcerptA = await app.vault.create(
  "读书卡片/文章摘要_2024-02-01-08-00-00.md",
  "---\ncreated: 2024/02/01\nbook_key:\nquote: 甲的旧摘抄\nbook: \"[[《无钥匙甲》]]\"\n---\n\n"
);
const legacyExcerptB = await app.vault.create(
  "读书卡片/文章摘要_2024-02-01-08-00-01.md",
  "---\ncreated: 2024/02/01\nbook_key:\nquote: 乙的旧摘抄\nbook: \"[[《无钥匙乙》]]\"\n---\n\n"
);
const keylessBooks = books.listBooks();
const keylessA = keylessBooks.find((book) => book.path === "Books/《无钥匙甲》.md")!;
const keylessB = keylessBooks.find((book) => book.path === "Books/《无钥匙乙》.md")!;
check("getBookByKey('') 不返回任意无 key 旧书", books.getBookByKey("") === null);
check("listExcerptsForBook('') 不返回全部空 key 摘抄", excerpts.listExcerptsForBook("").length === 0);
check(
  "两本无 key 旧书的旧摘抄按 book 链接各自归属不串书",
  keylessA.excerptCount === 1
    && keylessB.excerptCount === 1
    && excerpts.listExcerptsForBookRecord(keylessA).map((item) => item.path).join(",") === legacyExcerptA.path
    && excerpts.listExcerptsForBookRecord(keylessB).map((item) => item.path).join(",") === legacyExcerptB.path,
  JSON.stringify({ a: keylessA.excerptCount, b: keylessB.excerptCount })
);
const newExcerptA = await excerpts.createExcerpt({
  book: keylessA,
  quote: "甲的新摘抄。",
  chapter: "",
  page: "",
  insight: "",
  tags: [],
  mood: ""
});
const newExcerptB = await excerpts.createExcerpt({
  book: keylessB,
  quote: "乙的新摘抄。",
  chapter: "",
  page: "",
  insight: "",
  tags: [],
  mood: ""
});
const keylessAContent = await app.vault.read(keylessAFile);
const keylessBContent = await app.vault.read(keylessBFile);
const keylessAFm = parseFrontmatterObject(keylessAContent);
const keylessBFm = parseFrontmatterObject(keylessBContent);
const newExcerptAContent = await app.vault.read(newExcerptA);
const newExcerptBContent = await app.vault.read(newExcerptB);
check(
  "为无 key 旧书新建摘抄前先补齐并持久化合法 32 位 hex book_key",
  /^[A-F0-9]{32}$/.test(String(keylessAFm.book_key))
    && /^[A-F0-9]{32}$/.test(String(keylessBFm.book_key))
    && keylessAFm.book_key !== keylessBFm.book_key,
  JSON.stringify({ a: keylessAFm.book_key, b: keylessBFm.book_key })
);
check(
  "补齐 book_key 保留旧书未知字段与正文",
  keylessAFm.legacy_note === "A保留"
    && keylessBFm.legacy_note === "B保留"
    && keylessAContent.endsWith("\n\n甲书正文\n")
    && keylessBContent.endsWith("\n\n乙书正文\n"),
  `${keylessAContent}\n---\n${keylessBContent}`
);
check(
  "两本无 key 旧书新建的摘抄各自写入对应 book_key 不串书",
  newExcerptAContent.includes(`book_key: ${keylessAFm.book_key}`)
    && newExcerptBContent.includes(`book_key: ${keylessBFm.book_key}`)
    && !newExcerptAContent.includes(`book_key: ${keylessBFm.book_key}`)
    && !newExcerptBContent.includes(`book_key: ${keylessAFm.book_key}`)
    && excerpts.listExcerptsForBook(String(keylessAFm.book_key)).map((item) => item.path).join(",") === newExcerptA.path
    && excerpts.listExcerptsForBook(String(keylessBFm.book_key)).map((item) => item.path).join(",") === newExcerptB.path,
  JSON.stringify({
    aKey: keylessAFm.book_key,
    bKey: keylessBFm.book_key,
    aList: excerpts.listExcerptsForBook(String(keylessAFm.book_key)).map((item) => item.path),
    bList: excerpts.listExcerptsForBook(String(keylessBFm.book_key)).map((item) => item.path)
  })
);
check(
  "补齐后旧摘抄仍可通过链接归属原书，且新摘抄不再空 key",
  excerpts.listExcerptsForBookRecord(books.getBookByPath("Books/《无钥匙甲》.md")!).some((item) => item.path === legacyExcerptA.path)
    && excerpts.listExcerptsForBookRecord(books.getBookByPath("Books/《无钥匙甲》.md")!).every((item) => item.path !== legacyExcerptB.path)
    && newExcerptAContent.includes("book_key: ")
    && !/^book_key:\s*$/m.test(newExcerptAContent),
  newExcerptAContent
);
const malformedKeylessFile = await app.vault.create(
  "Books/《损坏旧书》.md",
  "---\nname: 损坏旧书\nbook_key:\n正文没有结束分隔符\n"
);
const malformedBook = books.getBookByPath("Books/《损坏旧书》.md")!;
const excerptsBeforeMalformed = excerpts.listExcerpts().length;
let malformedExcerptError = "";
try {
  await excerpts.createExcerpt({
    book: malformedBook,
    quote: "不应写入。",
    chapter: "",
    page: "",
    insight: "",
    tags: [],
    mood: ""
  });
} catch (error) {
  malformedExcerptError = error instanceof Error ? error.message : String(error);
}
check(
  "旧书 frontmatter 损坏无法补 key 时阻止写入摘抄并给出错误",
  malformedExcerptError.includes("frontmatter")
    && excerpts.listExcerpts().length === excerptsBeforeMalformed
    && malformedKeylessFile !== null,
  malformedExcerptError
);
let emptyImportedRejected = false;
try {
  await excerpts.createImportedExcerpt({
    bookKey: "",
    bookBasename: "无钥匙甲",
    quote: "空 key 导入应拒绝",
    insight: "",
    created: new Date(2026, 0, 1, 8, 0, 0)
  });
} catch {
  emptyImportedRejected = true;
}
check("createImportedExcerpt 拒绝写入空 book_key 摘抄", emptyImportedRejected);

console.log("");
if (failures > 0) {
  console.error(`${failures} pipeline test(s) failed`);
  process.exit(1);
}
console.log("all pipeline tests passed");
