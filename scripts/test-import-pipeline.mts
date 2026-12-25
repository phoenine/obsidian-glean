/**
 * P3 高亮导入管线集成测试（内存 Vault mock + 真实 /usr/bin/sqlite3 临时小库）：
 * - Kindle 解析 → 预览 → 批量执行（静默建卡）→ 失败重试不重复建书 → 重复导入不覆盖本地编辑
 * - 删除不复活（拾墨内删除 / Vault 外部删除）/ 重命名 / 恢复导入 / 对账保护
 * - 基线匹配已有卡片（唯一命中跳过 + 不唯一跳过）
 * - Apple Books 副本只读校验与导入、损坏/缺库/缺列/原库路径/非 macOS 阻断
 * - 账本写入失败与损坏账本可读错误（不建半套状态）
 */
import { App, TFile } from "./mocks/obsidian-mock.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { ImportService } from "../src/services/import-service.ts";
import type { ImportServiceOptions } from "../src/services/import-service.ts";
import {
  SystemSqliteReader,
  readAppleBooksCopy,
  stageAppleBooksCopy,
  type AppleBooksSqliteReader
} from "../src/services/apple-books-reader.ts";
import {
  openApplePrivacySettings,
  type AppleAccessFs
} from "../src/services/apple-books-access.ts";
import { buildAppleAnnotationQuery, buildAppleLibraryQuery } from "../src/utils/apple-import.ts";
import { formatFilenameTimestampLocal } from "../src/utils/import-normalize.ts";
import { describeImportLedgerWork, evaluateImportConfirmation } from "../src/utils/import-preview.ts";
import { APPLE_PRIVACY_SETTINGS_URL, APPLE_TMP_COPY_DIR } from "../src/utils/apple-access.ts";
import type { ImportBookGroup, ImportExecutionProgress, ImportParseResult } from "../src/utils/import-types.ts";
import type { ZhaiZhaiSettings } from "../src/types.ts";

// 测试 bundle 输出 ESM；为延迟加载的 Node 内置模块提供 require（Obsidian 桌面端为 CJS 原生 require）
if (typeof globalThis.require !== "function") {
  (globalThis as unknown as { require: NodeRequire }).require = createRequire(import.meta.url);
}

let failures = 0;
let assertions = 0;

function check(name: string, condition: boolean, detail?: string): void {
  assertions += 1;
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

function eq(name: string, actual: unknown, expected: unknown): void {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `expected: ${JSON.stringify(expected)}\n  actual: ${JSON.stringify(actual)}`);
}

const FIXED_NOW = new Date(2026, 11, 24, 10, 30, 0);

function makeSettings(overrides: Partial<ZhaiZhaiSettings> = {}): ZhaiZhaiSettings {
  return {
    booksFolder: "Books",
    excerptsFolder: "读书卡片",
    moods: ["冷静", "警醒", "成长", "认知", "治愈"],
    defaultStatus: "在读",
    includeThinkingCallouts: true,
    includeDataviewSection: true,
    wrapNameInBookBrackets: true,
    homeFile: "Database/藏书阁.base",
    aiModel: { runtime: "disabled", apiBaseUrl: "", apiKey: "", model: "" },
    ...overrides
  };
}

function bookNote(input: { name: string; key: string; author: string; source?: string; status?: string }): string {
  return [
    "---",
    "start: 2024/01/01",
    `book_key: ${input.key}`,
    "cover:",
    `name: ${input.name}`,
    "author:",
    `  - ${input.author}`,
    "description:",
    "score:",
    "category:",
    "source:",
    `  - ${input.source ?? "Kindle"}`,
    `status: ${input.status ?? "在读"}`,
    "---",
    "",
    "## 读书卡片",
    ""
  ].join("\n");
}

function excerptNote(input: { created?: string; bookKey: string; quote: string; book: string; insight?: string }): string {
  return [
    "---",
    `created: ${input.created ?? "2024/01/01"}`,
    `book_key: ${input.bookKey}`,
    `quote: ${input.quote}`,
    `book: "[[《${input.book}》]]"`,
    `insight: ${input.insight ?? ""}`,
    "chapter:",
    "page:",
    "tags:",
    "mood:",
    "---",
    ""
  ].join("\n");
}

interface Env {
  app: App;
  settings: ZhaiZhaiSettings;
  books: BookService;
  excerpts: ExcerptService;
  service: ImportService;
}

function makeEnv(
  initialFiles: Record<string, string>,
  settingsOverrides: Partial<ZhaiZhaiSettings> = {},
  serviceOptions: Partial<ImportServiceOptions> = {}
): Env {
  const app = new App(initialFiles);
  const settings = makeSettings(settingsOverrides);
  const books = new BookService(app as unknown as ConstructorParameters<typeof BookService>[0], () => settings);
  const excerpts = new ExcerptService(app as unknown as ConstructorParameters<typeof ExcerptService>[0], () => settings);
  const service = new ImportService(
    app as unknown as ConstructorParameters<typeof ImportService>[0],
    () => settings,
    books,
    excerpts,
    { pluginId: "zhaizhai", now: () => FIXED_NOW, ...serviceOptions }
  );
  return { app, settings, books, excerpts, service };
}

function bookList(env: Env) {
  return env.books.listBooks();
}

function excerptList(env: Env) {
  return env.excerpts.listExcerpts();
}

function countFiles(env: Env, prefix: string): number {
  return env.app.vault.getFiles().filter((file) => file.path.startsWith(prefix)).length;
}

function ledgerFilePath(): string {
  return ".obsidian/plugins/zhaizhai/import-state.json";
}

/* =====================================================================
   1. Kindle 端到端：导入 / 失败重试 / 不重复建书 / 不覆盖本地编辑 / 删除不复活 / 恢复
   ===================================================================== */
