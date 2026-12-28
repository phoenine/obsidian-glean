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
import type { TauriViewAccessFs } from "../src/services/tauriview-reader.ts";
import { buildAppleAnnotationQuery, buildAppleLibraryQuery } from "../src/utils/apple-import.ts";
import { formatFilenameTimestampLocal, matchTitleStrength } from "../src/utils/import-normalize.ts";
import { kindleBookId } from "../src/utils/kindle-import.ts";
import {
  describeImportLedgerWork,
  evaluateImportConfirmation,
  evaluateMatchingNextGate
} from "../src/utils/import-preview.ts";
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
    {
      pluginId: "zhaizhai",
      now: () => FIXED_NOW,
      // 测试默认显式注入 macOS 桌面平台，避免依赖宿主 process.platform；
      // 非 macOS / 移动端禁用路径由各场景显式覆盖 platform。
      platform: { isMacOS: true, isDesktop: true },
      ...serviceOptions
    }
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
  check(
    "新书正文写入内置卡片块（复用 BookService）",
    bookContent.includes("## 读书卡片")
      && bookContent.includes("```zhaizhai-book\nsort: random\n```")
      && !bookContent.includes("dataviewjs")
  );

  const importedCard = excerptList(env).find((excerpt) => excerpt.quote === "纳瓦尔摘抄正文")!;
  const cardContent = env.app.vault.contents.get(importedCard.path) ?? "";
  const fieldOrder = ["created:", "book_key:", "quote:", "book:", "insight:", "chapter:", "page:", "tags:", "mood:"].map((field) => cardContent.indexOf(`${field}`));
  check("摘抄 frontmatter 字段顺序符合 KnowledgeOS", fieldOrder.every((index, i) => index >= 0 && (i === 0 || index > fieldOrder[i - 1])), fieldOrder.join(","));
  check("导入卡片零 schema 变更（无来源/CFI 字段）", !/source_id|sourceId|cfi|location|importedAt/i.test(cardContent));
  check("导入卡片 created 使用来源本地时间", cardContent.includes("created: 2024/01/02"));
  check("导入卡片 chapter/page/tags/mood 留空", cardContent.includes("chapter:\n") && cardContent.includes("page:\n") && cardContent.includes("tags:\n") && cardContent.includes("mood:\n"));
  check("导入卡片默认不预写思考卡片空骨架", !cardContent.includes("## 思考卡片") && !cardContent.includes("> [!note] Topic"), cardContent);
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
  const retryBook = bookList(env).find((book) => book.name === "重试新书");
  const retryRow = retry.perBook.find((row) => row.sourceBookId === groups[0].sourceBookId);
  check(
    "重试结果与新建决策一致（isNewBook 真实反映新建且 bookKey 指向新书）",
    retryRow?.isNewBook === true && retryRow?.bookKey === retryBook?.bookKey
  );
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
   7. ExcerptService 导入建卡（默认不预写思考卡片 + 同秒后缀）
   ===================================================================== */