console.log("Kindle 端到端：导入 / 重试 / 本地编辑 / 删除不复活 / 恢复");
{
  const env = makeEnv({
    "Books/《纳瓦尔宝典》.md": bookNote({ name: "纳瓦尔宝典", key: "NAVALKEY", author: "埃里克·乔根森" }),
    "读书卡片/文章摘要_2024-01-01-08-00-00.md": excerptNote({ bookKey: "NAVALKEY", quote: "原有卡片", book: "纳瓦尔宝典" })
  });
  await env.service.init();
  check("账本初始为空且无读取错误", env.service.getLoadError() === null && env.service.summary().totalActive === 0);

  const kindleText = [
    "纳瓦尔宝典 (埃里克·乔根森)",
    "- 您在位置 #100-110的标注 | 添加于 2024年1月2日 上午10:00:00",
    "纳瓦尔摘抄正文",
    "",
    "==========",
    "全新书籍 (新作者)",
    "- 您在位置 #200-210的标注 | 添加于 2024年1月3日 上午11:00:00",
    "新书摘抄一",
    "",
    "==========",
    "全新书籍 (新作者)",
    "- 您在位置 #220-230的标注 | 添加于 2024年1月3日 上午11:00:00",
    "新书摘抄二",
    "",
    "==========",
    "全新书籍 (新作者)",
    "- 您在位置 #240 的书签 | 添加于 2024年1月3日 上午11:00:00",
    "",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(kindleText));
  check("Kindle 解析：3 条有效 + 1 条书签跳过", parseResult.items.length === 3 && parseResult.skippedRecords.length === 1);

  const preview1 = await env.service.prepareImport(parseResult);
  const navalGroup = preview1.groups.find((group) => group.sourceTitle === "纳瓦尔宝典")!;
  const newGroup = preview1.groups.find((group) => group.sourceTitle === "全新书籍")!;
  check("Kindle 现有书唯一命中预选", navalGroup.action === "existing" && navalGroup.targetBookKey === "NAVALKEY" && navalGroup.matchOrigin === "unique");
  check(
    "Kindle 未命中书默认显式列入将新建书籍（非待确认）",
    newGroup.action === "new"
      && newGroup.matchOrigin === "unmatched"
      && newGroup.newBookDraft.name === "全新书籍"
      && newGroup.newBookDraft.author === "新作者"
      && newGroup.newBookDraft.source === "Kindle"
  );
  eq("未命中书待确认计数为 0、将新建书籍 1 本", [preview1.summary.pendingBooks, preview1.summary.newBooksCount], [0, 1]);
  eq("预览新增计数（未命中书默认新建并计入预计新增）", preview1.summary.newCount, 3);

  const groups: ImportBookGroup[] = preview1.groups;
  const preview2 = env.service.buildPreviewWithGroups(parseResult, groups);
  eq("默认新建清单待确认计数为 0", preview2.summary.pendingBooks, 0);
  eq("默认新建清单预计新建 1 本书、3 条摘抄", [preview2.summary.newBooksCount, preview2.summary.newCount], [1, 3]);
  const importGate = evaluateImportConfirmation({
    summary: preview2.summary,
    classified: preview2.classified,
    groups,
    ledger: env.service.getLedgerState()
  });
  check("确认门闩：有新卡时允许导入并使用「确认并开始导入（N 条）」文案", importGate.allowed && importGate.action === "import" && importGate.label === "确认并开始导入（3 条）");
  const plannedNewPaths = Object.values(preview2.plannedPaths);
  check("预览预计同秒冲突 -1 后缀", plannedNewPaths.some((p) => p.endsWith("文章摘要_2024-01-03-11-00-00.md")) && plannedNewPaths.some((p) => p.endsWith("文章摘要_2024-01-03-11-00-00-1.md")), plannedNewPaths.join(", "));

  // 模拟第二条新卡写入失败一次（文件被占用）
  const vaultAny = env.app.vault as unknown as {
    create(path: string, content: string): Promise<TFile>;
  };
  const originalCreate = vaultAny.create.bind(env.app.vault);
  let failPath: string | null = "读书卡片/文章摘要_2024-01-03-11-00-00-1.md";
  vaultAny.create = async (filePath: string, content: string) => {
    if (failPath && filePath === failPath) {
      failPath = null;
      throw new Error("EBUSY：目标文件被外部同步进程短暂占用");
    }
    return originalCreate(filePath, content);
  };

  const progressEvents: ImportExecutionProgress[] = [];
  const result1 = await env.service.executeImport({
    parseResult,
    groups,
    onProgress: (progress) => progressEvents.push(progress)
  });
  check("批量执行进度回调含 total=3 与完成计数", progressEvents.some((event) => event.total === 3) && progressEvents.some((event) => event.done >= 1));
  eq("首次导入：新建 2 条、失败 1 条", [result1.createdCount, result1.failedItems.length], [2, 1]);
  eq("首次导入：新建书籍 1 本、跳过书签 1 条", [result1.createdBooksCount, result1.skippedInvalid], [1, 1]);
  check("失败条目记录文件名与可读错误", result1.failedItems[0].fileHint.endsWith("文章摘要_2024-01-03-11-00-00-1.md") && result1.failedItems[0].error.includes("EBUSY"));
  eq("失败项所属分书目行标记 failed", result1.perBook.find((row) => row.title === "全新书籍")?.failed, 1);
  check("首次导入后书籍与卡片写入", bookList(env).some((book) => book.name === "全新书籍") && countFiles(env, "读书卡片/") === 3);
  check("批处理只落 1 本新书（未重复建书）", bookList(env).filter((book) => book.name === "全新书籍").length === 1);

  const newBook = bookList(env).find((book) => book.name === "全新书籍")!;
  check("新书 book_key 为 32 位十六进制且不采用 asset_id", /^[A-F0-9]{32}$/.test(newBook.bookKey));
  const bookContent = env.app.vault.contents.get(newBook.path) ?? "";
  check("新书 source 沿用 Kindle、status 沿用默认设置", bookContent.includes("  - Kindle") && bookContent.includes("status: 在读"));
  check("新书正文写入 dataviewjs（复用 BookService）", bookContent.includes("## 读书卡片") && bookContent.includes("```dataviewjs"));

  const importedCard = excerptList(env).find((excerpt) => excerpt.quote === "纳瓦尔摘抄正文")!;
  const cardContent = env.app.vault.contents.get(importedCard.path) ?? "";
  const fieldOrder = ["created:", "book_key:", "quote:", "book:", "insight:", "chapter:", "page:", "tags:", "mood:"].map((field) => cardContent.indexOf(`${field}`));
  check("摘抄 frontmatter 字段顺序符合 KnowledgeOS", fieldOrder.every((index, i) => index >= 0 && (i === 0 || index > fieldOrder[i - 1])), fieldOrder.join(","));
  check("导入卡片零 schema 变更（无来源/CFI 字段）", !/source_id|sourceId|cfi|location|importedAt/i.test(cardContent));
  check("导入卡片 created 使用来源本地时间", cardContent.includes("created: 2024/01/02"));
  check("导入卡片 chapter/page/tags/mood 留空", cardContent.includes("chapter:\n") && cardContent.includes("page:\n") && cardContent.includes("tags:\n") && cardContent.includes("mood:\n"));
  check("导入卡片思考卡骨架按 includeThinkingCallouts 写入", cardContent.includes("## 思考卡片") && cardContent.includes("> [!note] Topic"));
  check("导入卡片文件名使用来源时间本地时区", importedCard.path === "读书卡片/文章摘要_2024-01-02-10-00-00.md", importedCard.path);

  // 重试失败项：复用已建新书，不重复建书
  const booksBeforeRetry = bookList(env).length;
  const result2 = await env.service.retryFailedImport({ result: result1 });
  eq("重试后失败项清零、新增 3 条", [result2.failedItems.length, result2.createdCount], [0, 3]);
  eq("重试后书籍数量不变（不重复建书）", bookList(env).length, booksBeforeRetry);
  eq("重试后分书目行 failed 归零", result2.perBook.find((row) => row.title === "全新书籍")?.failed, 0);
  check("重试补建同秒 -1 后缀卡片", Boolean(env.app.vault.getAbstractFileByPath("读书卡片/文章摘要_2024-01-03-11-00-00-1.md")));
  check("重试后账本 mapping 记忆 sourceBookId → book_key", env.service.getLedgerState().bookMappings.some((mapping) => mapping.sourceBookId === newGroup.sourceBookId && mapping.bookKey === newBook.bookKey));
  check("账本 active 记录 3 条并含来源元数据", Object.keys(env.service.getLedgerState().items).length === 3 && env.service.getLedgerState().items[importedCard.sourceId ?? ""] === undefined);
  const storedLedger = env.app.vault.adapter.files.get(ledgerFilePath());
  check("账本落盘插件目录 import-state.json（非 data.json）", Boolean(storedLedger) && !env.app.vault.adapter.files.has(".obsidian/plugins/zhaizhai/data.json"));
  check("导入历史记录最近一次结果", env.service.getLedgerState().runs[0].createdCount === 3 && env.service.getLedgerState().runs[0].failedCount === 0);

  // 本地编辑后重复导入：不覆盖本地修改
  const editedContent = cardContent
    .replace("quote: 纳瓦尔摘抄正文", "quote: 本地改写的摘抄正文")
    .replace("insight:", "insight: 我的本地感悟")
    .replace("mood:", "mood: 治愈")
    .replace("tags:", "tags:\n  - 本地标签");
  env.app.vault.addFile(importedCard.path, editedContent);
  const previewRepeat = await env.service.prepareImport(parseResult);
  eq("重复导入：3 条已导入跳过、无新增", [previewRepeat.summary.newCount, previewRepeat.summary.importedCount], [0, 3]);
  const repeatResult = await env.service.executeImport({
    parseResult,
    groups: previewRepeat.groups
  });
  eq("重复导入执行不新建任何卡片", repeatResult.createdCount, 0);
  eq("重复导入不覆盖本地 quote/insight/mood/tags/文件名", env.app.vault.contents.get(importedCard.path), editedContent);
  check("重复导入后卡片数量不增加", countFiles(env, "读书卡片/") === 4);

  // 拾墨内删除（带 pending 标记）→ 墓碑原因「拾墨内删除」
  const newCardOne = excerptList(env).find((excerpt) => excerpt.quote === "新书摘抄一")!;
  env.service.beginInPluginDelete(newCardOne.path);
  env.app.vault.removeFile(newCardOne.path);
  await env.service.handleVaultFileDeleted(newCardOne.path);
  env.service.endInPluginDelete(newCardOne.path);
  const tombGlean = env.service.getLedgerState().ignored.find((entry) => entry.reason === "glean-delete");
  check("拾墨内删除写入墓碑且 active 移除", Boolean(tombGlean) && tombGlean?.bookName === "全新书籍" && tombGlean?.quotePreview === "新书摘抄一" && !env.service.getLedgerState().items[tombGlean!.sourceId]);
  const previewAfterDelete = await env.service.prepareImport(parseResult);
  eq("删除后重复导入：已删除忽略 1、无新增", [previewAfterDelete.summary.ignoredCount, previewAfterDelete.summary.newCount], [1, 0]);
  const newCardOneSourceId = tombGlean!.sourceId;
  await env.service.restoreIgnored([newCardOneSourceId]);
  check("恢复导入仅取消忽略（不立即重建卡片）", !env.service.getLedgerState().ignored.some((entry) => entry.sourceId === newCardOneSourceId) && !env.app.vault.getAbstractFileByPath(newCardOne.path));
  const previewRestored = await env.service.prepareImport(parseResult);
  check("恢复导入后下次导入归入预计新增", previewRestored.classified.find((entry) => entry.item.sourceId === newCardOneSourceId)?.bucket === "new");
  const restoreExec = await env.service.executeImport({ parseResult, groups: previewRestored.groups });
  eq("恢复导入后下次导入重建卡片", restoreExec.createdCount, 1);
  check("恢复导入重建卡片落盘", countFiles(env, "读书卡片/") === 4 && Boolean(env.app.vault.getAbstractFileByPath(newCardOne.path)));

  // Vault 外部重命名维护路径，再删除写入 vault-delete
  const renamedPath = "读书卡片/外部重命名卡片.md";
  const contentBeforeRename = env.app.vault.contents.get(importedCard.path) ?? "";
  env.app.vault.removeFile(importedCard.path);
  env.app.vault.addFile(renamedPath, contentBeforeRename);
  await env.service.handleVaultFileRenamed(importedCard.path, renamedPath);
  const renamedRecord = Object.values(env.service.getLedgerState().items).find((record) => record.cardPath === renamedPath);
  check("Vault 外部重命名迁移账本 active 路径", Boolean(renamedRecord));
  env.app.vault.removeFile(renamedPath);
  await env.service.handleVaultFileDeleted(renamedPath);
  const tombVault = env.service.getLedgerState().ignored.find((entry) => entry.sourceId === renamedRecord!.sourceId);
  check("Vault 外部删除写入墓碑 cause=vault-delete", tombVault?.reason === "vault-delete");

  // 对账：active 但文件缺失（未收到 delete 事件）→ 显式导入时移入 ignored
  const newCardTwo = excerptList(env).find((excerpt) => excerpt.quote === "新书摘抄二")!;
  env.app.vault.removeFile(newCardTwo.path);
  const previewReconcile = await env.service.prepareImport(parseResult);
  check("显式导入对账：路径缺失的 active 移入 ignored（vault-delete）", previewReconcile.summary.ignoredCount >= 2 && env.service.getLedgerState().ignored.some((entry) => entry.bookName === "全新书籍" && entry.reason === "vault-delete"));
}

/* =====================================================================
   1.5 作者译名差异但书名唯一命中：自动匹配现有书，不阻塞确认
   ===================================================================== */
console.log("书目匹配容错：作者译名差异 + 唯一书名自动匹配不阻塞");
{
  const env = makeEnv({
    "Books/《Feeling Great》.md": bookNote({ name: "Feeling Great", key: "FGKEY", author: "David D. Burns" })
  });
  await env.service.init();
  const text = [
    "Feeling Great (大卫·伯恩斯)",
    "- 您在位置 #1-2的标注 | 添加于 2024年2月1日 上午8:00:00",
    "作者译名不同但书名唯一命中的摘抄",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("author-fault.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parseResult);
  const group = preview.groups[0];
  check(
    "作者译名差异但书名唯一命中自动匹配现有书（不强制人工确认）",
    group.action === "existing"
      && group.matchOrigin === "unique"
      && group.targetBookKey === "FGKEY"
      && preview.summary.pendingBooks === 0
      && Boolean(group.authorHint)
  );
  const gate = evaluateImportConfirmation({
    summary: preview.summary,
    classified: preview.classified,
    groups: preview.groups,
    ledger: env.service.getLedgerState()
  });
  check("作者差异自动匹配后确认门闩可用", gate.allowed && gate.action === "import" && gate.label === "确认并开始导入（1 条）");
}

/* =====================================================================
   2. 取消剩余导入
   ===================================================================== */
console.log("批量执行：取消剩余导入");
{
  const env = makeEnv({
    "Books/《取消之书》.md": bookNote({ name: "取消之书", key: "CANCELKEY", author: "取消作者" })
  });
  await env.service.init();
  const text = [
    "取消之书 (取消作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年2月1日 上午8:00:00",
    "取消测试第一条",
    "==========",
    "取消之书 (取消作者)",
    "- 您在位置 #3-4的标注 | 添加于 2024年2月1日 上午8:00:01",
    "取消测试第二条",
    "==========",
    "取消之书 (取消作者)",
    "- 您在位置 #5-6的标注 | 添加于 2024年2月1日 上午8:00:02",
    "取消测试第三条",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("cancel.txt", text);
  const preview = await env.service.prepareImport(parseResult);
  eq("取消测试准备：3 条预计新增", preview.summary.newCount, 3);
  let done = 0;
  const result = await env.service.executeImport({
    parseResult,
    groups: preview.groups,
    onProgress: (progress) => {
      done = progress.done;
    },
    shouldCancel: () => done >= 1
  });
  check("取消剩余：仅写入 1 条并标记取消/剩余 2 条", result.wasCancelled && result.createdCount === 1 && result.remainingOnCancel === 2, JSON.stringify({ cancelled: result.wasCancelled, created: result.createdCount, remaining: result.remainingOnCancel }));
  eq("取消后仅落盘 1 张卡片", countFiles(env, "读书卡片/"), 1);
  check("取消后已写入卡片保留", excerptList(env).some((excerpt) => excerpt.quote === "取消测试第一条"));
}

/* =====================================================================
   3. 基线匹配已有卡片（唯一命中跳过 + 不唯一跳过）
   ===================================================================== */
console.log("基线匹配已有卡片：唯一命中跳过 / 不唯一跳过");
{
  const env = makeEnv({
    "Books/《基线之书》.md": bookNote({ name: "基线之书", key: "BASEKEY", author: "基线作者" }),
    "读书卡片/手工卡片.md": excerptNote({ bookKey: "BASEKEY", quote: "已有手工摘抄内容", book: "基线之书", insight: "手工感悟保留" }),
    "读书卡片/重复卡片1.md": excerptNote({ bookKey: "BASEKEY", quote: "重复基线引用", book: "基线之书" }),
    "读书卡片/重复卡片2.md": excerptNote({ bookKey: "BASEKEY", quote: " 重复基线引用 ", book: "基线之书" })
  });
  await env.service.init();
  const text = [
    "基线之书 (基线作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年3月1日 上午9:00:00",
    "已有手工摘抄内容",
    "==========",
    "基线之书 (基线作者)",
    "- 您在位置 #3-4的标注 | 添加于 2024年3月1日 上午9:00:01",
    "重复基线引用",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("baseline.txt", text);
  const preview = await env.service.prepareImport(parseResult);
  const uniqueItem = parseResult.items.find((item) => item.quote === "已有手工摘抄内容")!;
  const ambigItem = parseResult.items.find((item) => item.quote === "重复基线引用")!;
  const uniqueClass = preview.classified.find((entry) => entry.item.sourceId === uniqueItem.sourceId)!;
  const ambigClass = preview.classified.find((entry) => entry.item.sourceId === ambigItem.sourceId)!;
  check("基线唯一命中归入已导入跳过并记录路径", uniqueClass.bucket === "imported" && uniqueClass.baselineNew === true && uniqueClass.baselinePath === "读书卡片/手工卡片.md");
  check("基线匹配不唯一进入跳过且不静默合并/删除", ambigClass.bucket === "skipped" && ambigClass.label.includes("基线匹配不唯一"));
  eq("基线场景 5 桶统计", [preview.summary.newCount, preview.summary.importedCount, preview.summary.skippedCount], [0, 1, 1]);
  const result = await env.service.executeImport({ parseResult, groups: preview.groups });
  eq("基线匹配不重复建卡", [result.createdCount, countFiles(env, "读书卡片/")], [0, 3]);
  const activeBaseline = env.service.getLedgerState().items[uniqueItem.sourceId];
  check("基线匹配写入账本 active 并标记 baseline", activeBaseline?.baseline === true && activeBaseline?.cardPath === "读书卡片/手工卡片.md");
  check("已有手工卡片未被改写", (env.app.vault.contents.get("读书卡片/手工卡片.md") ?? "").includes("insight: 手工感悟保留"));
}

/* =====================================================================
   3.5 确认门闩回归（P1）：newCount=0 时仍需允许落账，而不阻断基线/映射/记住跳过
   ===================================================================== */
console.log("确认门闩与账本写入（P1 回归）：baseline-only / 本地改写 / 记住跳过 / 待确认阻断");
{
  // ① baseline-only 首次导入：预计新增 0，但需要写 baseline active + 书目映射
  const env = makeEnv({
    "Books/《门闩之书》.md": bookNote({ name: "门闩之书", key: "GATEKEY", author: "门闩作者" }),
    "读书卡片/已有卡.md": excerptNote({ bookKey: "GATEKEY", quote: "门闩已有摘抄", book: "门闩之书", insight: "手工感悟" })
  });
  await env.service.init();
  const gateText = [
    "门闩之书 (门闩作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年6月1日 上午9:00:00",
    "门闩已有摘抄",
    "=========="
  ].join("\n");
  const gateParse = env.service.parseKindleFile("gate.txt", gateText);
  const gatePreview = await env.service.prepareImport(gateParse);
  const gateSourceItem = gateParse.items[0];
  check("P1 前置：baseline-only 预览 newCount=0 且命中基线", gatePreview.summary.newCount === 0 && gatePreview.summary.importedCount === 1 && gatePreview.classified[0]?.baselineNew === true && gatePreview.classified[0]?.bucket === "imported");
  eq("P1 前置：baseline-only 无待确认书目", gatePreview.summary.pendingBooks, 0);
  const baselineGate = evaluateImportConfirmation({
    summary: gatePreview.summary,
    classified: gatePreview.classified,
    groups: gatePreview.groups,
    ledger: env.service.getLedgerState(),
    previewError: null
  });
  check(
    "① baseline-only 首次导入允许确认（确认并写入账本）",
    baselineGate.allowed
      && baselineGate.action === "ledger-only"
      && baselineGate.label === "确认并写入账本"
      && baselineGate.newItemCount === 0
      && baselineGate.baselineCount === 1
      && baselineGate.mappingChangeCount === 1
      && baselineGate.ledgerWorkCount === 2,
    JSON.stringify(baselineGate)
  );
  check("账本待写入摘要含基线匹配与书目映射", describeImportLedgerWork(baselineGate) === "基线匹配 1 条、书目映射 1 本", describeImportLedgerWork(baselineGate));

  // 真实走门闩：仅当门闩允许才执行导入
  let gateExecResult: Awaited<ReturnType<typeof env.service.executeImport>> | null = null;
  if (baselineGate.allowed) {
    gateExecResult = await env.service.executeImport({ parseResult: gateParse, groups: gatePreview.groups });
  }
  check("① 门闩允许后真实执行命令成功（无新增卡、无失败）", gateExecResult !== null && gateExecResult.createdCount === 0 && gateExecResult.failedItems.length === 0 && gateExecResult.skippedImported === 1);
  const gateLedger = env.service.getLedgerState();
  check(
    "① 执行后账本写入 baseline active（含 cardPath/baseline 标记）",
    gateLedger.items[gateSourceItem.sourceId]?.status === "active"
      && gateLedger.items[gateSourceItem.sourceId]?.baseline === true
      && gateLedger.items[gateSourceItem.sourceId]?.cardPath === "读书卡片/已有卡.md"
  );
  check(
    "① 执行后账本写入 sourceBookId → book_key 映射",
    gateLedger.bookMappings.some(
      (mapping) => mapping.sourceBookId === gateSourceItem.sourceBookId && mapping.bookKey === "GATEKEY"
    )
  );
  eq("① 执行后仍只有 1 张已有卡（不重复建卡）", countFiles(env, "读书卡片/"), 1);

  // ② 随后本地修改该卡 quote 再导入：不得新建重复卡；且无更多可落账内容时门闩禁用
  const editedGateCard = (env.app.vault.contents.get("读书卡片/已有卡.md") ?? "").replace(
    "quote: 门闩已有摘抄",
    "quote: 本地改写后的门闩摘抄"
  );
  env.app.vault.addFile("读书卡片/已有卡.md", editedGateCard);
  const repeatGatePreview = await env.service.prepareImport(gateParse);
  const repeatGate = evaluateImportConfirmation({
    summary: repeatGatePreview.summary,
    classified: repeatGatePreview.classified,
    groups: repeatGatePreview.groups,
    ledger: env.service.getLedgerState(),
    previewError: null
  });
  check(
    "② 本地改写 quote 再导入：账本 active 使其归入已导入跳过，newCount=0",
    repeatGatePreview.summary.newCount === 0
      && repeatGatePreview.summary.importedCount === 1
      && repeatGatePreview.classified[0]?.bucket === "imported"
      && repeatGatePreview.classified[0]?.baselineNew !== true
  );
  check("② 无新卡且无待落账确认时门闩禁用并提示无变更", !repeatGate.allowed && repeatGate.action === "noop" && repeatGate.label === "没有可导入的变更" && repeatGate.ledgerWorkCount === 0);
  // 即使绕过 UI 直接调用服务，也只会跳过、不重复建卡
  const forcedRepeat = await env.service.executeImport({ parseResult: gateParse, groups: repeatGatePreview.groups });
  check("② 直接执行也不新建重复卡且保留本地改写", forcedRepeat.createdCount === 0 && countFiles(env, "读书卡片/") === 1 && env.app.vault.contents.get("读书卡片/已有卡.md") === editedGateCard);
  check("② 账本 active 仍在且 sourceId 不变", env.service.getLedgerState().items[gateSourceItem.sourceId]?.cardPath === "读书卡片/已有卡.md");

  // ③ 无新卡但勾选「记住跳过此书」：允许确认并落账 skippedBooks
  const skipEnv = makeEnv({});
  await skipEnv.service.init();
  const skipText = [
    "跳过之书 (跳过作者)",
    "- 您在位置 #10-12的标注 | 添加于 2024年6月2日 上午10:00:00",
    "跳过书的摘抄",
    "=========="
  ].join("\n");
  const skipParse = skipEnv.service.parseKindleFile("skip.txt", skipText);
  const skipPreview = await skipEnv.service.prepareImport(skipParse);
  const skipGroups = skipPreview.groups.map((group) => ({
    ...group,
    action: "skip" as const,
    targetBookKey: "",
    rememberSkip: true
  }));
  const skipPreview2 = skipEnv.service.buildPreviewWithGroups(skipParse, skipGroups);
  const skipGate = evaluateImportConfirmation({
    summary: skipPreview2.summary,
    classified: skipPreview2.classified,
    groups: skipGroups,
    ledger: skipEnv.service.getLedgerState(),
    previewError: null
  });
  check(
    "③ 无新卡但勾选记住跳过：允许确认并写入账本",
    skipPreview2.summary.newCount === 0
      && skipPreview2.summary.pendingBooks === 0
      && skipGate.allowed
      && skipGate.action === "ledger-only"
      && skipGate.label === "确认并写入账本"
      && skipGate.skipChangeCount === 1
      && skipGate.baselineCount === 0
      && skipGate.mappingChangeCount === 0,
    JSON.stringify({ summary: skipPreview2.summary, gate: skipGate })
  );
  const skipExec = await skipEnv.service.executeImport({ parseResult: skipParse, groups: skipGroups });
  eq("③ 执行后未新建卡片/书籍", [skipExec.createdCount, skipExec.createdBooksCount, countFiles(skipEnv, "读书卡片/"), bookList(skipEnv).length], [0, 0, 0, 0]);
  const rememberedSkip = skipEnv.service.getLedgerState().skippedBooks.find(
    (entry) => entry.sourceBookId === skipParse.items[0].sourceBookId
  );
  check("③ 账本写入记住跳过的 sourceBookId", Boolean(rememberedSkip) && rememberedSkip?.sourceTitle === "跳过之书" && rememberedSkip?.sourceAuthor === "跳过作者" && skipEnv.service.getLedgerState().skippedBooks.length === 1);
  const skipPreviewAgain = await skipEnv.service.prepareImport(skipParse);
  check(
    "③ 再次导入自动按记住跳过处理（已持久化）",
    skipPreviewAgain.groups[0]?.action === "skip"
      && skipPreviewAgain.groups[0]?.matchOrigin === "remembered-skip"
      && skipPreviewAgain.groups[0]?.rememberSkip === true
  );

  // ④ 有待确认书目时门闩仍禁用，服务层仍拒绝执行
  const pendingEnv = makeEnv({
    "Books/《分心不是我的错》.md": bookNote({ name: "分心不是我的错", key: "PENDKEY1", author: "作者甲" }),
    "Books/《分心的孩子这样教》.md": bookNote({ name: "分心的孩子这样教", key: "PENDKEY2", author: "作者乙" })
  });
  await pendingEnv.service.init();
  const pendingText = [
    "分心 (作者甲)",
    "- 您在位置 #1-2的标注 | 添加于 2024年6月3日 上午9:00:00",
    "多候选待确认摘抄",
    "=========="
  ].join("\n");
  const pendingParse = pendingEnv.service.parseKindleFile("pending.txt", pendingText);
  const pendingPreview = await pendingEnv.service.prepareImport(pendingParse);
  const pendingGate = evaluateImportConfirmation({
    summary: pendingPreview.summary,
    classified: pendingPreview.classified,
    groups: pendingPreview.groups,
    ledger: pendingEnv.service.getLedgerState(),
    previewError: null
  });
  check(
    "④ 有待确认书目时门闩禁用并提示剩余数量",
    pendingPreview.summary.pendingBooks === 1
      && !pendingGate.allowed
      && pendingGate.action === "blocked"
      && pendingGate.reason?.includes("还有 1 本书目待确认匹配") === true
  );
  let pendingRejected = "";
  try {
    await pendingEnv.service.executeImport({ parseResult: pendingParse, groups: pendingPreview.groups });
  } catch (error) {
    pendingRejected = error instanceof Error ? error.message : String(error);
  }
  check("④ 服务层拒绝带待确认书目的执行且不写账本/不建卡", pendingRejected.includes("待确认") && countFiles(pendingEnv, "读书卡片/") === 0 && Object.keys(pendingEnv.service.getLedgerState().items).length === 0 && pendingEnv.service.getLedgerState().bookMappings.length === 0);
}

/* =====================================================================
   4. 新书创建失败 → 重试只建 1 本不重复
   ===================================================================== */
console.log("失败重试：建书失败后重试不重复建书");
{
  const env = makeEnv({});
  await env.service.init();
  const text = [
    "重试新书 (重试作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年4月1日 上午9:00:00",
    "重试新书摘抄",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("retry.txt", text);
  const preview = await env.service.prepareImport(parseResult);
  const groups = preview.groups.map((group) => ({
    ...group,
    action: "new" as const,
    newBookDraft: { ...group.newBookDraft, name: "重试新书", author: "重试作者", source: "Kindle", status: "在读" }
  }));
  const vaultAny = env.app.vault as unknown as { create(path: string, content: string): Promise<TFile> };
  const originalCreate = vaultAny.create.bind(env.app.vault);
  let bookCreateFailed = false;
  vaultAny.create = async (filePath: string, content: string) => {
    if (!bookCreateFailed && filePath.startsWith("Books/")) {
      bookCreateFailed = true;
      throw new Error("EACCES：无法创建书籍笔记");
    }
    return originalCreate(filePath, content);
  };
  const first = await env.service.executeImport({ parseResult, groups });
  check("建书失败时记录失败项且不建书", first.failedItems.length === 1 && first.createdBooksCount === 0 && bookList(env).length === 0);
  const retry = await env.service.retryFailedImport({ result: first });
  eq("重试成功建书 1 本并建卡 1 张", [retry.failedItems.length, retry.createdCount, retry.createdBooksCount, bookList(env).length, countFiles(env, "读书卡片/")], [0, 1, 1, 1, 1]);
  check("重试后不重复建书（同名书仅 1 本）", bookList(env).filter((book) => book.name === "重试新书").length === 1);
  check("重试后账本映射已写入", env.service.getLedgerState().bookMappings.some((mapping) => mapping.sourceTitle === "重试新书"));
}

/* =====================================================================
   5. 账本写入失败与损坏账本保护
   ===================================================================== */
console.log("账本持久化：写入失败可读错误 / 损坏文件不被覆盖");
{
  const env = makeEnv({
    "Books/《账本之书》.md": bookNote({ name: "账本之书", key: "LEDGERKEY", author: "账本作者" })
  });
  await env.service.init();
  const text = [
    "账本之书 (账本作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年5月1日 上午9:00:00",
    "账本测试摘抄",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("ledger.txt", text);
  const preview = await env.service.prepareImport(parseResult);
  const result = await env.service.executeImport({ parseResult, groups: preview.groups });
  eq("账本写入失败测试前：成功导入 1 条", result.createdCount, 1);
  const cardPath = excerptList(env)[0].path;
  const ledgerBefore = env.app.vault.adapter.files.get(ledgerFilePath()) ?? "";
  env.app.vault.adapter.failWrites = true;
  env.app.vault.removeFile(cardPath);
  let writeError = "";
  try {
    await env.service.handleVaultFileDeleted(cardPath);
  } catch (error) {
    writeError = error instanceof Error ? error.message : String(error);
  }
  check("账本写入失败抛出可读错误", writeError.includes("写入导入账本失败") && writeError.includes("permission denied"));
  check("写入失败不提交半套内存状态（active 仍保留）", Object.keys(env.service.getLedgerState().items).length === 1);
  eq("写入失败不破坏账本文件内容", env.app.vault.adapter.files.get(ledgerFilePath()), ledgerBefore);
  check("写入失败清理临时文件", !env.app.vault.adapter.files.has(`${ledgerFilePath()}.tmp`));
  env.app.vault.adapter.failWrites = false;

  // 损坏账本：启动给可读错误，不覆盖文件，导入被阻断
  env.app.vault.adapter.files.set(ledgerFilePath(), "{broken json");
  const envBroken = makeEnv({
    "Books/《账本之书》.md": bookNote({ name: "账本之书", key: "LEDGERKEY", author: "账本作者" })
  });
  envBroken.app.vault.adapter.files.set(ledgerFilePath(), "{broken json");
  await envBroken.service.init();
  const loadError = envBroken.service.getLoadError();
  check("损坏账本启动产生可读错误", Boolean(loadError) && loadError!.includes("读取导入账本失败") && loadError!.includes("JSON"));
  eq("损坏账本不被覆盖", envBroken.app.vault.adapter.files.get(ledgerFilePath()), "{broken json");
  let importBlocked = "";
  try {
    await envBroken.service.prepareImport(envBroken.service.parseKindleFile("x.txt", text));
  } catch (error) {
    importBlocked = error instanceof Error ? error.message : String(error);
  }
  check("账本不可用时导入被阻断并给出同一可读错误", importBlocked.includes("读取导入账本失败"));
  eq("损坏账本在阻断后仍保持原样", envBroken.app.vault.adapter.files.get(ledgerFilePath()), "{broken json");
}

/* =====================================================================
   5.5 Apple Books 重设计：自动读取（注入 FS/Reader）/ 权限分类 / /tmp 副本 / 状态 / 系统设置
   ===================================================================== */
console.log("Apple Books 重设计：自动读取 / 权限分类 / /tmp 副本 / 状态检测 / 系统设置");
{
  const fixture = appleDocsFixture();
  const autoFake = createFakeAppleFs({
    files: fixture.files,
    tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-abc123"
  });
  const autoReader = createFakeAppleReader();
  const autoEnv = makeEnv({}, {}, {
    reader: autoReader,
    appleAccessFs: autoFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await autoEnv.service.init();
  const autoResult = await autoEnv.service.loadAppleAuto();
  check("自动读取成功（无阻断错误）", autoResult.validationError === null, autoResult.validationError ?? "");
  check(
    "自动读取解析 EPUB 划线/笔记并保持稳定 ID",
    autoResult.items.length === 1
      && autoResult.items[0].quote === "自动读取的划线"
      && autoResult.items[0].insight === "自动笔记"
      && autoResult.items[0].sourceId === "apple:annotation:U-AUTO"
  );
  check("自动读取校验清单标注只读临时副本", autoResult.checks.some((c) => c.status === "ok" && c.title.includes("已自动读取 Apple Books 数据")));
  check(
    "自动读取成功文案不含旧「不申请 FDA / 不访问系统原目录」口径",
    autoResult.checks.every((c) => !/FDA|不申请|不访问系统原目录|不触碰原库/.test(`${c.title} ${c.desc}`))
  );
  check(
    "自动读取复制 .sqlite 与 -wal/-shm 到系统临时目录",
    autoFake.state.copied.some((c) => c.to === "/tmp/fake-temp/zhaizhai-apple-auto-abc123/AEAnnotation_v1.sqlite")
      && autoFake.state.copied.some((c) => c.to.endsWith("/AEAnnotation_v1.sqlite-wal"))
      && autoFake.state.copied.some((c) => c.to.endsWith("/AEAnnotation_v1.sqlite-shm"))
      && autoFake.state.copied.some((c) => c.to.endsWith("/BKLibrary-1.sqlite-wal"))
  );
  check("自动读取原库路径未被写入", autoFake.state.copied.every((c) => !c.to.startsWith(fixture.root)));
  check(
    "自动读取使用系统临时目录前缀并在结束后清理",
    autoFake.state.mkdtempPrefixes[0] === "/tmp/fake-temp/zhaizhai-apple-auto-"
      && autoFake.state.removed.includes("/tmp/fake-temp/zhaizhai-apple-auto-abc123")
      && ![...autoFake.files.keys()].some((p) => p.startsWith("/tmp/fake-temp/zhaizhai-apple-auto-abc123/"))
  );
  check("自动读取临时副本含 -wal 校验提示", autoResult.checks.some((c) => c.title.includes("标注库副本校验") && c.desc.includes("-wal")));

  // Books 运行中：成功时给 warn 提示；quick_check 失败时明确提示退出 Books 后重试
  const runningFake = createFakeAppleFs({ files: fixture.files, tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-run" });
  const runningEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: runningFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => true
  });
  await runningEnv.service.init();
  const runningResult = await runningEnv.service.loadAppleAuto();
  check(
    "Books 运行中且读取成功：给出退出建议且临时副本已清理",
    runningResult.validationError === null
      && runningResult.checks.some((c) => c.status === "warn" && c.title.includes("检测到 Apple Books 正在运行"))
      && runningFake.state.removed.includes("/tmp/fake-temp/zhaizhai-apple-auto-run")
  );

  const lockedFake = createFakeAppleFs({ files: fixture.files, tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-locked" });
  const lockedEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader({
      quickCheck: (dbPath) => dbPath.includes("AEAnnotation") ? "*** in database main *** malformed" : "ok"
    }),
    appleAccessFs: lockedFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => true
  });
  await lockedEnv.service.init();
  const lockedResult = await lockedEnv.service.loadAppleAuto();
  check(
    "Books 运行中且 quick_check 失败：提示退出 Books 后重试并标记 books-running",
    lockedResult.appleAccessError === "books-running"
      && lockedResult.validationError?.includes("检测到 Apple Books 仍在运行") === true
      && lockedResult.validationError?.includes("退出 Apple Books 后重试") === true
      && lockedResult.checks.some((c) => c.title.includes("检测到 Apple Books 正在运行"))
      && lockedFake.state.removed.includes("/tmp/fake-temp/zhaizhai-apple-auto-locked")
  );

  // 权限被拒：EACCES / sqlite unable to open → 权限未授予，不误报缺失/损坏
  const permissionFake = createFakeAppleFs({
    dirErrors: {
      [fixture.annotationDir]: Object.assign(new Error("EACCES: permission denied, scandir"), { code: "EACCES" })
    }
  });
  const permissionEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: permissionFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await permissionEnv.service.init();
  const permissionResult = await permissionEnv.service.loadAppleAuto();
  check(
    "权限错误 EACCES 识别为权限未授予（不误报缺失/损坏）",
    permissionResult.appleAccessError === "permission"
      && permissionResult.validationError?.includes("权限未授予") === true
      && !permissionResult.validationError?.includes("未找到 Apple Books 数据")
      && permissionResult.checks.some((c) => c.title.includes("权限未授予"))
      && permissionFake.state.mkdtempPrefixes.length === 0
  );
  // 数据缺失：ENOENT → 未找到 Apple Books 数据（与权限错误区分）
  const missingFake = createFakeAppleFs();
  const missingEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: missingFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await missingEnv.service.init();
  const missingResult = await missingEnv.service.loadAppleAuto();
  check(
    "数据缺失 ENOENT 识别为未找到 Apple Books 数据（非权限错误）",
    missingResult.appleAccessError === "missing"
      && missingResult.validationError?.includes("未找到 Apple Books 数据") === true
      && !missingResult.validationError?.includes("权限未授予")
      && missingResult.checks.some((c) => c.title === "未找到 Apple Books 数据")
  );
  // sqlite unable to open database file → 权限未授予，清理临时副本
  const unableFake = createFakeAppleFs({ files: fixture.files, tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-unable" });
  const unableEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader({
      quickCheck: () => {
        throw new Error("Error: unable to open database file");
      }
    }),
    appleAccessFs: unableFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await unableEnv.service.init();
  const unableResult = await unableEnv.service.loadAppleAuto();
  check(
    "sqlite unable to open 识别为权限未授予并清理临时副本",
    unableResult.appleAccessError === "permission"
      && unableResult.validationError?.includes("权限未授予") === true
      && unableFake.state.removed.includes("/tmp/fake-temp/zhaizhai-apple-auto-unable")
  );
  const unableStringFake = createFakeAppleFs({ files: fixture.files, tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-unable-str" });
  const unableStringEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader({
      quickCheck: (dbPath) => dbPath.includes("AEAnnotation") ? "unable to open database file" : "ok"
    }),
    appleAccessFs: unableStringFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await unableStringEnv.service.init();
  const unableStringResult = await unableStringEnv.service.loadAppleAuto();
  check(
    "sqlite quick_check 返回 unable to open database file 也识别为权限未授予",
    unableStringResult.appleAccessError === "permission"
      && unableStringResult.validationError?.includes("权限未授予") === true
      && unableStringFake.state.removed.includes("/tmp/fake-temp/zhaizhai-apple-auto-unable-str")
  );
  // 复制源文件权限被拒时也走权限分类并清理
  const copyPermissionFake = createFakeAppleFs({
    files: fixture.files,
    copyErrors: {
      [`${fixture.annotationDir}/AEAnnotation_v1.sqlite`]: Object.assign(new Error("EACCES: permission denied, copyfile"), { code: "EACCES" })
    },
    tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-copy-perm"
  });
  const copyPermissionEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: copyPermissionFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await copyPermissionEnv.service.init();
  const copyPermissionResult = await copyPermissionEnv.service.loadAppleAuto();
  check(
    "自动复制阶段 EACCES 同样识别为权限未授予并清理临时目录",
    copyPermissionResult.appleAccessError === "permission"
      && copyPermissionResult.validationError?.includes("权限未授予") === true
      && copyPermissionFake.state.removed.includes("/tmp/fake-temp/zhaizhai-apple-auto-copy-perm")
  );

  // /tmp 手动副本读取（默认目录发现/校验可注入）
  const tmpFake = createFakeAppleFs({
    files: {
      "/tmp/zhaizhai-apple-books/AEAnnotation_v1.sqlite": "copy-ann",
      "/tmp/zhaizhai-apple-books/AEAnnotation_v1.sqlite-wal": "copy-ann-wal",
      "/tmp/zhaizhai-apple-books/BKLibrary-1.sqlite": "copy-lib"
    },
    tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-tmp"
  });
  const tmpEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: tmpFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await tmpEnv.service.init();
  const tmpResult = await tmpEnv.service.loadAppleTmpCopy();
  check(
    "读取 /tmp 中的数据库副本成功并复用只读校验",
    tmpResult.validationError === null
      && tmpResult.items.length === 1
      && tmpResult.items[0].quote === "自动读取的划线"
      && tmpResult.checks.some((c) => c.title.includes("已读取 /tmp 中的手动副本"))
  );
  check(
    "读取 /tmp 副本复制含 -wal 且仅清理临时副本（不删 /tmp 原副本）",
    tmpFake.state.copied.some((c) => c.to.endsWith("/AEAnnotation_v1.sqlite-wal"))
      && tmpFake.state.removed.includes("/tmp/fake-temp/zhaizhai-apple-auto-tmp")
      && tmpFake.files.has("/tmp/zhaizhai-apple-books/AEAnnotation_v1.sqlite")
  );
  const tmpMissingEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: createFakeAppleFs().fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await tmpMissingEnv.service.init();
  const tmpMissingResult = await tmpMissingEnv.service.loadAppleTmpCopy();
  check(
    "缺失 /tmp 副本时明确提示目录路径并标记 missing",
    tmpMissingResult.appleAccessError === "missing"
      && tmpMissingResult.validationError?.includes("/tmp/zhaizhai-apple-books/") === true
      && tmpMissingResult.checks.some((c) => c.title === "未找到 /tmp 中的数据库副本")
  );
  const tmpIncompleteEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: createFakeAppleFs({
      files: { "/tmp/zhaizhai-apple-books/AEAnnotation_v1.sqlite": "copy-ann" },
      tempDir: "/tmp/fake-temp/zhaizhai-apple-auto-incomplete"
    }).fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await tmpIncompleteEnv.service.init();
  const tmpIncompleteResult = await tmpIncompleteEnv.service.loadAppleTmpCopy();
  check(
    "/tmp 副本缺 BKLibrary 时明确提示缺失项",
    tmpIncompleteResult.appleAccessError === "missing"
      && tmpIncompleteResult.validationError?.includes("BKLibrary") === true
      && tmpIncompleteResult.checks.some((c) => c.desc.includes("BKLibrary"))
  );

  // 状态检测：权限/缺失/Books 运行中/默认 /tmp 副本快捷读取均注入可测
  const statusFake = createFakeAppleFs({
    files: {
      ...fixture.files,
      "/tmp/zhaizhai-apple-books/AEAnnotation_v1.sqlite": "copy-ann",
      "/tmp/zhaizhai-apple-books/BKLibrary-1.sqlite": "copy-lib"
    }
  });
  const statusEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: statusFake.fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => true
  });
  await statusEnv.service.init();
  const status = await statusEnv.service.inspectAppleAccessStatus();
  check(
    "状态检测：可读原库 + Books 运行中 + /tmp 副本就绪（注入检测）",
    status.supported
      && status.booksRunning === true
      && status.sourceStatus === "ok"
      && status.sourceDetail.includes("AEAnnotation_v1.sqlite")
      && status.sourceDetail.includes("-wal")
      && status.tmpCopyDir === APPLE_TMP_COPY_DIR
      && status.tmpCopyReady === true
      && status.tmpCopyDetail.includes("已发现")
  );
  const statusPermissionEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: createFakeAppleFs({
      dirErrors: {
        [fixture.annotationDir]: Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" })
      }
    }).fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await statusPermissionEnv.service.init();
  const statusPermission = await statusPermissionEnv.service.inspectAppleAccessStatus();
  check("状态检测：权限未授予状态可区分", statusPermission.sourceStatus === "permission" && statusPermission.sourceDetail.includes("权限未授予") && statusPermission.tmpCopyReady === false);
  const statusMissingEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: createFakeAppleFs().fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    isAppleBooksRunning: async () => false
  });
  await statusMissingEnv.service.init();
  const statusMissing = await statusMissingEnv.service.inspectAppleAccessStatus();
  check("状态检测：未找到数据状态可区分且 /tmp 提示未发现", statusMissing.sourceStatus === "missing" && statusMissing.booksRunning === false && statusMissing.tmpCopyReady === false && statusMissing.tmpCopyDetail.includes("未在"));

  // 打开系统设置：优先 Electron，失败回退 open 命令/系统设置 App；全部失败可读错误
  const openCalls: string[][] = [];
  await openApplePrivacySettings({
    openExternal: async () => false,
    runOpen: async (args) => {
      openCalls.push(args);
      if (openCalls.length === 1) throw new Error("open url failed");
    }
  });
  check(
    "打开系统设置：Electron 失败后回退 open 命令并尝试隐私页",
    openCalls.length === 2
      && openCalls[0][0] === APPLE_PRIVACY_SETTINGS_URL
      && openCalls[1][0] === "x-apple.systempreferences:com.apple.preference.security"
  );
  let electronOpenedUrl = "";
  await openApplePrivacySettings({
    openExternal: async (url) => {
      electronOpenedUrl = url;
      return true;
    },
    runOpen: async () => {
      throw new Error("should not be called");
    }
  });
  check("打开系统设置：优先 Electron shell.openExternal", electronOpenedUrl === APPLE_PRIVACY_SETTINGS_URL);
  let openError = "";
  try {
    await openApplePrivacySettings({
      openExternal: async () => false,
      runOpen: async () => {
        throw new Error("open failed");
      }
    });
  } catch (error) {
    openError = error instanceof Error ? error.message : String(error);
  }
  check("打开系统设置全部失败时给出可读错误与手动指引", openError.includes("无法打开系统设置") && openError.includes("完全磁盘访问权限"));
  let settingsOpened = 0;
  const settingsEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: createFakeAppleFs().fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    openAppleSettings: async () => {
      settingsOpened += 1;
    }
  });
  await settingsEnv.service.init();
  await settingsEnv.service.openApplePrivacySettings();
  check("服务层打开系统设置调用注入实现", settingsOpened === 1);

  // 非 macOS / 移动端安全禁用
  const nonMacEnv = makeEnv({}, {}, {
    reader: createFakeAppleReader(),
    appleAccessFs: createFakeAppleFs().fs,
    appleDocumentsRoot: fixture.root,
    appleTempRoot: "/tmp/fake-temp",
    platform: { isMacOS: false, isDesktop: true }
  });
  await nonMacEnv.service.init();
  const nonMacStatus = await nonMacEnv.service.inspectAppleAccessStatus();
  const nonMacAuto = await nonMacEnv.service.loadAppleAuto();
  const nonMacTmp = await nonMacEnv.service.loadAppleTmpCopy();
  let nonMacOpenError = "";
  try {
    await nonMacEnv.service.openApplePrivacySettings();
  } catch (error) {
    nonMacOpenError = error instanceof Error ? error.message : String(error);
  }
  check(
    "非 macOS 平台禁用自动读取 / /tmp 读取 / 状态检测 / 打开系统设置",
    nonMacStatus.supported === false
      && nonMacAuto.validationError?.includes("macOS") === true
      && nonMacTmp.validationError?.includes("macOS") === true
      && nonMacOpenError.includes("macOS")
  );
}

/* =====================================================================
   6. Apple Books 端到端（真实 sqlite3 临时小库）
   ===================================================================== */
console.log("Apple Books：真实 sqlite3 临时库校验 / 过滤 / 导入");
const SQLITE = "/usr/bin/sqlite3";
const sqliteAvailable = existsSync(SQLITE);
if (!sqliteAvailable) {
  console.log("  skip  /usr/bin/sqlite3 不可用，跳过 Apple Books SQLite 实际读取测试");
} else {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "zhaizhai-test-apple-"));
  try {
    const cocoa = (iso: string) => Date.parse(iso) / 1000 - 978307200;
    const date1Iso = "2024-01-02T03:04:05.000Z";
    const date2Iso = "2024-01-03T04:05:06.000Z";
    const date3Iso = "2024-01-04T05:06:07.000Z";
    const date4Iso = "2024-01-05T06:07:08.000Z";

    const annotationDb = path.join(tmpDir, "AEAnnotation_v10312011_1727_local.sqlite");
    const libraryDb = path.join(tmpDir, "BKLibrary-1-091020131601.sqlite");
    const schemaAnn = `CREATE TABLE ZAEANNOTATION (
      Z_PK INTEGER PRIMARY KEY,
      ZANNOTATIONUUID TEXT,
      ZANNOTATIONTYPE INTEGER,
      ZANNOTATIONASSETID TEXT,
      ZANNOTATIONSELECTEDTEXT TEXT,
      ZANNOTATIONREPRESENTATIVETEXT TEXT,
      ZANNOTATIONNOTE TEXT,
      ZANNOTATIONCREATIONDATE REAL,
      ZANNOTATIONDELETED INTEGER,
      ZANNOTATIONLOCATION TEXT
    );`;
    const schemaLib = `CREATE TABLE ZBKLIBRARYASSET (
      ZASSETID TEXT PRIMARY KEY,
      ZTITLE TEXT,
      ZAUTHOR TEXT,
      ZCONTENTTYPE INTEGER,
      ZSTATE INTEGER,
      ZPATH TEXT
    );`;
    const rows = [
      `INSERT INTO ZBKLIBRARYASSET VALUES ('A-NAVAL','纳瓦尔宝典：财富与幸福指南','埃里克·乔根森',1,3,'/x.epub');`,
      `INSERT INTO ZBKLIBRARYASSET VALUES ('A-CLOUD','云端之书','作者',1,5,'');`,
      `INSERT INTO ZBKLIBRARYASSET VALUES ('A-PDF','某 PDF','作者',3,3,'/x.pdf');`,
      `INSERT INTO ZAEANNOTATION VALUES (1,'U-1',2,'A-NAVAL','Apple 第一条划线','','Apple 笔记',${cocoa(date1Iso)},0,'epubcfi(/6/2)');`,
      `INSERT INTO ZAEANNOTATION VALUES (2,'U-2',2,'A-NAVAL','','回退文本','',${cocoa(date1Iso)},0,'epubcfi(/6/3)');`,
      `INSERT INTO ZAEANNOTATION VALUES (9,NULL,2,'A-NAVAL','PK 回退条目','','',${cocoa(date2Iso)},0,'epubcfi(/6/4)');`,
      `INSERT INTO ZAEANNOTATION VALUES (10,'U-10',2,'A-CLOUD','云端划线','','',${cocoa(date3Iso)},0,'epubcfi(/6/5)');`,
      `INSERT INTO ZAEANNOTATION VALUES (11,'U-11',2,'A-MISSING','孤儿划线','','',${cocoa(date4Iso)},0,'epubcfi(/6/6)');`,
      `INSERT INTO ZAEANNOTATION VALUES (3,'U-3',1,'A-NAVAL','书签','','',${cocoa(date1Iso)},0,'');`,
      `INSERT INTO ZAEANNOTATION VALUES (4,'U-4',3,'A-NAVAL','','','',${cocoa(date1Iso)},0,'epubcfi(/6/7)');`,
      `INSERT INTO ZAEANNOTATION VALUES (5,'U-5',2,'A-PDF','PDF高亮','','',${cocoa(date1Iso)},0,'');`,
      `INSERT INTO ZAEANNOTATION VALUES (6,'U-6',2,'A-NAVAL','已删除划线','','',${cocoa(date1Iso)},1,'');`
    ];
    execFileSync(SQLITE, [annotationDb], { input: `${schemaAnn}\n${rows.filter((row) => row.startsWith("INSERT INTO ZAEANNOTATION")).join("\n")}` });
    execFileSync(SQLITE, [libraryDb], { input: `${schemaLib}\n${rows.filter((row) => row.startsWith("INSERT INTO ZBKLIBRARYASSET")).join("\n")}` });

    // 真实 SystemSqliteReader 直接校验固定 SQL / quick_check / table_info
    const reader = new SystemSqliteReader();
    eq("系统 sqlite3 PRAGMA quick_check = ok", await reader.quickCheck(annotationDb), "ok");
    const annCols = await reader.tableColumns(annotationDb, "ZAEANNOTATION");
    check("系统 sqlite3 table_info 读取必需列", annCols.includes("Z_PK") && annCols.includes("ZANNOTATIONUUID") && annCols.includes("ZANNOTATIONSELECTEDTEXT"));
    const libCols = await reader.tableColumns(libraryDb, "ZBKLIBRARYASSET");
    check("系统 sqlite3 读取书目库列", libCols.includes("ZASSETID") && libCols.includes("ZTITLE"));
    const annRows = await reader.queryRows(annotationDb, buildAppleAnnotationQuery(annCols));
    const libRows = await reader.queryRows(libraryDb, buildAppleLibraryQuery(libCols));
    eq("固定 SQL 读取标注行数", annRows.length, 9);
    eq("固定 SQL 读取书目行数", libRows.length, 3);
    check("固定 SQL 别名返回（pk/uuid/selected_text）", annRows[0].pk === 1 && annRows[0].uuid === "U-1" && annRows[0].selected_text === "Apple 第一条划线");

    // stageAppleBooksCopy 复制到临时目录（不触碰原副本）
    const staged = await stageAppleBooksCopy([
      { name: path.basename(annotationDb), path: annotationDb },
      { name: path.basename(libraryDb), path: libraryDb }
    ]);
    check("副本复制到系统临时目录（非原路径）", staged.annotationPath !== annotationDb && existsSync(staged.annotationPath));
    await staged.cleanup();
    check("临时副本读取后清理", !existsSync(staged.dir));

    // 通过 ImportService 读取校验
    const env = makeEnv({
      "Books/《纳瓦尔宝典》.md": bookNote({ name: "纳瓦尔宝典", key: "NAVALKEY", author: "埃里克·乔根森" }),
      "Books/《云端之书》.md": bookNote({ name: "云端之书", key: "CLOUDKEY", author: "作者" })
    });
    await env.service.init();
    const selected = [
      { name: path.basename(annotationDb), path: annotationDb },
      { name: path.basename(libraryDb), path: libraryDb }
    ];
    const appleParse = await env.service.loadAppleSelection(selected);
    check("Apple 副本校验通过（无阻断错误）", appleParse.validationError === null, appleParse.validationError ?? "");
    check("Apple 校验清单含 quick_check / 结构兼容 / 范围说明", appleParse.checks.some((c) => c.title.includes("标注库副本校验") && c.desc.includes("ok")) && appleParse.checks.some((c) => c.title.includes("必需数据表与列结构兼容")) && appleParse.checks.some((c) => c.title.includes("范围与完整性说明")));
    check(
      "回归：真实列名 ZANNOTATIONREPRESENTATIVETEXT 校验通过且 selectedText 为空回退 representativeText 读取正常",
      appleParse.validationError === null
        && appleParse.checks.some((c) => c.title.includes("必需数据表与列结构兼容"))
        && appleParse.items.find((item) => item.sourceId === "apple:annotation:U-2")?.quote === "回退文本"
    );
    check("Apple 校验含缺少 -wal 提示", appleParse.checks.some((c) => c.status === "warn" && c.title.includes("-wal")));
    eq("Apple 有效标注 5 条（含回退/PK/云端/孤儿）", appleParse.items.length, 5);
    check("Apple 跳过 PDF/书签/阅读位置/已删除计数", appleParse.summary.skippedByCategory.pdf === 1 && appleParse.summary.skippedByCategory.bookmark === 1 && appleParse.summary.skippedByCategory["reading-position"] === 1 && appleParse.summary.skippedByCategory.deleted === 1);
    check("Apple 稳定 ID 与 PK 回退不稳定标记", appleParse.items.find((item) => item.sourceId === "apple:annotation:U-1") !== undefined && appleParse.items.find((item) => item.sourceId === "apple:annotation:pk:9")?.unstableId === true);
    check("Apple CFI 仅存账本 extra.cfi", appleParse.items.find((item) => item.sourceId === "apple:annotation:U-1")?.extra.cfi === "epubcfi(/6/2)");

    const applePreview = await env.service.prepareImport(appleParse);
    const appleGroupsByTitle = new Map(applePreview.groups.map((group) => [group.sourceTitle, group]));
    check("Apple 带副标题《纳瓦尔宝典》回归：唯一命中现有书", appleGroupsByTitle.get("纳瓦尔宝典：财富与幸福指南")?.action === "existing" && appleGroupsByTitle.get("纳瓦尔宝典：财富与幸福指南")?.targetBookKey === "NAVALKEY");
    check("Apple 云端之书匹配现有书", appleGroupsByTitle.get("云端之书")?.action === "existing");
    check("Apple 孤儿书目进入需要确认且不建 Unknown", applePreview.groups.find((group) => group.isOrphan)?.action === "pending");
    eq("Apple 待确认书目为 1（孤儿）", applePreview.summary.pendingBooks, 1);
    const appleResolvedGroups = applePreview.groups.map((group) =>
      group.isOrphan ? { ...group, action: "skip" as const, targetBookKey: "" } : group
    );
    const appleResolvedPreview = env.service.buildPreviewWithGroups(appleParse, appleResolvedGroups);
    check(
      "Apple 孤儿确认跳过后待确认归零且 5 桶正确",
      appleResolvedPreview.summary.pendingBooks === 0
        && appleResolvedPreview.summary.newCount === 4
        && appleResolvedPreview.summary.skippedCount === 5
    );
    const appleExec = await env.service.executeImport({ parseResult: appleParse, groups: appleResolvedGroups });
    eq("Apple 执行：新增 4 张卡片、无新书、无失败", [appleExec.createdCount, appleExec.createdBooksCount, appleExec.failedItems.length], [4, 0, 0]);
    eq("Apple 卡片落盘数量", countFiles(env, "读书卡片/"), 4);
    const u1Card = excerptList(env).find((excerpt) => excerpt.quote === "Apple 第一条划线")!;
    const u1Content = env.app.vault.contents.get(u1Card.path) ?? "";
    check("Apple 卡片 quote/insight 写入（note 进 insight）", u1Content.includes("quote: Apple 第一条划线") && u1Content.includes("insight: Apple 笔记"));
    check("Apple 卡片 chapter/page 留空且无 CFI 字段", u1Content.includes("chapter:\n") && u1Content.includes("page:\n") && !u1Content.includes("epubcfi"));
    check("Apple 卡片 created 使用 Cocoa 时间本地时区", u1Content.includes(`created: ${formatAppleCreated(date1Iso)}`));
    const u1Name = `文章摘要_${formatFilenameTimestampLocal(new Date(date1Iso))}.md`;
    const u2Name = `文章摘要_${formatFilenameTimestampLocal(new Date(date1Iso))}-1.md`;
    check("Apple 同秒时间冲突生成 -1 后缀且不跳过", Boolean(env.app.vault.getAbstractFileByPath(`读书卡片/${u1Name}`)) && Boolean(env.app.vault.getAbstractFileByPath(`读书卡片/${u2Name}`)), `${u1Name} / ${u2Name}`);
    const fallbackCard = excerptList(env).find((excerpt) => excerpt.quote === "回退文本");
    check("Apple representativeText 回退写入 quote", Boolean(fallbackCard));
    const ledgerApple = env.service.getLedgerState();
    check("Apple 账本 active 记录 CFI/日期与不稳定标记", ledgerApple.items["apple:annotation:U-1"]?.extra?.cfi === "epubcfi(/6/2)" && ledgerApple.items["apple:annotation:pk:9"]?.unstableId === true && ledgerApple.items["apple:annotation:pk:9"]?.sourceDate === formatAppleCreated(date2Iso));
    check("Apple 孤儿条目未进入账本 active", !Object.keys(ledgerApple.items).some((key) => key === "apple:annotation:U-11"));
    const appleRepeat = await env.service.prepareImport(appleParse);
    check("Apple 重复导入：孤儿仍进入需要确认且不记忆跳过", appleRepeat.summary.pendingBooks === 1 && appleRepeat.groups.find((group) => group.isOrphan)?.rememberSkip === false);
    const appleRepeatResolved = env.service.buildPreviewWithGroups(
      appleParse,
      appleRepeat.groups.map((group) =>
        group.isOrphan ? { ...group, action: "skip" as const, targetBookKey: "" } : group
      )
    );
    eq(
      "Apple 重复导入：孤儿确认跳过后全部已导入跳过、无新增",
      [appleRepeatResolved.summary.newCount, appleRepeatResolved.summary.importedCount, appleRepeatResolved.summary.ignoredCount],
      [0, 4, 0]
    );

    // 损坏数据库 / 缺少 BKLibrary / 缺少必需列 / 原库路径 / 非 macOS 阻断
    const corruptAnn = path.join(tmpDir, "AEAnnotation_corrupt.sqlite");
    writeFileSync(corruptAnn, "not a sqlite database");
    let corruptCheckFailed = false;
    try {
      await reader.quickCheck(corruptAnn);
    } catch {
      corruptCheckFailed = true;
    }
    check("损坏 SQLite 文件 quick_check 失败抛出错误", corruptCheckFailed);
    const corruptResult = await env.service.loadAppleSelection([
      { name: "AEAnnotation_corrupt.sqlite", path: corruptAnn },
      { name: path.basename(libraryDb), path: libraryDb }
    ]);
    check("损坏副本阻断并给出排查提示", corruptResult.validationError !== null && corruptResult.checks.some((check) => check.status === "error"));

    const missingLibResult = await env.service.loadAppleSelection([
      { name: path.basename(annotationDb), path: annotationDb }
    ]);
    check("缺少 BKLibrary 阻断并提示复制完整副本", missingLibResult.validationError !== null && missingLibResult.validationError!.includes("BKLibrary"));

    const badSchemaDb = path.join(tmpDir, "AEAnnotation_bad_schema.sqlite");
    execFileSync(SQLITE, [badSchemaDb], { input: "CREATE TABLE ZAEANNOTATION (Z_PK INTEGER PRIMARY KEY, ZANNOTATIONTYPE INTEGER);" });
    const badSchemaResult = await env.service.loadAppleSelection([
      { name: "AEAnnotation_bad_schema.sqlite", path: badSchemaDb },
      { name: path.basename(libraryDb), path: libraryDb }
    ]);
    check("缺少必需列阻断并给出结构不兼容错误（含真实列名 ZANNOTATIONREPRESENTATIVETEXT）", badSchemaResult.validationError !== null && badSchemaResult.validationError!.includes("结构不兼容") && badSchemaResult.validationError!.includes("ZANNOTATIONREPRESENTATIVETEXT") && badSchemaResult.checks.some((check) => check.status === "error" && check.desc.includes("ZAEANNOTATION")));

    const originalPathResult = await env.service.loadAppleSelection([
      { name: "AEAnnotation_x.sqlite", path: "/Users/test/Library/Containers/com.apple.iBooksX/Data/Documents/AEAnnotation/AEAnnotation_x.sqlite" },
      { name: "BKLibrary_x.sqlite", path: "/Users/test/Library/Containers/com.apple.iBooksX/Data/Documents/BKLibrary/BKLibrary_x.sqlite" }
    ]);
    check("禁止直接选择 Apple Books 系统原库路径", originalPathResult.validationError !== null && originalPathResult.validationError!.includes("系统原库"));
    const nonMacService = new ImportService(
      env.app as unknown as ConstructorParameters<typeof ImportService>[0],
      () => env.settings,
      env.books,
      env.excerpts,
      { pluginId: "zhaizhai", now: () => FIXED_NOW, platform: { isMacOS: false, isDesktop: true } }
    );
    await nonMacService.init();
    check("非 macOS 平台禁用 Apple 导入", !nonMacService.isAppleImportSupported());
    const nonMacResult = await nonMacService.loadAppleSelection(selected);
    check("非 macOS 平台调用 Apple 导入被阻断并说明", nonMacResult.validationError !== null && nonMacResult.validationError!.includes("macOS"));

    // 读取失败路径（缺表）
    const missingTableDb = path.join(tmpDir, "BKLibrary_no_table.sqlite");
    execFileSync(SQLITE, [missingTableDb], { input: "CREATE TABLE OTHER (id INTEGER);" });
    const directMissingTable = await readAppleBooksCopy({
      annotationPath: annotationDb,
      libraryPath: missingTableDb,
      annotationName: "AEAnnotation.sqlite",
      libraryName: "BKLibrary_no_table.sqlite",
      hasAnnotationWal: false,
      hasLibraryWal: false,
      reader,
      now: FIXED_NOW
    });
    check("缺表副本只读校验阻断", directMissingTable.validationError !== null && directMissingTable.checks.some((check) => check.status === "error" && check.desc.includes("ZBKLIBRARYASSET")));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/* =====================================================================
   7. ExcerptService 导入建卡复用（includeThinkingCallouts 关闭 + 同秒后缀）
   ===================================================================== */
console.log("ExcerptService 导入建卡：设置复用 / 同秒后缀 / 不覆盖");
{
  const env = makeEnv({
    "Books/《设置之书》.md": bookNote({ name: "设置之书", key: "SETKEY", author: "设置作者" })
  }, { includeThinkingCallouts: false });
  const sourceDate = new Date(2024, 6, 8, 12, 0, 0);
  const first = await env.excerpts.createImportedExcerpt({
    bookKey: "SETKEY",
    bookBasename: "《设置之书》",
    quote: "设置关闭思考卡",
    insight: "",
    created: sourceDate
  });
  const second = await env.excerpts.createImportedExcerpt({
    bookKey: "SETKEY",
    bookBasename: "《设置之书》",
    quote: "同秒第二张",
    insight: "",
    created: sourceDate
  });
  eq("同秒创建自动追加 -1 后缀", [first.path, second.path], [
    "读书卡片/文章摘要_2024-07-08-12-00-00.md",
    "读书卡片/文章摘要_2024-07-08-12-00-00-1.md"
  ]);
  const content = env.app.vault.contents.get(first.path) ?? "";
  check("includeThinkingCallouts=false 时不写思考卡骨架", !content.includes("## 思考卡片"));
  check("导入卡片 book 字段为 wikilink 且 created 本地日期", content.includes('book: "[[《设置之书》]]"') && content.includes("created: 2024/07/08"));
  const third = await env.excerpts.createImportedExcerpt({
    bookKey: "SETKEY",
    bookBasename: "《设置之书》",
    quote: "同秒第三张",
    insight: "",
    created: sourceDate
  });
  eq("第三个同秒文件追加 -2 后缀", third.path, "读书卡片/文章摘要_2024-07-08-12-00-00-2.md");
}

/* =====================================================================
   辅助
   ===================================================================== */
function formatAppleCreated(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => value.toString().padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

function appleDocsFixture(): {
  root: string;
  annotationDir: string;
  libraryDir: string;
  files: Record<string, string>;
} {
  const root = "/Users/test/Library/Containers/com.apple.iBooksX/Data/Documents";
  const annotationDir = `${root}/AEAnnotation`;
  const libraryDir = `${root}/BKLibrary`;
  return {
    root,
    annotationDir,
    libraryDir,
    files: {
      [`${annotationDir}/AEAnnotation_v1.sqlite`]: "ann-main",
      [`${annotationDir}/AEAnnotation_v1.sqlite-wal`]: "ann-wal",
      [`${annotationDir}/AEAnnotation_v1.sqlite-shm`]: "ann-shm",
      [`${libraryDir}/BKLibrary-1.sqlite`]: "lib-main",
      [`${libraryDir}/BKLibrary-1.sqlite-wal`]: "lib-wal"
    }
  };
}

function createFakeAppleFs(options: {
  files?: Record<string, string>;
  dirs?: string[];
  dirErrors?: Record<string, NodeJS.ErrnoException>;
  copyErrors?: Record<string, NodeJS.ErrnoException>;
  tempDir?: string;
} = {}): {
  fs: AppleAccessFs;
  state: {
    copied: { from: string; to: string }[];
    removed: string[];
    mkdtempPrefixes: string[];
    mkdirCalls: string[];
    tempDirs: string[];
  };
  files: Map<string, string>;
  dirs: Set<string>;
} {
  const normalize = (value: string): string => value.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/g, "");
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const addDir = (dir: string): void => {
    let current = normalize(dir);
    while (current && current !== "/") {
      dirs.add(current);
      const index = current.lastIndexOf("/");
      current = index > 0 ? current.slice(0, index) : "";
    }
  };
  const addAncestors = (filePath: string): void => {
    const index = filePath.lastIndexOf("/");
    if (index > 0) addDir(filePath.slice(0, index));
  };
  for (const [filePath, content] of Object.entries(options.files ?? {})) {
    const normalized = normalize(filePath);
    files.set(normalized, content);
    addAncestors(normalized);
  }
  for (const dir of options.dirs ?? []) addDir(dir);
  const dirErrors = new Map(Object.entries(options.dirErrors ?? {}).map(([key, value]) => [normalize(key), value]));
  const copyErrors = new Map(Object.entries(options.copyErrors ?? {}).map(([key, value]) => [normalize(key), value]));
  const state = {
    copied: [] as { from: string; to: string }[],
    removed: [] as string[],
    mkdtempPrefixes: [] as string[],
    mkdirCalls: [] as string[],
    tempDirs: [] as string[]
  };
  const enoent = (target: string): NodeJS.ErrnoException =>
    Object.assign(new Error(`ENOENT: no such file or directory, scandir '${target}'`), { code: "ENOENT" });
  const fs: AppleAccessFs = {
    async readdir(dir) {
      const normalized = normalize(dir);
      const error = dirErrors.get(normalized);
      if (error) throw error;
      if (!dirs.has(normalized)) throw enoent(normalized);
      const children = new Set<string>();
      for (const file of files.keys()) {
        if (!file.startsWith(`${normalized}/`)) continue;
        const rest = file.slice(normalized.length + 1);
        if (rest && !rest.includes("/")) children.add(rest);
      }
      for (const entry of dirs) {
        if (!entry.startsWith(`${normalized}/`)) continue;
        const rest = entry.slice(normalized.length + 1);
        if (rest && !rest.includes("/")) children.add(rest);
      }
      return [...children].sort();
    },
    async access(target) {
      const normalized = normalize(target);
      const error = dirErrors.get(normalized);
      if (error) throw error;
      return files.has(normalized) || dirs.has(normalized);
    },
    async copyFile(source, destination) {
      const from = normalize(source);
      const to = normalize(destination);
      const error = copyErrors.get(from);
      if (error) throw error;
      if (!files.has(from)) throw enoent(from);
      state.copied.push({ from, to });
      files.set(to, files.get(from) ?? "");
      addAncestors(to);
    },
    async mkdir(dir) {
      const normalized = normalize(dir);
      state.mkdirCalls.push(normalized);
      addDir(normalized);
    },
    async mkdtemp(prefix) {
      const normalized = normalize(prefix);
      state.mkdtempPrefixes.push(normalized);
      const created = options.tempDir ? normalize(options.tempDir) : `${normalized}abc123`;
      state.tempDirs.push(created);
      addDir(created);
      return created;
    },
    async rm(target) {
      const normalized = normalize(target);
      state.removed.push(normalized);
      for (const key of [...files.keys()]) {
        if (key === normalized || key.startsWith(`${normalized}/`)) files.delete(key);
      }
      for (const entry of [...dirs]) {
        if (entry === normalized || entry.startsWith(`${normalized}/`)) dirs.delete(entry);
      }
    }
  };
  return { fs, state, files, dirs };
}

function createFakeAppleReader(options: {
  quickCheck?: (dbPath: string) => Promise<string> | string;
  annotationRows?: Record<string, unknown>[];
  libraryRows?: Record<string, unknown>[];
} = {}): AppleBooksSqliteReader {
  const annotationColumns = [
    "Z_PK",
    "ZANNOTATIONTYPE",
    "ZANNOTATIONASSETID",
    "ZANNOTATIONSELECTEDTEXT",
    "ZANNOTATIONREPRESENTATIVETEXT",
    "ZANNOTATIONNOTE",
    "ZANNOTATIONCREATIONDATE",
    "ZANNOTATIONDELETED",
    "ZANNOTATIONUUID",
    "ZANNOTATIONLOCATION"
  ];
  const libraryColumns = ["ZASSETID", "ZTITLE", "ZAUTHOR", "ZCONTENTTYPE", "ZSTATE", "ZPATH"];
  const cocoaSeconds = Date.parse("2024-01-02T03:04:05.000Z") / 1000 - 978307200;
  const annotationRows = options.annotationRows ?? [
    {
      pk: 1,
      uuid: "U-AUTO",
      type: 2,
      asset_id: "A-AUTO",
      selected_text: "自动读取的划线",
      representative_text: "",
      note: "自动笔记",
      creation_date: cocoaSeconds,
      deleted: 0,
      location: "epubcfi(/6/2)"
    }
  ];
  const libraryRows = options.libraryRows ?? [
    {
      asset_id: "A-AUTO",
      title: "自动读取之书",
      author: "自动作者",
      content_type: 1,
      state: 3,
      path: "/auto.epub"
    }
  ];
  return {
    async quickCheck(dbPath) {
      if (options.quickCheck) return options.quickCheck(dbPath);
      return "ok";
    },
    async tableColumns(_dbPath, table) {
      return table === "ZAEANNOTATION" ? [...annotationColumns] : [...libraryColumns];
    },
    async queryRows(_dbPath, sql) {
      return sql.includes('FROM "ZAEANNOTATION"')
        ? annotationRows.map((row) => ({ ...row }))
        : libraryRows.map((row) => ({ ...row }));
    }
  };
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} import pipeline test(s) failed`);
  process.exit(1);
}
console.log("all import pipeline tests passed");