console.log("ExcerptService 导入建卡：设置复用 / 同秒后缀 / 不覆盖");
{
  const env = makeEnv({
    "Books/《设置之书》.md": bookNote({ name: "设置之书", key: "SETKEY", author: "设置作者" })
  });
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
  check("导入摘抄默认不写思考卡片空骨架", !content.includes("## 思考卡片") && !content.includes("> [!note] Topic"), content);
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

/* =====================================================================
   7. L2 评审回归（P1/P2）：跨版本账本 / 新建书冲突 / 回退重算 / 作者保存
   ===================================================================== */
console.log("L2 评审回归：跨版本账本、新建书决策、回退重算、作者保存");
{
  // P1-1 跨版本账本：main 基线 Kindle ID 生成的真实账本结构（已导入/墓碑/映射/记住跳过/本地编辑）
  const legacyBookId = "kindle:book:9d68c2cc97a66a1d";
  const legacySkipBookId = "kindle:book:100f957dcd5c014c";
  const legacyItemImported = `${legacyBookId}:193653a751806b7b@loc10-12`;
  const legacyItemIgnored = `${legacyBookId}:3641e93b37bfd3fe@loc20-22`;
  const legacyItemEdited = `${legacyBookId}:f57413b9047b1156`;
  const legacySkipItem = `${legacySkipBookId}:e5696c4a2ac8d4e2@loc40-42`;
  const legacyLedger = JSON.stringify({
    version: 1,
    updatedAt: "2024-01-05T00:00:00.000Z",
    bookMappings: [
      {
        source: "kindle",
        sourceBookId: legacyBookId,
        sourceTitle: "书本",
        sourceAuthor: "张译",
        bookKey: "BOOKKEY",
        updatedAt: "2024-01-05T00:00:00.000Z",
        createdAt: "2024-01-05T00:00:00.000Z"
      }
    ],
    items: {
      [legacyItemImported]: {
        sourceId: legacyItemImported,
        sourceHash: "193653a751806b7b",
        bookKey: "BOOKKEY",
        bookName: "书本",
        cardPath: "读书卡片/旧已导入卡.md",
        importedAt: "2024-01-05T00:00:00.000Z",
        status: "active",
        source: "kindle",
        sourceBookId: legacyBookId,
        quotePreview: "旧账本已导入摘抄",
        sourceDate: "2024/1/2"
      },
      [legacyItemEdited]: {
        sourceId: legacyItemEdited,
        sourceHash: "f57413b9047b1156",
        bookKey: "BOOKKEY",
        bookName: "书本",
        cardPath: "读书卡片/旧手动改卡.md",
        importedAt: "2024-01-05T00:00:00.000Z",
        status: "active",
        source: "kindle",
        sourceBookId: legacyBookId,
        quotePreview: "旧账本本地修改摘抄",
        sourceDate: "2024/1/3"
      }
    },
    ignored: [
      {
        sourceId: legacyItemIgnored,
        source: "kindle",
        bookKey: "BOOKKEY",
        bookName: "书本",
        quotePreview: "旧账本已删除摘抄",
        cardPath: "读书卡片/旧已删除卡.md",
        deletedAt: "2024-01-06T00:00:00.000Z",
        reason: "glean-delete",
        sourceBookId: legacyBookId
      }
    ],
    skippedBooks: [
      {
        source: "kindle",
        sourceBookId: legacySkipBookId,
        sourceTitle: "记住跳过之书",
        sourceAuthor: "某作者",
        createdAt: "2024-01-05T00:00:00.000Z"
      }
    ],
    runs: []
  }, null, 2);
  const legacyEnv = makeEnv({
    "Books/《书本》.md": bookNote({ name: "书本", key: "BOOKKEY", author: "张译" }),
    "读书卡片/旧已导入卡.md": excerptNote({ bookKey: "BOOKKEY", quote: "旧账本已导入摘抄", book: "书本" }),
    "读书卡片/旧手动改卡.md": excerptNote({ bookKey: "BOOKKEY", quote: "本地已手工改写正文", book: "书本" })
  });
  legacyEnv.app.vault.adapter.files.set(ledgerFilePath(), legacyLedger);
  await legacyEnv.service.init();
  const legacyText = [
    "书本 (张译)",
    "- 您在位置 #10-12的标注 | 添加于 2024年1月2日 上午10:00:00",
    "旧账本已导入摘抄",
    "==========",
    "书本 (张译)",
    "- 您在位置 #20-22的标注 | 添加于 2024年1月2日 上午10:00:01",
    "旧账本已删除摘抄",
    "==========",
    "书本 (张译)",
    "- 您在位置 #30-32的标注 | 添加于 2024年1月3日 上午10:00:00",
    "旧账本本地修改摘抄",
    "==========",
    "记住跳过之书 (某作者)",
    "- 您在位置 #40-42的标注 | 添加于 2024年1月4日 上午10:00:00",
    "记住跳过之书摘抄",
    "=========="
  ].join("\n");
  const legacyParse = legacyEnv.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(legacyText));
  check(
    "冻结持久化 ID：新版本解析同一文件得到 main 基线书籍/高亮 ID",
    legacyParse.books.find((book) => book.sourceTitle === "书本")?.sourceBookId === legacyBookId
      && legacyParse.books.find((book) => book.sourceTitle === "记住跳过之书")?.sourceBookId === legacySkipBookId
      && legacyParse.items.find((item) => item.quote === "旧账本已导入摘抄")?.sourceId === legacyItemImported
      && legacyParse.items.find((item) => item.quote === "旧账本已删除摘抄")?.sourceId === legacyItemIgnored
      && legacyParse.items.find((item) => item.quote === "旧账本本地修改摘抄")?.sourceId === legacyItemEdited
      && legacyParse.items.find((item) => item.quote === "记住跳过之书摘抄")?.sourceId === legacySkipItem
  );
  const legacyPreview = await legacyEnv.service.prepareImport(legacyParse);
  const legacyBookGroup = legacyPreview.groups.find((group) => group.sourceTitle === "书本");
  const legacySkipGroup = legacyPreview.groups.find((group) => group.sourceTitle === "记住跳过之书");
  const legacyImportedEntry = legacyPreview.classified.find((entry) => entry.item.sourceId === legacyItemImported);
  const legacyEditedEntry = legacyPreview.classified.find((entry) => entry.item.sourceId === legacyItemEdited);
  const legacyIgnoredEntry = legacyPreview.classified.find((entry) => entry.item.sourceId === legacyItemIgnored);
  check(
    "跨版本账本：旧映射保留并把书本映射到 BOOKKEY",
    legacyBookGroup?.action === "existing" && legacyBookGroup?.matchOrigin === "ledger" && legacyBookGroup?.targetBookKey === "BOOKKEY"
  );
  check(
    "跨版本账本：旧记住跳过仍生效",
    legacySkipGroup?.action === "skip" && legacySkipGroup?.matchOrigin === "remembered-skip" && legacySkipGroup?.rememberSkip === true
  );
  check(
    "跨版本账本：已导入与本地改写 active 条目跳过不重复建卡",
    legacyImportedEntry?.bucket === "imported" && legacyEditedEntry?.bucket === "imported"
  );
  check(
    "跨版本账本：已删除墓碑被识别为忽略不复活",
    legacyIgnoredEntry?.bucket === "ignored" && legacyPreview.summary.newCount === 0
  );
  const legacyEditedBefore = legacyEnv.app.vault.contents.get("读书卡片/旧手动改卡.md") ?? "";
  const legacyExec = await legacyEnv.service.executeImport({ parseResult: legacyParse, groups: legacyPreview.groups });
  check(
    "跨版本账本执行：0 新建/0 新书、不复活墓碑、不覆盖本地编辑",
    legacyExec.createdCount === 0
      && legacyExec.createdBooksCount === 0
      && countFiles(legacyEnv, "读书卡片/") === 2
      && !legacyEnv.app.vault.contents.has("读书卡片/旧已删除卡.md")
      && legacyEnv.app.vault.contents.get("读书卡片/旧手动改卡.md") === legacyEditedBefore
      && Boolean(legacyEnv.app.vault.contents.get("读书卡片/旧已导入卡.md"))
  );
  const legacyAfter = legacyEnv.service.getLedgerState();
  check(
    "跨版本账本执行后映射/记住跳过/墓碑仍保留",
    legacyAfter.bookMappings.some((mapping) => mapping.sourceBookId === legacyBookId && mapping.bookKey === "BOOKKEY")
      && legacyAfter.skippedBooks.some((entry) => entry.sourceBookId === legacySkipBookId)
      && legacyAfter.ignored.some((entry) => entry.sourceId === legacyItemIgnored)
  );
}
{
  // P1-3 同名多候选：用户选新建但同名冲突按预览/执行统一拒绝；改名后真实新建不复用 A/B
  const env = makeEnv({
    "Books/《同名书》.md": bookNote({ name: "同名书", key: "SAMEA", author: "作者甲" }),
    "Books/《同名书》副本.md": bookNote({ name: "同名书", key: "SAMEB", author: "作者乙" })
  });
  await env.service.init();
  const text = [
    "同名书 (作者甲)",
    "- 您在位置 #1-2的标注 | 添加于 2024年6月1日 上午9:00:00",
    "同名冲突摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("conflict.txt", new TextEncoder().encode(text));
  const pendingPreview = await env.service.prepareImport(parse);
  const sourceGroup = pendingPreview.groups[0];
  check(
    "同名多候选：初始进入需要确认并列出两本候选",
    sourceGroup.action === "pending"
      && sourceGroup.matchOrigin === "conflict"
      && sourceGroup.candidates.length === 2
      && pendingPreview.summary.pendingBooks === 1
  );
  const chooseNewSameName: ImportBookGroup[] = [{
    ...sourceGroup,
    action: "new",
    targetBookKey: "",
    newBookDraft: { ...sourceGroup.newBookDraft, name: "同名书", author: "作者甲", source: "Kindle", status: "在读" }
  }];
  const conflictPreview = env.service.buildPreviewWithGroups(parse, chooseNewSameName);
  const conflictGate = evaluateImportConfirmation({
    summary: conflictPreview.summary,
    classified: conflictPreview.classified,
    groups: chooseNewSameName,
    ledger: env.service.getLedgerState()
  });
  check(
    "用户选新建但同名：预览前置判为待确认并禁用确认",
    conflictPreview.summary.pendingBooks === 1
      && conflictPreview.groups[0].action === "new"
      && !conflictGate.allowed
      && conflictGate.action === "blocked"
  );
  let conflictRejected = "";
  try {
    await env.service.executeImport({ parseResult: parse, groups: chooseNewSameName });
  } catch (error) {
    conflictRejected = error instanceof Error ? error.message : String(error);
  }
  check(
    "同名新建冲突：执行拒绝且不任取 A/B",
    conflictRejected.length > 0
      && bookList(env).length === 2
      && countFiles(env, "读书卡片/") === 0
      && env.service.getLedgerState().bookMappings.length === 0
  );
  const renamedGroups: ImportBookGroup[] = [{
    ...chooseNewSameName[0],
    newBookDraft: { ...chooseNewSameName[0].newBookDraft, name: "同名书 新版本" }
  }];
  const renamedPreview = env.service.buildPreviewWithGroups(parse, renamedGroups);
  check(
    "改名解除同名冲突：待确认归零且计入将新建 1 本",
    renamedPreview.summary.pendingBooks === 0 && renamedPreview.summary.newBooksCount === 1
  );
  const renameExec = await env.service.executeImport({ parseResult: parse, groups: renamedGroups });
  const renamedBook = bookList(env).find((book) => book.name === "同名书 新版本");
  const renamedRow = renameExec.perBook.find((row) => row.sourceBookId === sourceGroup.sourceBookId);
  check(
    "用户明确新建执行：创建新书而非复用同名 A/B，结果 isNewBook 与预览一致",
    renameExec.createdBooksCount === 1
      && renameExec.createdCount === 1
      && Boolean(renamedBook)
      && renamedBook?.bookKey !== "SAMEA"
      && renamedBook?.bookKey !== "SAMEB"
      && renamedRow?.isNewBook === true
      && renamedRow?.bookKey === renamedBook?.bookKey
      && bookList(env).length === 3
  );
  check(
    "改名新建后映射指向新书且旧书未被修改",
    env.service.getLedgerState().bookMappings.some(
      (mapping) => mapping.sourceBookId === sourceGroup.sourceBookId && mapping.bookKey === renamedBook?.bookKey
    )
      && bookList(env).find((book) => book.bookKey === "SAMEA")?.name === "同名书"
      && bookList(env).find((book) => book.bookKey === "SAMEB")?.name === "同名书"
  );
}
{
  // P1-3 已有 B 映射后再选新建并改名：不得复用旧 B
  const sourceTitle = "旧标题";
  const sourceAuthor = "某作者";
  const sourceBookId = kindleBookId(sourceTitle, sourceAuthor);
  const env = makeEnv({
    "Books/《旧标题》.md": bookNote({ name: "旧标题", key: "OLDB", author: sourceAuthor })
  });
  env.app.vault.adapter.files.set(ledgerFilePath(), JSON.stringify({
    version: 1,
    updatedAt: "2024-06-01T00:00:00.000Z",
    bookMappings: [
      {
        source: "kindle",
        sourceBookId,
        sourceTitle,
        sourceAuthor,
        bookKey: "OLDB",
        updatedAt: "2024-06-01T00:00:00.000Z"
      }
    ],
    items: {},
    ignored: [],
    skippedBooks: [],
    runs: []
  }, null, 2));
  await env.service.init();
  const text = [
    "旧标题 (某作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年6月2日 上午9:00:00",
    "先有映射再选新建",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("mapped-new.txt", new TextEncoder().encode(text));
  const mappedPreview = await env.service.prepareImport(parse);
  const mappedGroup = mappedPreview.groups[0];
  check(
    "旧映射存在时初始仍按账本映射匹配到 B",
    mappedGroup.action === "existing" && mappedGroup.matchOrigin === "ledger" && mappedGroup.targetBookKey === "OLDB"
  );
  const chooseNewRenamed: ImportBookGroup[] = [{
    ...mappedGroup,
    action: "new",
    targetBookKey: "",
    newBookDraft: { ...mappedGroup.newBookDraft, name: "新版本", author: sourceAuthor, source: "Kindle", status: "在读" }
  }];
  const newPreview = env.service.buildPreviewWithGroups(parse, chooseNewRenamed);
  check(
    "改为显式新建并改名后预览待确认归零、将新建 1 本",
    newPreview.summary.pendingBooks === 0 && newPreview.summary.newBooksCount === 1
  );
  const exec = await env.service.executeImport({ parseResult: parse, groups: chooseNewRenamed });
  const newBook = bookList(env).find((book) => book.name === "新版本");
  const row = exec.perBook.find((entry) => entry.sourceBookId === sourceBookId);
  check(
    "显式新建改名后不复用旧映射 B，真实创建新书且结果 isNewBook 一致",
    exec.createdBooksCount === 1
      && Boolean(newBook)
      && newBook?.bookKey !== "OLDB"
      && row?.isNewBook === true
      && row?.bookKey === newBook?.bookKey
      && bookList(env).filter((book) => book.bookKey === "OLDB").length === 1
  );
  check(
    "旧映射被更新指向新书",
    env.service.getLedgerState().bookMappings.find((mapping) => mapping.sourceBookId === sourceBookId)?.bookKey === newBook?.bookKey
  );
}
{
  // P2-3 回退重算保留人工决定、刷新账本/书架，成功后摘要不陈旧
  const env = makeEnv({
    "Books/《分心不是我的错》.md": bookNote({ name: "分心不是我的错", key: "K1", author: "作者甲" }),
    "Books/《分心的孩子这样教》.md": bookNote({ name: "分心的孩子这样教", key: "K2", author: "作者乙" })
  });
  await env.service.init();
  const text = [
    "分心 (作者甲)",
    "- 您在位置 #1-2的标注 | 添加于 2024年6月3日 上午9:00:00",
    "回退重算摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("back-preview.txt", new TextEncoder().encode(text));
  const pendingPreview = await env.service.prepareImport(parse);
  check("回退前置：多候选待确认 1 本", pendingPreview.summary.pendingBooks === 1);
  const unresolvedRefresh = await env.service.refreshPreviewWithGroups(parse, pendingPreview.groups);
  check(
    "回退重算：存在未决项时保留待确认计数（UI 将回第三步）",
    unresolvedRefresh.summary.pendingBooks === 1
  );
  const manualGroups: ImportBookGroup[] = [{
    ...pendingPreview.groups[0],
    action: "existing",
    targetBookKey: "K1",
    conflictReason: undefined
  }];
  const vaultAny = env.app.vault as unknown as { create(path: string, content: string): Promise<TFile> };
  const originalCreate = vaultAny.create.bind(env.app.vault);
  let failCardOnce = true;
  vaultAny.create = async (filePath: string, content: string) => {
    if (failCardOnce && filePath.startsWith("读书卡片/")) {
      failCardOnce = false;
      throw new Error("EACCES：卡片写入失败一次");
    }
    return originalCreate(filePath, content);
  };
  const failedExec = await env.service.executeImport({ parseResult: parse, groups: manualGroups });
  vaultAny.create = originalCreate;
  check("回退前置：人工决定执行出现异常点并记录失败项", failedExec.failedItems.length === 1 && failedExec.createdCount === 0);
  const refreshedAfterFail = await env.service.refreshPreviewWithGroups(parse, manualGroups);
  check(
    "回退重算保留人工决定且刷新后待确认归零、摘要按实际账本重算",
    manualGroups[0].targetBookKey === "K1"
      && refreshedAfterFail.groups[0].targetBookKey === "K1"
      && refreshedAfterFail.summary.pendingBooks === 0
      && refreshedAfterFail.summary.newCount === 1
  );
  const successExec = await env.service.executeImport({ parseResult: parse, groups: manualGroups });
  check("回退重算：恢复后实际执行成功", successExec.createdCount === 1 && successExec.failedItems.length === 0);
  const refreshedAfterSuccess = await env.service.refreshPreviewWithGroups(parse, manualGroups);
  check(
    "成功后回退重算摘要不陈旧（newCount 归零、已导入计数更新）",
    refreshedAfterSuccess.summary.newCount === 0
      && refreshedAfterSuccess.summary.importedCount === 1
      && refreshedAfterSuccess.summary.pendingBooks === 0
      && refreshedAfterSuccess.groups[0].targetBookKey === "K1"
  );
}
{
  // P2-1 作者持久化：张译完整保存，不被角色后缀规则截断
  const env = makeEnv({});
  await env.service.init();
  const text = [
    "译者之书 (张译)",
    "- 您在位置 #1-2的标注 | 添加于 2024年6月4日 上午9:00:00",
    "作者保存测试摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("author-save.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const group = preview.groups[0];
  check("新书草稿保留来源作者原姓名张译", group.action === "new" && group.newBookDraft.author === "张译");
  const exec = await env.service.executeImport({ parseResult: parse, groups: preview.groups });
  const book = bookList(env).find((entry) => entry.bookKey === exec.perBook[0]?.bookKey);
  check(
    "新书落盘作者完整保存为张译（不截断为张）",
    Boolean(book)
      && book?.author.includes("张译") === true
      && book?.author.includes("张") === false
      && (env.app.vault.contents.get(book?.path ?? "") ?? "").includes("张译")
  );
}

{
  // P2-2 空书名 / Unknown 占位：预览前置阻断并禁止执行，不产生半成品
  const env = makeEnv({});
  await env.service.init();
  const text = [
    "无标题新书 (某作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年6月5日 上午9:00:00",
    "新书名校验摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("invalid-name.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const baseGroup = preview.groups[0];
  for (const invalidName of ["", "Unknown"]) {
    const invalidGroups = [{
      ...baseGroup,
      action: "new" as const,
      targetBookKey: "",
      newBookDraft: { ...baseGroup.newBookDraft, name: invalidName, author: "某作者", source: "Kindle", status: "在读" }
    }];
    const invalidPreview = env.service.buildPreviewWithGroups(parse, invalidGroups);
    const invalidGate = evaluateImportConfirmation({
      summary: invalidPreview.summary,
      classified: invalidPreview.classified,
      groups: invalidGroups,
      ledger: env.service.getLedgerState()
    });
    let rejected = "";
    try {
      await env.service.executeImport({ parseResult: parse, groups: invalidGroups });
    } catch (error) {
      rejected = error instanceof Error ? error.message : String(error);
    }
    check(
      `新书书名「${invalidName || "（空）"}」前置待确认且执行拒绝（不建卡/不建书）`,
      invalidPreview.summary.pendingBooks === 1
        && !invalidGate.allowed
        && rejected.length > 0
        && bookList(env).length === 0
        && countFiles(env, "读书卡片/") === 0
    );
  }
}

/* =====================================================================
   8. L2 复核二轮回归：建书失败重试 / 回退改名失效 / 同批同名 / 删除目标刷新
   ===================================================================== */
console.log("L2 复核二轮回归：建书重试、回退改名、同批同名、目标删除刷新");
{
  // P1-1 首次建书失败后重试：不得退回已被否决的旧映射 B
  const sourceTitle = "原书";
  const sourceAuthor = "某作者";
  const sourceBookId = kindleBookId(sourceTitle, sourceAuthor);
  const env = makeEnv({
    "Books/《旧书B》.md": bookNote({ name: "旧书B", key: "OLDB", author: "B作者" })
  });
  env.app.vault.adapter.files.set(ledgerFilePath(), JSON.stringify({
    version: 1,
    updatedAt: "2024-07-01T00:00:00.000Z",
    bookMappings: [
      {
        source: "kindle",
        sourceBookId,
        sourceTitle,
        sourceAuthor,
        bookKey: "OLDB",
        updatedAt: "2024-07-01T00:00:00.000Z"
      }
    ],
    items: {},
    ignored: [],
    skippedBooks: [],
    runs: []
  }, null, 2));
  await env.service.init();
  const text = [
    "原书 (某作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年7月2日 上午9:00:00",
    "旧映射建书失败重试用例摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("mapped-create-fail.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const mappedGroup = preview.groups[0];
  check(
    "建书失败重试前置：初始仍按旧映射匹配到 B",
    mappedGroup.action === "existing" && mappedGroup.matchOrigin === "ledger" && mappedGroup.targetBookKey === "OLDB"
  );
  const explicitNewGroups: ImportBookGroup[] = [{
    ...mappedGroup,
    action: "new",
    targetBookKey: "",
    newBookDraft: { ...mappedGroup.newBookDraft, name: "新版本", author: sourceAuthor, source: "Kindle", status: "在读" }
  }];
  const vaultAny = env.app.vault as unknown as { create(path: string, content: string): Promise<TFile> };
  const originalCreate = vaultAny.create.bind(env.app.vault);
  let failBookOnce = true;
  vaultAny.create = async (filePath: string, content: string) => {
    if (failBookOnce && filePath.startsWith("Books/")) {
      failBookOnce = false;
      throw new Error("EACCES：首次建书失败");
    }
    return originalCreate(filePath, content);
  };
  const firstFail = await env.service.executeImport({ parseResult: parse, groups: explicitNewGroups });
  vaultAny.create = originalCreate;
  check(
    "建书前失败：无 createdBookKey 且尚未创建书籍",
    firstFail.failedItems.length === 1
      && firstFail.createdBooksCount === 0
      && !explicitNewGroups[0].createdBookKey
      && bookList(env).length === 1
  );
  const retry = await env.service.retryFailedImport({ result: firstFail });
  const retriedBook = bookList(env).find((book) => book.name === "新版本");
  const retryRow = retry.perBook.find((row) => row.sourceBookId === sourceBookId);
  check(
    "建书失败重试继续新建新版本，不退回旧映射 B",
    retry.failedItems.length === 0
      && retry.createdBooksCount === 1
      && retry.createdCount === 1
      && Boolean(retriedBook)
      && retriedBook?.bookKey !== "OLDB"
      && retryRow?.isNewBook === true
      && retryRow?.bookKey === retriedBook?.bookKey
      && retryRow?.title === "新版本"
  );
  const retriedCard = excerptList(env).find((excerpt) => excerpt.quote === "旧映射建书失败重试用例摘抄");
  check(
    "重试后书籍文件/卡片/映射/结果一致指向新书且旧 B 未被复用",
    bookList(env).length === 2
      && countFiles(env, "读书卡片/") === 1
      && retriedCard?.bookKey === retriedBook?.bookKey
      && (env.app.vault.contents.get(retriedCard?.path ?? "") ?? "").includes(`book_key: ${retriedBook?.bookKey}`)
      && env.service.getLedgerState().bookMappings.find((mapping) => mapping.sourceBookId === sourceBookId)?.bookKey === retriedBook?.bookKey
  );
}
{
  // P1-2 建书后写卡失败、回退改名：旧创建记录失效，改名后真实新建另一本
  const env = makeEnv({});
  await env.service.init();
  const text = [
    "原书 (某作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年7月3日 上午9:00:00",
    "建书后写卡失败改名用例摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("renamed-after-created.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const baseGroup = preview.groups[0];
  const sourceBookId = baseGroup.sourceBookId;
  const groups: ImportBookGroup[] = [{
    ...baseGroup,
    action: "new",
    targetBookKey: "",
    newBookDraft: { ...baseGroup.newBookDraft, name: "新版本", author: "某作者", source: "Kindle", status: "在读" }
  }];
  const vaultAny = env.app.vault as unknown as { create(path: string, content: string): Promise<TFile> };
  const originalCreate = vaultAny.create.bind(env.app.vault);
  let failCardOnce = true;
  vaultAny.create = async (filePath: string, content: string) => {
    if (failCardOnce && filePath.startsWith("读书卡片/")) {
      failCardOnce = false;
      throw new Error("EACCES：建书后写卡失败一次");
    }
    return originalCreate(filePath, content);
  };
  const first = await env.service.executeImport({ parseResult: parse, groups });
  vaultAny.create = originalCreate;
  const oldCreatedBook = bookList(env).find((book) => book.name === "新版本");
  check(
    "建书后写卡失败：新版本已建成且组记录 createdBookKey",
    first.failedItems.length === 1
      && first.createdBooksCount === 1
      && first.createdCount === 0
      && Boolean(groups[0].createdBookKey)
      && oldCreatedBook?.bookKey === groups[0].createdBookKey
      && countFiles(env, "读书卡片/") === 0
  );
  const renamedGroups: ImportBookGroup[] = [{
    ...groups[0],
    newBookDraft: { ...groups[0].newBookDraft, name: "另一本" }
  }];
  const refreshed = await env.service.refreshPreviewWithGroups(parse, renamedGroups);
  check(
    "改名回退重算：待确认 0 且旧 createdBookKey 失效",
    refreshed.summary.pendingBooks === 0
      && refreshed.summary.newBooksCount === 1
      && !refreshed.groups[0].createdBookKey
  );
  const second = await env.service.executeImport({ parseResult: parse, groups: renamedGroups });
  const newBook = bookList(env).find((book) => book.name === "另一本");
  const row = second.perBook.find((entry) => entry.sourceBookId === sourceBookId);
  const card = excerptList(env).find((excerpt) => excerpt.quote === "建书后写卡失败改名用例摘抄");
  check(
    "改名后再执行真实新建另一本，不再写向前次创建的新版本",
    second.failedItems.length === 0
      && second.createdBooksCount === 1
      && second.createdCount === 1
      && Boolean(newBook)
      && newBook?.bookKey !== oldCreatedBook?.bookKey
      && row?.isNewBook === true
      && row?.bookKey === newBook?.bookKey
      && row?.title === "另一本"
  );
  check(
    "最终书籍文件/卡片/账本/结果行一致指向另一本，旧新版本未被卡片引用",
    Boolean(card)
      && card?.bookKey === newBook?.bookKey
      && (env.app.vault.contents.get(card?.path ?? "") ?? "").includes(`book_key: ${newBook?.bookKey}`)
      && env.service.getLedgerState().bookMappings.find((mapping) => mapping.sourceBookId === sourceBookId)?.bookKey === newBook?.bookKey
      && Object.values(env.service.getLedgerState().items).length === 1
      && Object.values(env.service.getLedgerState().items)[0]?.bookKey === newBook?.bookKey
      && bookList(env).some((book) => book.name === "新版本")
      && bookList(env).some((book) => book.name === "另一本")
  );
}
{
  // P2-1 同批新建书名冲突：预览/执行前同时检查本批有效新建组，改名后解除
  const env = makeEnv({});
  await env.service.init();
  const text = [
    "双生 (张译)",
    "- 您在位置 #1-2的标注 | 添加于 2024年7月4日 上午9:00:00",
    "双生甲摘抄",
    "==========",
    "双生 (李明)",
    "- 您在位置 #3-4的标注 | 添加于 2024年7月4日 上午9:00:01",
    "双生乙摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("batch-conflict.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const gate = evaluateImportConfirmation({
    summary: preview.summary,
    classified: preview.classified,
    groups: preview.groups,
    ledger: env.service.getLedgerState(),
    books: env.books.listBooks()
  });
  check(
    "同批同名新书：预览前置标出 2 本冲突并禁用确认",
    preview.groups.length === 2
      && preview.groups.every((group) => group.action === "new")
      && preview.summary.pendingBooks === 2
      && preview.summary.newBooksCount === 2
      && !gate.allowed
      && gate.action === "blocked"
  );
  let batchRejected = "";
  try {
    await env.service.executeImport({ parseResult: parse, groups: preview.groups });
  } catch (error) {
    batchRejected = error instanceof Error ? error.message : String(error);
  }
  check(
    "同批同名冲突：首次写入前拒绝执行，不建半套书籍/卡片",
    batchRejected.includes("待确认")
      && bookList(env).length === 0
      && countFiles(env, "读书卡片/") === 0
  );
  const renamedGroups = preview.groups.map((group) =>
    group.sourceTitle === "双生" && group.sourceAuthor === "张译"
      ? { ...group, newBookDraft: { ...group.newBookDraft, name: "双生 张译" } }
      : group
  );
  const renamedPreview = await env.service.refreshPreviewWithGroups(parse, renamedGroups);
  check(
    "同批冲突改名后重算待确认归零、仍为新建 2 本",
    renamedPreview.summary.pendingBooks === 0 && renamedPreview.summary.newBooksCount === 2
  );
  const exec = await env.service.executeImport({ parseResult: parse, groups: renamedGroups });
  check(
    "同批冲突改名后安全新建 2 本 2 卡",
    exec.createdBooksCount === 2
      && exec.createdCount === 2
      && bookList(env).length === 2
      && bookList(env).some((book) => book.name === "双生 张译")
      && bookList(env).some((book) => book.name === "双生")
      && countFiles(env, "读书卡片/") === 2
  );
}
{
  // P2-2 已选目标书被删后刷新回退：失效项转待确认并刷新候选，保留其余有效人工决定
  const env = makeEnv({
    "Books/《目标甲》.md": bookNote({ name: "目标甲", key: "KEYA", author: "作者甲" }),
    "Books/《目标乙》.md": bookNote({ name: "目标乙", key: "KEYB", author: "作者乙" })
  });
  await env.service.init();
  const text = [
    "目标 (作者甲)",
    "- 您在位置 #1-2的标注 | 添加于 2024年7月5日 上午9:00:00",
    "待选目标摘抄",
    "==========",
    "目标乙 (作者乙)",
    "- 您在位置 #3-4的标注 | 添加于 2024年7月5日 上午9:00:01",
    "保留目标摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("deleted-target.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const pickGroup = preview.groups.find((group) => group.sourceTitle === "目标")!;
  const keepGroup = preview.groups.find((group) => group.sourceTitle === "目标乙")!;
  check(
    "删除目标书前置：目标待选、目标乙已自动匹配",
    pickGroup.action === "pending" && keepGroup.action === "existing" && keepGroup.targetBookKey === "KEYB"
  );
  const manualGroups: ImportBookGroup[] = [
    { ...pickGroup, action: "existing", targetBookKey: "KEYA", conflictReason: undefined },
    keepGroup
  ];
  env.app.vault.removeFile("Books/《目标甲》.md");
  const refreshed = await env.service.refreshPreviewWithGroups(parse, manualGroups);
  const refreshedPick = refreshed.groups.find((group) => group.sourceBookId === pickGroup.sourceBookId);
  const refreshedKeep = refreshed.groups.find((group) => group.sourceBookId === keepGroup.sourceBookId);
  check(
    "删除目标书后刷新：失效项转待确认并刷新候选，保留目标乙决定",
    refreshed.summary.pendingBooks === 1
      && refreshedPick?.action === "pending"
      && refreshedPick?.targetBookKey === ""
      && refreshedPick?.candidates.length === 1
      && refreshedPick?.candidates[0]?.bookKey === "KEYB"
      && refreshedKeep?.action === "existing"
      && refreshedKeep?.targetBookKey === "KEYB"
  );
  let deletedTargetRejected = "";
  try {
    await env.service.executeImport({ parseResult: parse, groups: refreshed.groups });
  } catch (error) {
    deletedTargetRejected = error instanceof Error ? error.message : String(error);
  }
  check(
    "删除目标书刷新后待确认阻止进入执行",
    deletedTargetRejected.includes("待确认") && countFiles(env, "读书卡片/") === 0
  );
}

/* =====================================================================
   9. 三轮复核回归：中文逐位卷号 / 共享候选删除后门禁与刷新
   ===================================================================== */
console.log("三轮复核回归：中文卷号匹配与共享候选失效校验");
{
  // P1 中文逐位卷号：第一〇一卷 = 第101卷，不得误配第一卷；最终书籍/卡片/账本一致
  const env = makeEnv({
    "Books/《长篇连载（第101卷）》.md": bookNote({ name: "长篇连载（第101卷）", key: "VOL101KEY", author: "余华" })
  });
  await env.service.init();
  const text = [
    "长篇连载（第一〇一卷） (张译)",
    "- 您在位置 #1-2的标注 | 添加于 2024年8月1日 上午9:00:00",
    "卷号一致性摘抄正文",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("volume-101.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const group = preview.groups[0];
  check(
    "第一〇一卷对第101卷：强等价自动匹配且待确认 0",
    group.action === "existing"
      && group.matchOrigin === "unique"
      && group.targetBookKey === "VOL101KEY"
      && preview.summary.pendingBooks === 0
  );
  const exec = await env.service.executeImport({ parseResult: parse, groups: preview.groups });
  const card = excerptList(env).find((excerpt) => excerpt.quote === "卷号一致性摘抄正文");
  const row = exec.perBook.find((entry) => entry.sourceBookId === group.sourceBookId);
  const ledger = env.service.getLedgerState();
  const activeRecord = Object.values(ledger.items).find((record) => record.sourceId === parse.items[0].sourceId);
  const persistedLedger = JSON.parse(env.app.vault.adapter.files.get(ledgerFilePath()) ?? "{}") as {
    bookMappings?: Array<{ sourceBookId: string; bookKey: string }>;
    items?: Record<string, { sourceId?: string; bookKey?: string }>;
  };
  check(
    "第一〇一卷最终书籍/卡片/结果/账本一致指向第101卷",
    exec.createdCount === 1
      && exec.createdBooksCount === 0
      && Boolean(card)
      && card?.bookKey === "VOL101KEY"
      && (env.app.vault.contents.get(card?.path ?? "") ?? "").includes("book_key: VOL101KEY")
      && row?.bookKey === "VOL101KEY"
      && row?.title === "长篇连载（第101卷）"
      && row?.isNewBook === false
      && activeRecord?.bookKey === "VOL101KEY"
      && ledger.bookMappings.find((mapping) => mapping.sourceBookId === group.sourceBookId)?.bookKey === "VOL101KEY"
      && persistedLedger.bookMappings?.find((mapping) => mapping.sourceBookId === group.sourceBookId)?.bookKey === "VOL101KEY"
      && Object.values(persistedLedger.items ?? {}).some(
        (record) => record.sourceId === parse.items[0].sourceId && record.bookKey === "VOL101KEY"
      )
      && Boolean(env.app.vault.contents.get("Books/《长篇连载（第101卷）》.md"))
  );
}
{
  const env = makeEnv({
    "Books/《长篇连载（第一卷）》.md": bookNote({ name: "长篇连载（第一卷）", key: "VOL1KEY", author: "余华" })
  });
  await env.service.init();
  const text = [
    "长篇连载（第一〇一卷） (张译)",
    "- 您在位置 #1-2的标注 | 添加于 2024年8月1日 上午9:00:00",
    "卷号不误配摘抄正文",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("volume-1-wrong.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const group = preview.groups[0];
  check(
    "第一〇一卷对第一卷：弱匹配进入待确认不自动归属",
    group.action === "pending"
      && group.matchOrigin === "conflict"
      && group.targetBookKey === ""
      && group.candidates.length === 1
      && preview.summary.pendingBooks === 1
  );
  let wrongVolumeRejected = "";
  try {
    await env.service.executeImport({ parseResult: parse, groups: preview.groups });
  } catch (error) {
    wrongVolumeRejected = error instanceof Error ? error.message : String(error);
  }
  check(
    "第一〇一卷对第一卷：强制执行被拒，不建卡/不写映射/不建账本项",
    wrongVolumeRejected.length > 0
      && countFiles(env, "读书卡片/") === 0
      && env.service.getLedgerState().bookMappings.length === 0
      && Object.keys(env.service.getLedgerState().items).length === 0
  );
}
{
  // 歧义/异常含单位卷号：各自预览待确认、执行被拒、无卡片与账本新增
  const ambiguousVolumeCases: Array<[string, string]> = [
    ["第一百一卷", "第101卷"],
    ["第一千二卷", "第1002卷"],
    ["第十十卷", "第20卷"],
    ["第一百百卷", "第200卷"],
    ["第一〇十一卷", "第11卷"]
  ];
  for (const [index, [sourceVol, shelfVol]] of ambiguousVolumeCases.entries()) {
    const env = makeEnv({
      [`Books/《长篇连载（${shelfVol}）》.md`]: bookNote({
        name: `长篇连载（${shelfVol}）`,
        key: `SHELFKEY${index}`,
        author: "余华"
      })
    });
    await env.service.init();
    const text = [
      `长篇连载（${sourceVol}） (张译)`,
      "- 您在位置 #1-2的标注 | 添加于 2024年8月3日 上午9:00:00",
      `歧义卷号 ${sourceVol} 摘抄`,
      "=========="
    ].join("\n");
    const parse = env.service.parseKindleFile(`ambiguous-volume-${index}.txt`, new TextEncoder().encode(text));
    const preview = await env.service.prepareImport(parse);
    const group = preview.groups[0];
    let rejected = "";
    try {
      await env.service.executeImport({ parseResult: parse, groups: preview.groups });
    } catch (error) {
      rejected = error instanceof Error ? error.message : String(error);
    }
    check(
      `歧义卷号 ${sourceVol}：预览待确认、强制执行被拒、无卡片/无映射/无账本项`,
      group.action === "pending"
        && group.matchOrigin === "conflict"
        && group.targetBookKey === ""
        && preview.summary.pendingBooks === 1
        && rejected.length > 0
        && countFiles(env, "读书卡片/") === 0
        && env.service.getLedgerState().bookMappings.length === 0
        && Object.keys(env.service.getLedgerState().items).length === 0
    );
  }
}
{
  // P2 多组共享候选：删除 A 后所有组候选都过滤 A；失效 key 被门禁/执行拒绝
  const env = makeEnv({
    "Books/《目标甲》.md": bookNote({ name: "目标甲", key: "KEYA", author: "张译" }),
    "Books/《目标乙》.md": bookNote({ name: "目标乙", key: "KEYB", author: "李明" })
  });
  await env.service.init();
  const text = [
    "目标 (张译)",
    "- 您在位置 #1-2的标注 | 添加于 2024年8月2日 上午9:00:00",
    "目标甲来源摘抄",
    "==========",
    "目标 (李明)",
    "- 您在位置 #3-4的标注 | 添加于 2024年8月2日 上午9:00:01",
    "目标乙来源摘抄",
    "=========="
  ].join("\n");
  const parse = env.service.parseKindleFile("shared-candidates.txt", new TextEncoder().encode(text));
  const preview = await env.service.prepareImport(parse);
  const group1 = preview.groups.find((entry) => entry.sourceAuthor === "张译")!;
  const group2 = preview.groups.find((entry) => entry.sourceAuthor === "李明")!;
  check(
    "共享候选前置：两组均待确认并同时含 A/B 候选",
    preview.groups.length === 2
      && group1.action === "pending"
      && group2.action === "pending"
      && group1.candidates.length === 2
      && group2.candidates.length === 2
      && group1.candidates.some((c) => c.bookKey === "KEYA")
      && group2.candidates.some((c) => c.bookKey === "KEYA")
  );
  const manualGroups: ImportBookGroup[] = preview.groups.map((entry) =>
    entry.sourceAuthor === "张译"
      ? { ...entry, action: "existing" as const, targetBookKey: "KEYA" }
      : { ...entry, action: "existing" as const, targetBookKey: "KEYB" }
  );
  env.app.vault.removeFile("Books/《目标甲》.md");
  const refreshed = await env.service.refreshPreviewWithGroups(parse, manualGroups);
  const refreshed1 = refreshed.groups.find((entry) => entry.sourceAuthor === "张译")!;
  const refreshed2 = refreshed.groups.find((entry) => entry.sourceAuthor === "李明")!;
  check(
    "删除共享候选 A 后刷新：两组候选均不含 A，失效当前选择转待确认，有效 B 保留",
    refreshed.summary.pendingBooks === 1
      && refreshed1.action === "pending"
      && refreshed1.targetBookKey === ""
      && refreshed1.candidates.every((c) => c.bookKey !== "KEYA")
      && refreshed1.candidates.some((c) => c.bookKey === "KEYB")
      && refreshed2.action === "existing"
      && refreshed2.targetBookKey === "KEYB"
      && refreshed2.candidates.every((c) => c.bookKey !== "KEYA")
      && refreshed2.candidates.some((c) => c.bookKey === "KEYB")
  );
  const staleSelectionGroups: ImportBookGroup[] = refreshed.groups.map((entry) =>
    entry.sourceAuthor === "张译"
      ? { ...entry, action: "skip" as const, targetBookKey: "", conflictReason: undefined }
      : { ...entry, action: "existing" as const, targetBookKey: "KEYA" }
  );
  const stalePreview = env.service.buildPreviewWithGroups(parse, staleSelectionGroups);
  const liveBooks = env.books.listBooks();
  const staleMatchingGate = evaluateMatchingNextGate({
    groups: staleSelectionGroups,
    summaryPendingBooks: stalePreview.summary.pendingBooks,
    books: liveBooks
  });
  const staleConfirmGate = evaluateImportConfirmation({
    summary: stalePreview.summary,
    classified: stalePreview.classified,
    groups: staleSelectionGroups,
    ledger: env.service.getLedgerState(),
    books: liveBooks
  });
  check(
    "已删除候选无法通过门禁：匹配门禁/确认门禁按最新书架阻断且 allowed=false",
    stalePreview.summary.pendingBooks === 0
      && !staleMatchingGate.allowed
      && staleMatchingGate.reason?.includes("目标书籍已不存在") === true
      && !staleConfirmGate.allowed
      && staleConfirmGate.action === "blocked"
      && staleConfirmGate.reason?.includes("目标书籍已不存在") === true
  );
  let staleExecError = "";
  try {
    await env.service.executeImport({ parseResult: parse, groups: staleSelectionGroups });
  } catch (error) {
    staleExecError = error instanceof Error ? error.message : String(error);
  }
  check(
    "已删除候选执行前核验阻断，不写卡片/不写错数据",
    staleExecError.includes("不存在")
      && countFiles(env, "读书卡片/") === 0
      && bookList(env).length === 1
      && Object.keys(env.service.getLedgerState().items).length === 0
  );
}

/* =====================================================================
   10. 四轮窄范围复核：分卷单位层级 / 混写与未支持单位歧义
   ===================================================================== */
console.log("四轮复核回归：分卷单位冲突与混写/未支持单位歧义卷号");
{
  // P1-1 不同分卷单位（部 vs 卷、册 vs 集）不得强等价自动匹配，门禁/执行均拒绝
  const unitConflictCases: Array<[string, string]> = [
    ["第一部", "第一卷"],
    ["第十一册", "第11集"]
  ];
  for (const [index, [sourceVol, shelfVol]] of unitConflictCases.entries()) {
    const shelfName = `长篇连载（${shelfVol}）`;
    const env = makeEnv({
      [`Books/《${shelfName}》.md`]: bookNote({
        name: shelfName,
        key: `UNITKEY${index}`,
        author: "余华"
      })
    });
    await env.service.init();
    const text = [
      `长篇连载（${sourceVol}） (张译)`,
      "- 您在位置 #1-2的标注 | 添加于 2024年9月1日 上午9:00:00",
      `单位冲突 ${sourceVol} 摘抄`,
      "=========="
    ].join("\n");
    const parse = env.service.parseKindleFile(`unit-conflict-${index}.txt`, new TextEncoder().encode(text));
    const preview = await env.service.prepareImport(parse);
    const group = preview.groups[0];
    const liveBooks = env.books.listBooks();
    const matchingGate = evaluateMatchingNextGate({
      groups: preview.groups,
      summaryPendingBooks: preview.summary.pendingBooks,
      books: liveBooks
    });
    const confirmGate = evaluateImportConfirmation({
      summary: preview.summary,
      classified: preview.classified,
      groups: preview.groups,
      ledger: env.service.getLedgerState(),
      books: liveBooks
    });
    let rejected = "";
    try {
      await env.service.executeImport({ parseResult: parse, groups: preview.groups });
    } catch (error) {
      rejected = error instanceof Error ? error.message : String(error);
    }
    check(
      `不同分卷单位 ${sourceVol} ↔ ${shelfVol}：待确认、两门禁拦截、强执被拒不写卡/映射/账本`,
      group.action === "pending"
        && group.matchOrigin === "conflict"
        && group.targetBookKey === ""
        && group.candidates.length === 1
        && preview.summary.pendingBooks === 1
        && !matchingGate.allowed
        && !confirmGate.allowed
        && confirmGate.action === "blocked"
        && rejected.length > 0
        && countFiles(env, "读书卡片/") === 0
        && env.service.getLedgerState().bookMappings.length === 0
        && Object.keys(env.service.getLedgerState().items).length === 0
    );
  }
}
{
  // P1-2 混写/未支持单位卷号：同串、反向、书架侧歧义、对无卷号书均转待确认并拒绝写入
  const mixedAmbiguousScenarios: Array<[string, string]> = [
    ["长篇连载（1百卷）", "长篇连载（1百卷）"],
    ["长篇连载（第一亿卷）", "长篇连载（第一亿卷）"],
    ["长篇连载（第一亿卷）", "长篇连载（1百卷）"],
    ["长篇连载（1百卷）", "长篇连载（第一亿卷）"],
    ["长篇连载（1百卷）", "长篇连载"],
    ["长篇连载（第一亿卷）", "长篇连载"],
    ["长篇连载", "长篇连载（1百卷）"],
    ["长篇连载", "长篇连载（第一亿卷）"]
  ];
  for (const [index, [sourceTitle, shelfName]] of mixedAmbiguousScenarios.entries()) {
    const env = makeEnv({
      [`Books/《${shelfName}》.md`]: bookNote({
        name: shelfName,
        key: `MIXEDKEY${index}`,
        author: "余华"
      })
    });
    await env.service.init();
    const text = [
      `${sourceTitle} (张译)`,
      "- 您在位置 #1-2的标注 | 添加于 2024年9月2日 上午9:00:00",
      `混写歧义 ${sourceTitle} 摘抄`,
      "=========="
    ].join("\n");
    const parse = env.service.parseKindleFile(`mixed-ambiguous-${index}.txt`, new TextEncoder().encode(text));
    const preview = await env.service.prepareImport(parse);
    const group = preview.groups[0];
    const liveBooks = env.books.listBooks();
    const matchingGate = evaluateMatchingNextGate({
      groups: preview.groups,
      summaryPendingBooks: preview.summary.pendingBooks,
      books: liveBooks
    });
    const confirmGate = evaluateImportConfirmation({
      summary: preview.summary,
      classified: preview.classified,
      groups: preview.groups,
      ledger: env.service.getLedgerState(),
      books: liveBooks
    });
    let rejected = "";
    try {
      await env.service.executeImport({ parseResult: parse, groups: preview.groups });
    } catch (error) {
      rejected = error instanceof Error ? error.message : String(error);
    }
    check(
      `混写/未支持单位 ${sourceTitle} ↔ ${shelfName}：待确认、两门禁拦截、强执被拒不写卡/映射/账本`,
      group.action === "pending"
        && group.matchOrigin === "conflict"
        && group.targetBookKey === ""
        && group.candidates.length === 1
        && preview.summary.pendingBooks === 1
        && !matchingGate.allowed
        && !confirmGate.allowed
        && confirmGate.action === "blocked"
        && rejected.length > 0
        && countFiles(env, "读书卡片/") === 0
        && env.service.getLedgerState().bookMappings.length === 0
        && Object.keys(env.service.getLedgerState().items).length === 0
        && bookList(env).length === 1
    );
  }
}

/* =====================================================================
   11. 五轮窄范围复核：普通括号数字后缀不误杀 / 歧义卷号继续拦截
   ===================================================================== */
console.log("五轮复核回归：普通括号后缀强匹配与歧义卷号保留拦截");
{
  const ordinarySuffixCases: Array<[string, string]> = [
    ["认知觉醒（2024年修订版）", "认知觉醒"],
    ["纳瓦尔宝典（第2版）", "纳瓦尔宝典"],
    ["纳瓦尔宝典（十周年纪念版）", "纳瓦尔宝典"],
    ["纳瓦尔宝典（豆瓣年度十大好书）", "纳瓦尔宝典"],
    ["纳瓦尔宝典", "纳瓦尔宝典（十周年纪念版）"],
    ["认知觉醒（套装共2册）", "认知觉醒"],
    ["纳瓦尔宝典（修订版）", "纳瓦尔宝典"],
    ["认知觉醒（套装）", "认知觉醒"]
  ];
  for (const [index, [sourceTitle, shelfName]] of ordinarySuffixCases.entries()) {
    const bookKey = `ORDKEY${index}`;
    const env = makeEnv({
      [`Books/《${shelfName}》.md`]: bookNote({ name: shelfName, key: bookKey, author: "余华" })
    });
    await env.service.init();
    const text = [
      `${sourceTitle} (张译)`,
      "- 您在位置 #1-2的标注 | 添加于 2024年10月1日 上午9:00:00",
      `普通括号后缀 ${index} 摘抄`,
      "=========="
    ].join("\n");
    const parse = env.service.parseKindleFile(`ordinary-suffix-${index}.txt`, new TextEncoder().encode(text));
    const preview = await env.service.prepareImport(parse);
    const group = preview.groups[0];
    const exec = await env.service.executeImport({ parseResult: parse, groups: preview.groups });
    const card = excerptList(env).find((excerpt) => excerpt.quote === `普通括号后缀 ${index} 摘抄`);
    const row = exec.perBook.find((entry) => entry.sourceBookId === group.sourceBookId);
    const ledger = env.service.getLedgerState();
    const activeRecord = Object.values(ledger.items).find((record) => record.sourceId === parse.items[0].sourceId);
    const persistedLedger = JSON.parse(env.app.vault.adapter.files.get(ledgerFilePath()) ?? "{}") as {
      bookMappings?: Array<{ sourceBookId: string; bookKey: string }>;
      items?: Record<string, { sourceId?: string; bookKey?: string }>;
    };
    check(
      `普通括号后缀 ${sourceTitle} ↔ ${shelfName}：强匹配自动归属并正确写入卡片/账本`,
      matchTitleStrength(sourceTitle, shelfName) === 2
        && group.action === "existing"
        && group.matchOrigin === "unique"
        && group.targetBookKey === bookKey
        && preview.summary.pendingBooks === 0
        && exec.createdCount === 1
        && exec.createdBooksCount === 0
        && bookList(env).length === 1
        && countFiles(env, "读书卡片/") === 1
        && card?.bookKey === bookKey
        && row?.bookKey === bookKey
        && row?.title === shelfName
        && row?.isNewBook === false
        && activeRecord?.bookKey === bookKey
        && ledger.bookMappings.find((mapping) => mapping.sourceBookId === group.sourceBookId)?.bookKey === bookKey
        && persistedLedger.bookMappings?.find((mapping) => mapping.sourceBookId === group.sourceBookId)?.bookKey === bookKey
        && Object.values(persistedLedger.items ?? {}).some(
          (record) => record.sourceId === parse.items[0].sourceId && record.bookKey === bookKey
        )
    );
  }
}
{
  // 上轮所有歧义/混写/未支持单位片段继续拦截，强制拒写零新增
  const extraAmbiguousForms = [
    "1百卷",
    "第一亿卷",
    "第一兆卷",
    "一亿卷",
    "1十卷",
    "一百01卷",
    "一百一",
    "一千二",
    "十十",
    "一百百",
    "一〇十一",
    "二十百",
    "一万"
  ];
  for (const [index, form] of extraAmbiguousForms.entries()) {
    const shelfName = `认知觉醒（${form}）`;
    const bookKey = `FORMKEY${index}`;
    const env = makeEnv({
      [`Books/《${shelfName}》.md`]: bookNote({ name: shelfName, key: bookKey, author: "余华" })
    });
    await env.service.init();
    const text = [
      `${shelfName} (张译)`,
      "- 您在位置 #1-2的标注 | 添加于 2024年10月2日 上午9:00:00",
      `歧义片段 ${form} 摘抄`,
      "=========="
    ].join("\n");
    const parse = env.service.parseKindleFile(`ambiguous-form-${index}.txt`, new TextEncoder().encode(text));
    const preview = await env.service.prepareImport(parse);
    const group = preview.groups[0];
    const liveBooks = env.books.listBooks();
    const matchingGate = evaluateMatchingNextGate({
      groups: preview.groups,
      summaryPendingBooks: preview.summary.pendingBooks,
      books: liveBooks
    });
    const confirmGate = evaluateImportConfirmation({
      summary: preview.summary,
      classified: preview.classified,
      groups: preview.groups,
      ledger: env.service.getLedgerState(),
      books: liveBooks
    });
    let rejected = "";
    try {
      await env.service.executeImport({ parseResult: parse, groups: preview.groups });
    } catch (error) {
      rejected = error instanceof Error ? error.message : String(error);
    }
    check(
      `歧义/混写片段 ${form}：继续待确认、两门禁拦截、强执被拒且零写入`,
      group.action === "pending"
        && group.matchOrigin === "conflict"
        && group.targetBookKey === ""
        && preview.summary.pendingBooks === 1
        && !matchingGate.allowed
        && !confirmGate.allowed
        && confirmGate.action === "blocked"
        && rejected.length > 0
        && countFiles(env, "读书卡片/") === 0
        && env.service.getLedgerState().bookMappings.length === 0
        && Object.keys(env.service.getLedgerState().items).length === 0
        && bookList(env).length === 1
    );
  }
}

/* =====================================================================
   12. 六轮窄范围复核：方向卷次与套装/范围表达拦截，普通后缀不退回
   ===================================================================== */
console.log("六轮复核回归：卷上/册上/1-2/上中下 待确认拦截与正例保持");
{
  const directionRangeCases: Array<[string, string]> = [
    ["长篇连载（卷上）", "长篇连载"],
    ["长篇连载（卷中）", "长篇连载"],
    ["长篇连载（卷下）", "长篇连载"],
    ["长篇连载（册上）", "长篇连载"],
    ["长篇连载（1-2）", "长篇连载"],
    ["长篇连载（上中下）", "长篇连载"],
    ["长篇连载（上、中、下）", "长篇连载"],
    ["长篇连载（1~2）", "长篇连载"],
    ["长篇连载（一-二）", "长篇连载"],
    ["长篇连载（一至二）", "长篇连载"],
    ["长篇连载（1-2）", "长篇连载（1-2）"],
    ["长篇连载（上中下）", "长篇连载（上中下）"]
  ];
  for (const [index, [sourceTitle, shelfName]] of directionRangeCases.entries()) {
    const bookKey = `DIRKEY${index}`;
    const env = makeEnv({
      [`Books/《${shelfName}》.md`]: bookNote({ name: shelfName, key: bookKey, author: "余华" })
    });
    await env.service.init();
    const text = [
      `${sourceTitle} (张译)`,
      "- 您在位置 #1-2的标注 | 添加于 2024年11月1日 上午9:00:00",
      `方向范围卷次 ${index} 摘抄`,
      "=========="
    ].join("\n");
    const parse = env.service.parseKindleFile(`direction-range-${index}.txt`, new TextEncoder().encode(text));
    const preview = await env.service.prepareImport(parse);
    const group = preview.groups[0];
    const liveBooks = env.books.listBooks();
    const matchingGate = evaluateMatchingNextGate({
      groups: preview.groups,
      summaryPendingBooks: preview.summary.pendingBooks,
      books: liveBooks
    });
    const confirmGate = evaluateImportConfirmation({
      summary: preview.summary,
      classified: preview.classified,
      groups: preview.groups,
      ledger: env.service.getLedgerState(),
      books: liveBooks
    });
    let rejected = "";
    try {
      await env.service.executeImport({ parseResult: parse, groups: preview.groups });
    } catch (error) {
      rejected = error instanceof Error ? error.message : String(error);
    }
    const persistedLedgerRaw = env.app.vault.adapter.files.get(ledgerFilePath()) ?? "";
    check(
      `卷次/范围 ${sourceTitle} ↔ ${shelfName}：预览待确认、两门禁拦截、强执被拒且零写入`,
      matchTitleStrength(sourceTitle, shelfName) === 1
        && group.action === "pending"
        && group.matchOrigin === "conflict"
        && group.targetBookKey === ""
        && preview.summary.pendingBooks >= 1
        && !matchingGate.allowed
        && !confirmGate.allowed
        && confirmGate.action === "blocked"
        && rejected.length > 0
        && countFiles(env, "读书卡片/") === 0
        && env.service.getLedgerState().bookMappings.length === 0
        && Object.keys(env.service.getLedgerState().items).length === 0
        && !persistedLedgerRaw.includes(group.sourceBookId)
        && bookList(env).length === 1
    );
  }
  check(
    "方向卷次/标准正例/纳瓦尔宝典正例保持：卷上=上卷、十一=第11卷、单侧副标题强匹配",
    matchTitleStrength("长篇连载（卷上）", "长篇连载（上卷）") === 2
      && matchTitleStrength("长篇连载（册上）", "长篇连载（上册）") === 2
      && matchTitleStrength("长篇连载（第十一卷）", "长篇连载（第11卷）") === 2
      && matchTitleStrength("长篇连载（第一〇一卷）", "长篇连载（第101卷）") === 2
      && matchTitleStrength("纳瓦尔宝典：财富与幸福指南", "纳瓦尔宝典") === 2
  );
}

/* =====================================================================
   TauriView 本地书库导入与跨源同书合并管线集成测试
   ===================================================================== */
console.log("TauriView 本地导入与跨源同书合并管线（探测 / 合并 / source 追加 / 双源删除不复活）");
{
  const tvDir = "/mock-appdata/com.tauriview.reader/books";
  const tvFiles: Record<string, string> = {
    [`${tvDir}/library.json`]: JSON.stringify({
      version: 1,
      books: [
        { id: "tv-b1", title: "认知觉醒", author: "周岭", kind: "epub", addedAt: 1760000000000 }
      ],
      progress: {}
    }),
    [`${tvDir}/tv-b1.annotations.json`]: JSON.stringify([
      {
        id: "tv-h-same",
        text: "元认知的起点是察觉自己的念头。",
        note: "",
        createdAt: new Date(2026, 11, 20, 10, 0, 0).getTime()
      },
      {
        id: "tv-h-note",
        text: "真正的觉醒是一种发自内心的渴望。",
        note: "AI 理解：\n- **核心**：对抗避难趋易",
        chapter: "第1章 › 耐心",
        fav: true,
        createdAt: new Date(2026, 11, 20, 10, 5, 0).getTime()
      },
      {
        id: "tv-h-fuzzy",
        text: "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。只有内化才真正属于你。",
        note: "TauriView 补充感悟",
        createdAt: new Date(2026, 11, 20, 10, 10, 0).getTime()
      },
      {
        id: "tv-h-new",
        text: "清晰力是把目标拆解到当下可执行的颗粒度。",
        note: "拆到 20 分钟以内",
        createdAt: new Date(2026, 11, 20, 10, 15, 0).getTime()
      }
    ]),
    [`${tvDir}/tv-b1.bookmarks.json`]: JSON.stringify([{ id: "bm1", cfi: "epubcfi(/6/2)", percent: 0.1, createdAt: 1760000000000 }])
  };
  const normKey = (p: string) => p.replace(/\\/g, "/");
  const mockTvFs: TauriViewAccessFs = {
    async exists(targetPath: string) {
      const k = normKey(targetPath);
      return k === tvDir || Object.keys(tvFiles).some((f) => normKey(f) === k);
    },
    async readdir(dirPath: string) {
      const k = normKey(dirPath);
      if (k !== tvDir) throw new Error("ENOENT");
      return ["library.json", "tv-b1.annotations.json", "tv-b1.bookmarks.json"];
    },
    async readTextFile(filePath: string) {
      const k = normKey(filePath);
      const hit = Object.entries(tvFiles).find(([f]) => normKey(f) === k);
      if (!hit) throw new Error(`ENOENT: ${filePath}`);
      return hit[1];
    },
    async statMtimeMs() {
      return new Date(2026, 11, 26, 21, 0, 0).getTime();
    }
  };

  const env = makeEnv(
    {
      "Books/《认知觉醒》.md": bookNote({ name: "认知觉醒", key: "COGKEY", author: "周岭", source: "APPLE" }),
      "读书卡片/apple-same.md": excerptNote({ bookKey: "COGKEY", quote: "元认知的起点是察觉自己的念头。", book: "认知觉醒", insight: "" }),
      "读书卡片/apple-note.md": `${excerptNote({ bookKey: "COGKEY", quote: "真正的觉醒是一种发自内心的渴望。", book: "认知觉醒", insight: "" })}\n## 思考卡片\n\n> [!note] Topic\n> 觉醒\n`,
      "读书卡片/apple-fuzzy.md": excerptNote({ bookKey: "COGKEY", quote: "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。", book: "认知觉醒", insight: "Apple 原感悟" })
    },
    {},
    { tauriviewDirs: [tvDir], tauriviewAccessFs: mockTvFs }
  );
  await env.service.init();

  // 模拟账本里已有 Apple Books 的书目映射与卡片记录
  const seededLedger = env.service.getLedgerState();
  seededLedger.bookMappings.push({
    source: "apple",
    sourceBookId: "apple:asset:cog-1",
    sourceTitle: "认知觉醒",
    sourceAuthor: "周岭",
    bookKey: "COGKEY",
    updatedAt: "2026-08-16T00:00:00.000Z"
  });
  seededLedger.items["apple:annotation:u-note"] = {
    sourceId: "apple:annotation:u-note",
    sourceHash: "h-apple-note",
    bookKey: "COGKEY",
    bookName: "认知觉醒",
    cardPath: "读书卡片/apple-note.md",
    importedAt: "2026-08-16T00:00:00.000Z",
    status: "active",
    source: "apple",
    sourceBookId: "apple:asset:cog-1",
    quotePreview: "真正的觉醒是一种发自内心的渴望。"
  };

  const tvStatus = await env.service.inspectTauriViewStatus();
  check("TauriView 自动探测就绪", tvStatus.ready && tvStatus.libraryExists && tvStatus.annotationFileCount === 1);

  const tvParse = await env.service.loadTauriViewAuto();
  check("TauriView 读取解析成功", tvParse.validationError === null && tvParse.items.length === 4);

  const preview1 = await env.service.prepareImport(tvParse);
  check(
    "跨源预览分类准确：1 新增 · 2 待确认合并 · 1 完全相同自动跳过",
    preview1.summary.newCount === 1
      && preview1.summary.undecidedMergeCount === 2
      && preview1.summary.importedCount === 1
      && preview1.groups[0]?.appendSourceTag === true
  );

  // 未确认合并时强制执行必须拒绝
  let forcedErr = "";
  try {
    await env.service.executeImport({ parseResult: tvParse, groups: preview1.groups });
  } catch (err) {
    forcedErr = err instanceof Error ? err.message : String(err);
  }
  check("存在未决断跨源合并时 executeImport 拒绝执行", forcedErr.includes("跨源重叠"));

  // 确认合并决策：两条重叠均合并（局部重叠同时扩展原文）
  const mergeDecisions = {
    "tauriview:highlight:tv-b1:tv-h-note": { action: "merge" as const, updateQuote: false },
    "tauriview:highlight:tv-b1:tv-h-fuzzy": { action: "merge" as const, updateQuote: true }
  };
  const preview2 = env.service.buildPreviewWithGroups(tvParse, preview1.groups, mergeDecisions);
  const gate2 = evaluateImportConfirmation({
    summary: preview2.summary,
    classified: preview2.classified,
    groups: preview2.groups,
    ledger: env.service.getLedgerState(),
    books: env.books.listBooks()
  });
  check("确认合并决策后门禁放行（1 新增 + 2 合并）", gate2.allowed && gate2.newItemCount === 1 && gate2.mergeItemCount === 2);

  const execRes = await env.service.executeImport({
    parseResult: tvParse,
    groups: preview2.groups,
    mergeDecisions
  });
  eq("执行结果统计（1 新增 / 2 合并 / 1 跳过 / 0 失败）", [execRes.createdCount, execRes.mergedCount, execRes.skippedImported, execRes.failedItems.length], [1, 2, 1, 0]);
  check("书籍 source 已安全追加 TauriView 且保留 APPLE", (env.app.vault.contents.get("Books/《认知觉醒》.md") ?? "").includes("- APPLE\n  - TauriView"));
  const mergedNoteCard = env.app.vault.contents.get("读书卡片/apple-note.md") ?? "";
  check("合并填入批注到现有空批注卡且保留思考卡片正文", mergedNoteCard.includes("对抗避难趋易") && mergedNoteCard.includes("## 思考卡片"));
  const mergedFuzzyCard = env.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  check("局部重叠合并同步扩展原文并追加双端批注", mergedFuzzyCard.includes("只有内化才真正属于你") && mergedFuzzyCard.includes("Apple 原感悟") && mergedFuzzyCard.includes("TauriView 补充感悟"));

  // 再次导入 TauriView：全部命中已导入，不再出现待合并或新增
  const repeatPreview = await env.service.prepareImport(tvParse);
  eq("重复导入 TauriView 零新增零待合并（全部已导入跳过）", [repeatPreview.summary.newCount, repeatPreview.summary.undecidedMergeCount, repeatPreview.summary.importedCount], [0, 0, 4]);

  // 删除已合并的卡片：Apple + TauriView 双源同步进入墓碑，两者均不复活
  env.app.vault.removeFile("读书卡片/apple-note.md");
  await env.service.handleVaultFileDeleted("读书卡片/apple-note.md");
  const ledgerAfterDel = env.service.getLedgerState();
  check(
    "删除已合并卡片后双源 ID 同步写入墓碑",
    ledgerAfterDel.ignored.some((r) => r.sourceId === "apple:annotation:u-note")
      && ledgerAfterDel.ignored.some((r) => r.sourceId === "tauriview:highlight:tv-b1:tv-h-note")
  );
  const afterDelPreview = await env.service.prepareImport(tvParse);
  eq("删除后再次导入 TauriView 不复活（1 条进入 ignored）", afterDelPreview.summary.ignoredCount, 1);
}

// ---- P0-3：导入匹配无 key 旧书时先补齐 book_key 再绑定/写摘抄 ----
console.log("导入匹配无 key 旧书：补齐 book_key 后绑定");
{
  const oldBookPath = "Books/《无钥匙旧书》.md";
  const otherOldBookPath = "Books/《另一本无钥匙书》.md";
  const oldBookContent = [
    "---",
    "start: 2024/01/01",
    "name: 无钥匙旧书",
    "author:",
    "  - 旧书作者",
    "custom_keep: 保留未知字段",
    "custom_map:",
    "  nested: true",
    "---",
    "",
    "## 读书卡片",
    "",
    "旧书正文尾部保留",
    ""
  ].join("\n");
  const otherOldBookContent = [
    "---",
    "name: 另一本无钥匙书",
    "author:",
    "  - 另一位作者",
    "---",
    "",
    "另一本正文",
    ""
  ].join("\n");
  const legacyEmptyKeyCardPath = "读书卡片/旧空key卡.md";
  const legacyEmptyKeyCardContent = [
    "---",
    "created: 2024/01/01",
    "book_key:",
    "quote: 旧书已有摘抄",
    'book: "[[《无钥匙旧书》]]"',
    "insight:",
    "---",
    "",
    "旧卡正文保留",
    ""
  ].join("\n");
  const env = makeEnv({
    [oldBookPath]: oldBookContent,
    [otherOldBookPath]: otherOldBookContent,
    [legacyEmptyKeyCardPath]: legacyEmptyKeyCardContent
  });
  await env.service.init();
  const beforeBook = env.books.getBookByPath(oldBookPath)!;
  check(
    "无 key 旧书初始读取为缺失 key",
    beforeBook.bookKey === "" && beforeBook.bookKeyMissing === true,
    beforeBook.bookKey
  );
  const kindleText = [
    "无钥匙旧书 (旧书作者)",
    "- 您在位置 #10-20的标注 | 添加于 2024年2月1日 上午08:00:00",
    "无钥匙旧书里的新摘抄",
    "",
    "=========="
    ,
    "无钥匙旧书 (旧书作者)",
    "- 您在位置 #30-40的标注 | 添加于 2024年2月1日 上午09:00:00",
    "旧书已有摘抄",
    "",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(kindleText));
  const preview = await env.service.prepareImport(parseResult);
  const oldGroup = preview.groups.find((group) => group.sourceTitle === "无钥匙旧书")!;
  const bookAfterPrepare = env.app.vault.contents.get(oldBookPath) ?? "";
  const preparedKeyMatch = /^book_key: ([A-F0-9]{32})$/m.exec(bookAfterPrepare);
  check(
    "导入匹配唯一命中无 key 旧书并在预览匹配阶段补齐 32 位 hex book_key",
    oldGroup.action === "existing"
      && oldGroup.matchOrigin === "unique"
      && oldGroup.targetBookKey === preparedKeyMatch?.[1]
      && oldGroup.candidates.some((candidate) => candidate.bookKey === preparedKeyMatch?.[1]),
    JSON.stringify({ action: oldGroup.action, origin: oldGroup.matchOrigin, target: oldGroup.targetBookKey, key: preparedKeyMatch?.[1] })
  );
  check(
    "预览阶段补齐 key 保留旧书未知字段与正文",
    preparedKeyMatch !== null
      && bookAfterPrepare.includes("custom_keep: 保留未知字段")
      && bookAfterPrepare.includes("  nested: true")
      && bookAfterPrepare.endsWith("\n\n旧书正文尾部保留\n"),
    bookAfterPrepare
  );
  const gate = evaluateImportConfirmation({
    summary: preview.summary,
    classified: preview.classified,
    groups: preview.groups,
    ledger: env.service.getLedgerState(),
    books: env.books.listBooks()
  });
  check("补齐 key 后书目匹配门禁放行", gate.allowed, JSON.stringify(gate));
  const exec = await env.service.executeImport({
    parseResult,
    groups: preview.groups
  });
  const finalKey = preparedKeyMatch?.[1] ?? "";
  const importedCard = excerptList(env).find((excerpt) => excerpt.quote === "无钥匙旧书里的新摘抄")!;
  const cardContent = env.app.vault.contents.get(importedCard.path) ?? "";
  const ledgerState = env.service.getLedgerState();
  check(
    "导入绑定无 key 旧书后新摘抄使用补齐的真实 book_key（无空 key 摘抄）",
    exec.createdCount === 1
      && exec.skippedImported === 1
      && exec.failedItems.length === 0
      && importedCard.bookKey === finalKey
      && cardContent.includes(`book_key: ${finalKey}`)
      && !/^book_key:\s*$/m.test(cardContent),
    JSON.stringify({ created: exec.createdCount, failed: exec.failedItems, key: finalKey, cardKey: importedCard.bookKey })
  );
  check(
    "导入账本映射与 active 记录写入真实 book_key（不含临时 ref/空 key）",
    ledgerState.bookMappings.some((mapping) => mapping.sourceBookId.length > 0 && mapping.bookKey === finalKey)
      && Object.values(ledgerState.items).some((record) => record.bookKey === finalKey)
      && Object.values(ledgerState.items).filter((record) => record.bookKey === finalKey).length === 2
      && !ledgerState.bookMappings.some((mapping) => mapping.bookKey.startsWith("__keyless__:")),
    JSON.stringify({ mappings: ledgerState.bookMappings, items: ledgerState.items })
  );
  const legacyCardAfter = env.app.vault.contents.get(legacyEmptyKeyCardPath) ?? "";
  check(
    "导入基线匹配旧空 key 摘抄时补齐该卡 book_key 并保留正文/其余字段",
    legacyCardAfter.includes(`book_key: ${finalKey}`)
      && legacyCardAfter.includes("created: 2024/01/01")
      && legacyCardAfter.includes('book: "[[《无钥匙旧书》]]"')
      && legacyCardAfter.endsWith("\n\n旧卡正文保留\n"),
    legacyCardAfter
  );
  const otherAfter = env.app.vault.contents.get(otherOldBookPath) ?? "";
  check(
    "匹配并绑定无 key 旧书不会误补另一本无 key 旧书",
    !/^book_key:\s*[A-F0-9]{32}\s*$/m.test(otherAfter)
      && otherAfter.endsWith("\n\n另一本正文\n"),
    otherAfter
  );
}

// ---- Item 59 + Item 60 合并语义兼容：无 key 旧书 + 旧空 key 卡片走确认合并 ----
console.log("无 key 旧书与旧空 key 卡片合并兼容（补齐 key + 合并基线/冲突保护）");
{
  const oldBookPath = "Books/《无钥匙合并书》.md";
  const oldCardPath = "读书卡片/旧空key合并卡.md";
  const oldBookContent = [
    "---",
    "name: 无钥匙合并书",
    "author:",
    "  - 合并作者",
    "custom_keep: 合并保留",
    "---",
    "",
    "合并书正文保留",
    ""
  ].join("\n");
  const oldCardContent = [
    "---",
    "created: 2024/01/01",
    "book_key:",
    "quote: 合并原文",
    'book: "[[《无钥匙合并书》]]"',
    "insight:",
    "custom_card_field: 保留",
    "---",
    "",
    "旧合并卡正文保留",
    ""
  ].join("\n");
  const env = makeEnv({
    [oldBookPath]: oldBookContent,
    [oldCardPath]: oldCardContent
  });
  await env.service.init();
  const mergeKindleText = [
    "无钥匙合并书 (合并作者)",
    "- 您在位置 #1-2的标注 | 添加于 2024年2月2日 上午08:00:00",
    "合并原文",
    "",
    "==========",
    "无钥匙合并书 (合并作者)",
    "- 您在位置 #1-2的笔记 | 添加于 2024年2月2日 上午08:05:00",
    "新来源合并批注",
    "",
    "=========="
  ].join("\n");
  const parseResult = env.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(mergeKindleText));
  const preview = await env.service.prepareImport(parseResult);
  const mergeEntry = preview.classified.find((entry) => entry.bucket === "merge" && entry.overlap);
  const mergeBookKey = /^book_key: ([A-F0-9]{32})$/m.exec(env.app.vault.contents.get(oldBookPath) ?? "")?.[1] ?? "";
  check(
    "无 key 旧书 + 旧空 key 卡片预览识别为待确认合并且书籍已补齐 key",
    Boolean(mergeEntry)
      && mergeEntry!.overlap!.cardPath === oldCardPath
      && preview.summary.undecidedMergeCount === 1
      && /^[A-F0-9]{32}$/.test(mergeBookKey),
    JSON.stringify({ summary: preview.summary, key: mergeBookKey })
  );
  const mergeDecisions = {
    [mergeEntry!.item.sourceId]: { action: "merge" as const, updateQuote: false }
  };
  const preview2 = env.service.buildPreviewWithGroups(parseResult, preview.groups, mergeDecisions);
  const exec = await env.service.executeImport({
    parseResult,
    groups: preview2.groups,
    mergeDecisions
  });
  const cardAfter = env.app.vault.contents.get(oldCardPath) ?? "";
  const bookAfter = env.app.vault.contents.get(oldBookPath) ?? "";
  const ledgerAfter = env.service.getLedgerState();
  check(
    "确认合并后旧空 key 卡片补齐真实 book_key、保留未知字段/正文并写入批注",
    exec.failedItems.length === 0
      && exec.mergedCount === 1
      && cardAfter.includes(`book_key: ${mergeBookKey}`)
      && cardAfter.includes("custom_card_field: 保留")
      && cardAfter.includes("新来源合并批注")
      && cardAfter.endsWith("\n\n旧合并卡正文保留\n")
      && ledgerAfter.items[mergeEntry!.item.sourceId]?.bookKey === mergeBookKey,
    JSON.stringify({ exec, cardAfter, ledger: ledgerAfter.items })
  );
  check(
    "合并补齐卡片 key 不改旧书未知字段与正文",
    bookAfter.includes("custom_keep: 合并保留")
      && bookAfter.includes(`book_key: ${mergeBookKey}`)
      && bookAfter.endsWith("\n\n合并书正文保留\n"),
    bookAfter
  );
}

/* =====================================================================
   跨源合并失败重试 / 冲突保护 / 取消剩余 / 不重复建卡
   ===================================================================== */
console.log("跨源合并失败重试（保留合并决定 / 冲突保护 / 取消剩余 / 不重复建卡）");
{
  const env = makeEnv({
    "Books/《认知觉醒》.md": bookNote({ name: "认知觉醒", key: "COGKEY", author: "周岭", source: "APPLE" }),
    "读书卡片/apple-note.md": excerptNote({ bookKey: "COGKEY", quote: "真正的觉醒是一种发自内心的渴望。", book: "认知觉醒", insight: "" }),
    "读书卡片/apple-fuzzy.md": excerptNote({ bookKey: "COGKEY", quote: "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。", book: "认知觉醒", insight: "Apple 原感悟" })
  });
  await env.service.init();
  const retryText = [
    "认知觉醒 (周岭)",
    "- 您在位置 #10-12的标注 | 添加于 2026年12月20日 上午10:00:00",
    "真正的觉醒是一种发自内心的渴望。",
    "",
    "==========",
    "认知觉醒 (周岭)",
    "- 您在位置 #10-12的笔记 | 添加于 2026年12月20日 上午10:05:00",
    "Kindle 新来源批注",
    "",
    "==========",
    "认知觉醒 (周岭)",
    "- 您在位置 #20-25的标注 | 添加于 2026年12月20日 上午10:10:00",
    "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。只有内化才真正属于你。",
    "",
    "==========",
    "认知觉醒 (周岭)",
    "- 您在位置 #30-35的标注 | 添加于 2026年12月20日 上午10:15:00",
    "清晰力是把目标拆解到当下可执行的颗粒度。",
    "",
    "=========="
  ].join("\n");
  const retryParse = env.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(retryText));
  const retryNoteItem = retryParse.items.find((item) => item.quote === "真正的觉醒是一种发自内心的渴望。");
  const retryFuzzyItem = retryParse.items.find((item) => item.quote.startsWith("深度学习不是读更多的书"));
  const retryNewItem = retryParse.items.find((item) => item.quote.startsWith("清晰力"));
  check(
    "合并重试样例解析为 3 条（笔记并入同位置标注）",
    retryParse.items.length === 3
      && Boolean(retryNoteItem?.insight.includes("Kindle 新来源批注"))
      && Boolean(retryFuzzyItem)
      && Boolean(retryNewItem)
  );

  const retryPreview1 = await env.service.prepareImport(retryParse);
  check(
    "合并重试样例预览：1 新增 · 2 待确认合并 · 0 已导入",
    retryPreview1.summary.newCount === 1
      && retryPreview1.summary.undecidedMergeCount === 2
      && retryPreview1.summary.importedCount === 0
  );
  const retryDecisions = {
    [retryNoteItem!.sourceId]: { action: "merge" as const, updateQuote: false },
    [retryFuzzyItem!.sourceId]: { action: "merge" as const, updateQuote: true }
  };
  const retryPreview2 = env.service.buildPreviewWithGroups(retryParse, retryPreview1.groups, retryDecisions);

  // 首次执行：两条合并写入临时失败，新建卡片成功
  const realProcess = env.app.vault.process.bind(env.app.vault);
  const pendingFailPaths = new Set(["读书卡片/apple-note.md", "读书卡片/apple-fuzzy.md"]);
  env.app.vault.process = async (file, fn) => {
    if (pendingFailPaths.has(file.path)) {
      pendingFailPaths.delete(file.path);
      throw new Error(`temporary merge failure: ${file.path}`);
    }
    return realProcess(file, fn);
  };
  const firstExec = await env.service.executeImport({
    parseResult: retryParse,
    groups: retryPreview2.groups,
    mergeDecisions: retryDecisions
  });
  eq("首次执行：1 新增 / 0 合并 / 2 合并失败", [firstExec.createdCount, firstExec.mergedCount, firstExec.failedItems.length], [1, 0, 2]);
  const failedNote = firstExec.failedItems.find((entry) => entry.fileHint === "读书卡片/apple-note.md");
  const failedFuzzy = firstExec.failedItems.find((entry) => entry.fileHint === "读书卡片/apple-fuzzy.md");
  check(
    "失败合并项保留合并目标与用户决定元数据",
    failedNote?.merge?.overlap.cardPath === "读书卡片/apple-note.md"
      && failedNote?.merge.decision.action === "merge"
      && failedNote?.merge.decision.updateQuote === false
      && failedFuzzy?.merge?.overlap.cardPath === "读书卡片/apple-fuzzy.md"
      && failedFuzzy?.merge.decision.updateQuote === true
  );
  check(
    "首次执行合并失败不新建重复卡/不写合并 active 记录/不重复建书",
    countFiles(env, "读书卡片/") === 3
      && Object.keys(env.service.getLedgerState().items).length === 1
      && bookList(env).length === 1
  );

  // 重试：处理第 1 条合并后取消，第 2 条失败项应保留原合并元数据
  let cancelChecks = 0;
  const cancelledRetry = await env.service.retryFailedImport({
    result: firstExec,
    shouldCancel: () => {
      cancelChecks += 1;
      return cancelChecks >= 2;
    }
  });
  eq("取消重试：已完成 1 合并，保留剩余 1 条", [cancelledRetry.wasCancelled, cancelledRetry.mergedCount, cancelledRetry.failedItems.length, cancelledRetry.remainingOnCancel], [true, 1, 1, 1]);
  check(
    "取消重试保留剩余合并项的目标卡片与决定",
    cancelledRetry.failedItems[0]?.fileHint === "读书卡片/apple-fuzzy.md"
      && cancelledRetry.failedItems[0]?.merge?.overlap.cardPath === "读书卡片/apple-fuzzy.md"
      && cancelledRetry.failedItems[0]?.merge.decision.updateQuote === true
  );
  const noteAfterPartial = env.app.vault.contents.get("读书卡片/apple-note.md") ?? "";
  check(
    "取消重试已完成的合并已写入原卡片且不新增卡片",
    noteAfterPartial.includes("Kindle 新来源批注")
      && countFiles(env, "读书卡片/") === 3
      && cancelledRetry.createdCount === 1
  );

  // 目标卡片被本地修改后重试：阻断报错、不覆盖本地编辑、保留失败项
  const fuzzyOriginal = env.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  const fuzzyEdited = fuzzyOriginal
    .replace("quote: 深度学习不是读更多的书，而是把新知识与旧经验缝合起来。", "quote: 我在本地改写的原文")
    .replace("insight: Apple 原感悟", "insight: 我在本地改写的感悟");
  env.app.vault.addFile("读书卡片/apple-fuzzy.md", fuzzyEdited);
  const modifiedRetry = await env.service.retryFailedImport({ result: cancelledRetry });
  check(
    "目标卡片被本地修改后重试报错且不覆盖本地编辑",
    modifiedRetry.failedItems.length === 1
      && modifiedRetry.failedItems[0].error.includes("已被修改")
      && modifiedRetry.failedItems[0].merge?.overlap.cardPath === "读书卡片/apple-fuzzy.md"
      && modifiedRetry.failedItems[0].merge.decision.updateQuote === true
      && env.app.vault.contents.get("读书卡片/apple-fuzzy.md") === fuzzyEdited
      && modifiedRetry.mergedCount === 1
      && modifiedRetry.createdCount === 1
      && countFiles(env, "读书卡片/") === 3
      && !Object.hasOwn(env.service.getLedgerState().items, retryFuzzyItem!.sourceId)
  );

  // 目标卡片被删除后重试：阻断报错、不新建重复卡片、保留失败项
  env.app.vault.removeFile("读书卡片/apple-fuzzy.md");
  const deletedRetry = await env.service.retryFailedImport({ result: modifiedRetry });
  check(
    "目标卡片被删除后重试报错且不另建新卡",
    deletedRetry.failedItems.length === 1
      && deletedRetry.failedItems[0].error.includes("目标摘抄卡片不存在")
      && deletedRetry.failedItems[0].merge?.overlap.cardPath === "读书卡片/apple-fuzzy.md"
      && countFiles(env, "读书卡片/") === 2
      && deletedRetry.createdCount === 1
      && deletedRetry.mergedCount === 1
  );

  // 恢复原卡片后再次重试：按原合并决定完成，不新建重复卡片/书/来源记录
  env.app.vault.addFile("读书卡片/apple-fuzzy.md", fuzzyOriginal);
  const finalRetry = await env.service.retryFailedImport({ result: deletedRetry });
  const fuzzyFinal = env.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  const noteFinal = env.app.vault.contents.get("读书卡片/apple-note.md") ?? "";
  const finalLedger = env.service.getLedgerState();
  check(
    "恢复目标卡片后重试按原合并决定完成（不新建重复卡片/书）",
    finalRetry.failedItems.length === 0
      && finalRetry.createdCount === 1
      && finalRetry.mergedCount === 2
      && countFiles(env, "读书卡片/") === 3
      && bookList(env).length === 1
      && finalLedger.bookMappings.filter((mapping) => mapping.sourceBookId === retryFuzzyItem!.sourceBookId).length === 1
      && Object.keys(finalLedger.items).length === 3
  );
  check(
    "重试成功后合并内容写入原卡片并保留旧批注/思考卡片",
    fuzzyFinal.includes("只有内化才真正属于你")
      && fuzzyFinal.includes("Apple 原感悟")
      && noteFinal.includes("Kindle 新来源批注")
  );
  check(
    "重试成功后两个来源 ID 都绑定到原卡片路径",
    finalLedger.items[retryNoteItem!.sourceId]?.cardPath === "读书卡片/apple-note.md"
      && finalLedger.items[retryNoteItem!.sourceId]?.merged === true
      && finalLedger.items[retryFuzzyItem!.sourceId]?.cardPath === "读书卡片/apple-fuzzy.md"
      && finalLedger.items[retryFuzzyItem!.sourceId]?.merged === true
      && finalLedger.items[retryNewItem!.sourceId]?.cardPath !== "读书卡片/apple-note.md"
      && finalLedger.items[retryNewItem!.sourceId]?.cardPath !== "读书卡片/apple-fuzzy.md"
  );
}

/* =====================================================================
   首次执行合并冲突保护（预览后目标卡片被并发本地修改）
   ===================================================================== */
console.log("首次执行合并冲突保护（预览后目标卡片被本地修改）");
{
  const env = makeEnv({
    "Books/《认知觉醒》.md": bookNote({ name: "认知觉醒", key: "COGKEY", author: "周岭", source: "APPLE" }),
    "读书卡片/apple-note.md": excerptNote({ bookKey: "COGKEY", quote: "真正的觉醒是一种发自内心的渴望。", book: "认知觉醒", insight: "" })
  });
  await env.service.init();
  const conflictText = [
    "认知觉醒 (周岭)",
    "- 您在位置 #10-12的标注 | 添加于 2026年12月20日 上午10:00:00",
    "真正的觉醒是一种发自内心的渴望。",
    "",
    "==========",
    "认知觉醒 (周岭)",
    "- 您在位置 #10-12的笔记 | 添加于 2026年12月20日 上午10:05:00",
    "首次执行冲突测试批注",
    "",
    "=========="
  ].join("\n");
  const conflictParse = env.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(conflictText));
  const conflictPreview = await env.service.prepareImport(conflictParse);
  const conflictItem = conflictParse.items[0];
  check(
    "首次执行冲突样例预览为 1 条待确认合并",
    conflictPreview.summary.undecidedMergeCount === 1 && Boolean(conflictItem)
  );
  // 模拟 executeImport 内部预览之后、合并写入之前，目标卡片被并发本地修改
  const realReadSnapshot = env.excerpts.readExcerptEditSnapshot.bind(env.excerpts);
  let injectedLocalEdit = false;
  env.excerpts.readExcerptEditSnapshot = async (file) => {
    if (!injectedLocalEdit && file.path === "读书卡片/apple-note.md") {
      injectedLocalEdit = true;
      const current = env.app.vault.contents.get(file.path) ?? "";
      env.app.vault.addFile(file.path, current.replace("insight:", "insight: 并发本地编辑"));
    }
    return realReadSnapshot(file);
  };
  const conflictExec = await env.service.executeImport({
    parseResult: conflictParse,
    groups: conflictPreview.groups,
    mergeDecisions: { [conflictItem.sourceId]: { action: "merge", updateQuote: false } }
  });
  const conflictCard = env.app.vault.contents.get("读书卡片/apple-note.md") ?? "";
  check(
    "首次执行合并前校验预览基线，目标被修改时报错且不覆盖本地编辑",
    conflictExec.failedItems.length === 1
      && conflictExec.failedItems[0].error.includes("已被修改")
      && conflictExec.failedItems[0].merge?.overlap.cardPath === "读书卡片/apple-note.md"
      && conflictExec.mergedCount === 0
      && conflictCard.includes("并发本地编辑")
      && !conflictCard.includes("首次执行冲突测试批注")
      && countFiles(env, "读书卡片/") === 1
      && Object.keys(env.service.getLedgerState().items).length === 0
  );
}

/* =====================================================================
   首次执行冲突基线：必须使用用户确认预览时的快照（prepareImport → 修改/删除 → executeImport）
   ===================================================================== */
console.log("首次执行合并冲突基线（用户确认预览后修改/删除目标卡片）");
{
  const existingQuote = "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。";
  const incomingQuote = `${existingQuote}只有内化才真正属于你。`;
  const overwriteKindleText = [
    "认知觉醒 (周岭)",
    "- 您在位置 #20-25的标注 | 添加于 2026年12月20日 上午10:10:00",
    incomingQuote,
    "",
    "==========",
    "认知觉醒 (周岭)",
    "- 您在位置 #20-25的笔记 | 添加于 2026年12月20日 上午10:11:00",
    "新来源批注",
    "",
    "=========="
  ].join("\n");
  const makeFuzzyEnv = () => makeEnv({
    "Books/《认知觉醒》.md": bookNote({ name: "认知觉醒", key: "COGKEY", author: "周岭", source: "APPLE" }),
    "读书卡片/apple-fuzzy.md": excerptNote({ bookKey: "COGKEY", quote: existingQuote, book: "认知觉醒", insight: "Apple 原感悟" })
  });

  // A. 预览确认 replaceQuote 后，把仍 fuzzy 的原文末尾句号改叹号再执行：必须用预览基线拦截
  const envFuzzy = makeFuzzyEnv();
  await envFuzzy.service.init();
  const parseFuzzy = envFuzzy.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(overwriteKindleText));
  const fuzzyItem = parseFuzzy.items[0];
  const previewOld = await envFuzzy.service.prepareImport(parseFuzzy);
  const replaceDecisions = {
    [fuzzyItem.sourceId]: { action: "merge" as const, updateQuote: true, replaceQuote: true }
  };
  const confirmedPreview = envFuzzy.service.buildPreviewWithGroups(
    parseFuzzy,
    previewOld.groups,
    replaceDecisions
  );
  check(
    "预览确认 replaceQuote 合并基线为原始原文",
    confirmedPreview.classified[0]?.mergeDecision?.replaceQuote === false
      && confirmedPreview.classified[0]?.overlap?.existingQuote === existingQuote
      && confirmedPreview.classified[0]?.overlap?.incomingQuoteMoreComplete === true
  );
  const originalFuzzyCard = envFuzzy.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  const editedQuoteCard = originalFuzzyCard.replace(
    `quote: ${existingQuote}`,
    `quote: ${existingQuote.slice(0, -1)}！`
  );
  envFuzzy.app.vault.addFile("读书卡片/apple-fuzzy.md", editedQuoteCard);
  const frozenExec = await envFuzzy.service.executeImport({
    parseResult: parseFuzzy,
    groups: confirmedPreview.groups,
    mergeDecisions: replaceDecisions
  });
  const cardAfterFrozenExec = envFuzzy.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  check(
    "预览后仍 fuzzy 原文被改：首次执行按预览基线冲突失败且不整段替换本地叹号原文",
    frozenExec.failedItems.length === 1
      && frozenExec.failedItems[0].error.includes("已被修改")
      && frozenExec.failedItems[0].merge?.overlap.existingQuote === existingQuote
      && frozenExec.failedItems[0].merge.decision.updateQuote === true
      && frozenExec.mergedCount === 0
      && frozenExec.createdCount === 0
      && cardAfterFrozenExec === editedQuoteCard
      && cardAfterFrozenExec.includes("！")
      && !cardAfterFrozenExec.includes("只有内化才真正属于你")
      && countFiles(envFuzzy, "读书卡片/") === 1
      && Object.keys(envFuzzy.service.getLedgerState().items).length === 0
  );
  const frozenRetry = await envFuzzy.service.retryFailedImport({ result: frozenExec });
  check(
    "预览后修改的卡片在重试时仍按用户确认基线拦截",
    frozenRetry.failedItems.length === 1
      && frozenRetry.failedItems[0].error.includes("已被修改")
      && frozenRetry.failedItems[0].merge?.overlap.existingQuote === existingQuote
      && frozenRetry.mergedCount === 0
      && frozenRetry.createdCount === 0
      && envFuzzy.app.vault.contents.get("读书卡片/apple-fuzzy.md") === editedQuoteCard
      && countFiles(envFuzzy, "读书卡片/") === 1
      && Object.keys(envFuzzy.service.getLedgerState().items).length === 0
  );
  envFuzzy.app.vault.addFile("读书卡片/apple-fuzzy.md", originalFuzzyCard);
  const restoredFuzzyRetry = await envFuzzy.service.retryFailedImport({ result: frozenRetry });
  check(
    "恢复原卡片后重试按原确认决定完成合并且不新建重复卡",
    restoredFuzzyRetry.failedItems.length === 0
      && restoredFuzzyRetry.mergedCount === 1
      && countFiles(envFuzzy, "读书卡片/") === 1
      && (envFuzzy.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "").includes("只有内化才真正属于你")
  );

  // B. 预览后目标原文被改成完全不再 fuzzy：不得新建替代卡
  const envNotFuzzy = makeFuzzyEnv();
  await envNotFuzzy.service.init();
  const parseNotFuzzy = envNotFuzzy.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(overwriteKindleText));
  const notFuzzyItem = parseNotFuzzy.items[0];
  const notFuzzyPreview = await envNotFuzzy.service.prepareImport(parseNotFuzzy);
  const notFuzzyDecisions = {
    [notFuzzyItem.sourceId]: { action: "merge" as const, updateQuote: true }
  };
  const notFuzzyConfirmed = envNotFuzzy.service.buildPreviewWithGroups(
    parseNotFuzzy,
    notFuzzyPreview.groups,
    notFuzzyDecisions
  );
  const unrelatedCard = excerptNote({
    bookKey: "COGKEY",
    quote: "我本地改写成另一段完全不同的摘录内容。",
    book: "认知觉醒",
    insight: "本地新感悟"
  });
  envNotFuzzy.app.vault.addFile("读书卡片/apple-fuzzy.md", unrelatedCard);
  const notFuzzyExec = await envNotFuzzy.service.executeImport({
    parseResult: parseNotFuzzy,
    groups: notFuzzyConfirmed.groups,
    mergeDecisions: notFuzzyDecisions
  });
  check(
    "预览后目标不再是 fuzzy：因验收敛失败且不新建替代卡/不覆盖",
    notFuzzyExec.failedItems.length === 1
      && (notFuzzyExec.failedItems[0].error.includes("已变更")
        || notFuzzyExec.failedItems[0].error.includes("不再是同一合并目标"))
      && notFuzzyExec.failedItems[0].merge?.overlap.cardPath === "读书卡片/apple-fuzzy.md"
      && notFuzzyExec.failedItems[0].merge?.overlap.existingQuote === existingQuote
      && notFuzzyExec.mergedCount === 0
      && notFuzzyExec.createdCount === 0
      && notFuzzyExec.failedItems.length === 1
      && envNotFuzzy.app.vault.contents.get("读书卡片/apple-fuzzy.md") === unrelatedCard
      && countFiles(envNotFuzzy, "读书卡片/") === 1
      && Object.keys(envNotFuzzy.service.getLedgerState().items).length === 0
  );
  const notFuzzyRetry = await envNotFuzzy.service.retryFailedImport({ result: notFuzzyExec });
  check(
    "预览后改成非 fuzzy 的卡片在重试时仍按确认基线拦截且不新建",
    notFuzzyRetry.failedItems.length === 1
      && notFuzzyRetry.failedItems[0].error.includes("已被修改")
      && notFuzzyRetry.mergedCount === 0
      && notFuzzyRetry.createdCount === 0
      && envNotFuzzy.app.vault.contents.get("读书卡片/apple-fuzzy.md") === unrelatedCard
      && countFiles(envNotFuzzy, "读书卡片/") === 1
      && Object.keys(envNotFuzzy.service.getLedgerState().items).length === 0
  );

  // C. 预览后目标卡片被删除：冲突失败且不新建替代卡
  const envDeleted = makeFuzzyEnv();
  await envDeleted.service.init();
  const parseDeleted = envDeleted.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(overwriteKindleText));
  const deletedItem = parseDeleted.items[0];
  const deletedPreview = await envDeleted.service.prepareImport(parseDeleted);
  const deletedDecisions = {
    [deletedItem.sourceId]: { action: "merge" as const, updateQuote: true }
  };
  const deletedConfirmed = envDeleted.service.buildPreviewWithGroups(
    parseDeleted,
    deletedPreview.groups,
    deletedDecisions
  );
  envDeleted.app.vault.removeFile("读书卡片/apple-fuzzy.md");
  const deletedExec = await envDeleted.service.executeImport({
    parseResult: parseDeleted,
    groups: deletedConfirmed.groups,
    mergeDecisions: deletedDecisions
  });
  check(
    "预览后删除目标卡：首次执行冲突失败且不新建替代卡",
    deletedExec.failedItems.length === 1
      && deletedExec.failedItems[0].error.includes("目标摘抄卡片不存在")
      && deletedExec.failedItems[0].merge?.overlap.cardPath === "读书卡片/apple-fuzzy.md"
      && deletedExec.failedItems[0].merge?.overlap.existingQuote === existingQuote
      && deletedExec.mergedCount === 0
      && deletedExec.createdCount === 0
      && countFiles(envDeleted, "读书卡片/") === 0
      && envDeleted.app.vault.getAbstractFileByPath("读书卡片/apple-fuzzy.md") === null
      && Object.keys(envDeleted.service.getLedgerState().items).length === 0
  );
  const deletedRetry2 = await envDeleted.service.retryFailedImport({ result: deletedExec });
  check(
    "预览后删除目标卡的重试仍失败且不新建",
    deletedRetry2.failedItems.length === 1
      && deletedRetry2.failedItems[0].error.includes("目标摘抄卡片不存在")
      && deletedRetry2.mergedCount === 0
      && deletedRetry2.createdCount === 0
      && countFiles(envDeleted, "读书卡片/") === 0
      && Object.keys(envDeleted.service.getLedgerState().items).length === 0
  );

  // D. 显式 confirmedPreview（UI 确认快照）优先于执行前被重新计算的快照
  const envExplicit = makeFuzzyEnv();
  await envExplicit.service.init();
  const parseExplicit = envExplicit.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(overwriteKindleText));
  const explicitItem = parseExplicit.items[0];
  const explicitPreviewOld = await envExplicit.service.prepareImport(parseExplicit);
  const explicitDecisions = {
    [explicitItem.sourceId]: { action: "merge" as const, updateQuote: true, replaceQuote: true }
  };
  const explicitConfirmed = envExplicit.service.buildPreviewWithGroups(
    parseExplicit,
    explicitPreviewOld.groups,
    explicitDecisions
  );
  const explicitOriginalCard = envExplicit.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  envExplicit.app.vault.addFile(
    "读书卡片/apple-fuzzy.md",
    explicitOriginalCard.replace(`quote: ${existingQuote}`, `quote: ${existingQuote.slice(0, -1)}！`)
  );
  // 模拟执行前若有重算预览（服务快照被刷新为新基线），首次执行仍须优先使用 UI 传入的确认快照
  envExplicit.service.buildPreviewWithGroups(parseExplicit, explicitConfirmed.groups, explicitDecisions);
  const explicitExec = await envExplicit.service.executeImport({
    parseResult: parseExplicit,
    groups: explicitConfirmed.groups,
    mergeDecisions: explicitDecisions,
    confirmedPreview: explicitConfirmed
  });
  const explicitCardAfter = envExplicit.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  check(
    "显式传入 UI 确认快照时首次执行仍按确认基线拦截（不被执行前重算覆盖）",
    explicitExec.failedItems.length === 1
      && explicitExec.failedItems[0].error.includes("已被修改")
      && explicitExec.mergedCount === 0
      && explicitCardAfter.includes("！")
      && !explicitCardAfter.includes("只有内化才真正属于你")
      && countFiles(envExplicit, "读书卡片/") === 1
  );

  // E. 预览后目标卡片 book_key 被改：即使 quote/insight 未变也必须拦截
  const envBookKey = makeFuzzyEnv();
  await envBookKey.service.init();
  const parseBookKey = envBookKey.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(overwriteKindleText));
  const bookKeyItem = parseBookKey.items[0];
  const bookKeyPreview = await envBookKey.service.prepareImport(parseBookKey);
  const bookKeyDecisions = {
    [bookKeyItem.sourceId]: { action: "merge" as const, updateQuote: true }
  };
  const bookKeyConfirmed = envBookKey.service.buildPreviewWithGroups(
    parseBookKey,
    bookKeyPreview.groups,
    bookKeyDecisions
  );
  const originalBookKeyCard = envBookKey.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  const changedBookKeyCard = originalBookKeyCard.replace("book_key: COGKEY", "book_key: OTHERKEY");
  envBookKey.app.vault.addFile("读书卡片/apple-fuzzy.md", changedBookKeyCard);
  const bookKeyExec = await envBookKey.service.executeImport({
    parseResult: parseBookKey,
    groups: bookKeyConfirmed.groups,
    mergeDecisions: bookKeyDecisions
  });
  check(
    "预览后目标卡片 book_key 变化时首次执行拦截且不覆盖",
    bookKeyExec.failedItems.length === 1
      && (bookKeyExec.failedItems[0].error.includes("书目归属已变更")
        || bookKeyExec.failedItems[0].error.includes("已变更"))
      && bookKeyExec.mergedCount === 0
      && bookKeyExec.createdCount === 0
      && envBookKey.app.vault.contents.get("读书卡片/apple-fuzzy.md") === changedBookKeyCard
      && countFiles(envBookKey, "读书卡片/") === 1
      && Object.keys(envBookKey.service.getLedgerState().items).length === 0
  );
}

/* =====================================================================
   合并覆盖语义：非包含 fuzzy 默认保留原文，显式确认后才替换
   ===================================================================== */
console.log("合并覆盖语义（非包含 fuzzy 默认保留原文 / 显式确认后才替换）");
{
  const existingQuote = "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。";
  const incomingQuote = "深度学习不是读更多的书，而是把新知识与旧经验融合起来，并持续复盘。";
  const makeOverwriteEnv = () => makeEnv({
    "Books/《认知觉醒》.md": bookNote({ name: "认知觉醒", key: "COGKEY", author: "周岭", source: "APPLE" }),
    "读书卡片/apple-fuzzy.md": excerptNote({ bookKey: "COGKEY", quote: existingQuote, book: "认知觉醒", insight: "Apple 原感悟" })
  });
  const overwriteText = [
    "认知觉醒 (周岭)",
    "- 您在位置 #20-25的标注 | 添加于 2026年12月20日 上午10:10:00",
    incomingQuote,
    "",
    "==========",
    "认知觉醒 (周岭)",
    "- 您在位置 #20-25的笔记 | 添加于 2026年12月20日 上午10:11:00",
    "新来源批注",
    "",
    "=========="
  ].join("\n");

  const envSafe = makeOverwriteEnv();
  await envSafe.service.init();
  const parseSafe = envSafe.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(overwriteText));
  const previewSafe = await envSafe.service.prepareImport(parseSafe);
  const itemSafe = parseSafe.items[0];
  check(
    "非包含 fuzzy 重叠默认不勾选替换原文",
    previewSafe.classified[0]?.overlap?.kind === "fuzzy-quote"
      && previewSafe.classified[0]?.overlap?.incomingQuoteMoreComplete === false
      && previewSafe.classified[0]?.overlap?.incomingQuoteReplacesExisting === true
      && previewSafe.classified[0]?.mergeDecision?.updateQuote === false
      && previewSafe.classified[0]?.mergeDecision?.replaceQuote === false
  );
  const safeExec = await envSafe.service.executeImport({
    parseResult: parseSafe,
    groups: previewSafe.groups,
    mergeDecisions: { [itemSafe.sourceId]: { action: "merge", updateQuote: true } }
  });
  const safeCard = envSafe.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  check(
    "未显式确认替换时默认保留现有原文，只追加批注",
    safeExec.mergedCount === 1
      && safeExec.mergedItems[0]?.updatedQuote === false
      && safeExec.mergedItems[0]?.updatedInsight === true
      && safeCard.includes(`quote: ${existingQuote}`)
      && safeCard.includes("Apple 原感悟")
      && safeCard.includes("新来源批注")
      && countFiles(envSafe, "读书卡片/") === 1
  );

  const envReplace = makeOverwriteEnv();
  await envReplace.service.init();
  const parseReplace = envReplace.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(overwriteText));
  const previewReplace = await envReplace.service.prepareImport(parseReplace);
  const itemReplace = parseReplace.items[0];
  const replaceExec = await envReplace.service.executeImport({
    parseResult: parseReplace,
    groups: previewReplace.groups,
    mergeDecisions: {
      [itemReplace.sourceId]: { action: "merge", updateQuote: true, replaceQuote: true }
    }
  });
  const replaceCard = envReplace.app.vault.contents.get("读书卡片/apple-fuzzy.md") ?? "";
  check(
    "显式确认 replaceQuote 后才整段替换原文并保留旧批注",
    replaceExec.mergedCount === 1
      && replaceExec.mergedItems[0]?.updatedQuote === true
      && replaceExec.mergedItems[0]?.updatedInsight === true
      && replaceCard.includes(incomingQuote)
      && !replaceCard.includes(`quote: ${existingQuote}`)
      && replaceCard.includes("Apple 原感悟")
      && replaceCard.includes("新来源批注")
      && countFiles(envReplace, "读书卡片/") === 1
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} import pipeline test(s) failed`);
  process.exit(1);
}
console.log("all import pipeline tests passed");
