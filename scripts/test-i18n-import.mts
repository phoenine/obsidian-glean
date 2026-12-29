/**
 * Item 107 中英文本地化批次 C（导入视图 import-view 与导入链路文案）测试：
 * - 新增 import.* 字典 key 完整、zh/en 一一对应、占位符一致、英文无中文与内部术语；
 * - 英文 locale 下导入视图关键界面渲染（来源选择 / Kindle / Apple Books / TauriView 步骤、
 *   书目匹配、数据预览与跨源合并决策、批量进度与结果、账本管理与清除确认弹窗）；
 * - 导入链路服务与工具错误/提示英文输出（Kindle / TauriView / Apple 权限与副本 / 书目匹配 / 账本错误）；
 * - 数据格式与存储值在英文 locale 下不变（frontmatter 状态/来源标记、账本结构、合并分隔标记 [来自 …]、
 *   摘抄文件名规则、来源标记常量），并验证 [来自 …] 仅本地化显示前缀；
 * - 源码与样式静态约束：import-view 无硬编码中文、导入视图英文换行样式限定 .zz-imp-shell 且零 !important。
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { App, Notice } from "./mocks/obsidian-mock.ts";
import { MockDocument, MockElement } from "./mocks/dom-mock.ts";
import { normalizeSettings } from "../src/settings.ts";
import { zh } from "../src/i18n/zh.ts";
import { en } from "../src/i18n/en.ts";
import { getCurrentLocale, setLanguage, setLanguageFromSettings, t, translate } from "../src/i18n/index.ts";
import { BOOK_STATUS_OPTIONS } from "../src/constants.ts";
import { statusLabel } from "../src/i18n/labels.ts";
import { ImportWorkspace, type ImportWorkspaceHost } from "../src/ui/import-view.ts";
import { ImportConfirmModal } from "../src/ui/import-confirm-modal.ts";
import { ImportService } from "../src/services/import-service.ts";
import { ImportStateStore } from "../src/services/import-state-store.ts";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { emptyImportState, ignoredReasonLabel, normalizeImportState, recordActiveItem, serializeImportState } from "../src/utils/import-ledger.ts";
import { summarizeQuote } from "../src/utils/import-normalize.ts";
import { parseKindleClippings } from "../src/utils/kindle-import.ts";
import { parseTauriViewDataset } from "../src/utils/tauriview-import.ts";
import { mapAppleBooksSqlite, validateAppleBooksSchema } from "../src/utils/apple-import.ts";
import { readAppleBooksCopy, stageAppleBooksCopy } from "../src/services/apple-books-reader.ts";
import {
  buildAppleMissingErrorResult,
  buildApplePermissionErrorResult,
  inspectAppleAccessStatus,
  readAppleTmpCopy
} from "../src/services/apple-books-access.ts";
import {
  inspectTauriViewStatus,
  readTauriViewDirectory,
  readTauriViewSelectedFiles
} from "../src/services/tauriview-reader.ts";
import { buildAppleManualCopyCommand } from "../src/utils/apple-access.ts";
import {
  buildAuthorHintFor,
  buildImportBookGroups,
  forbiddenNewBookNameReason,
  newBookNameError,
  presentCandidateButtons
} from "../src/utils/book-match.ts";
import {
  buildImportPreview,
  describeImportLedgerWork,
  evaluateImportConfirmation,
  evaluateMatchingNextGate,
  mergeInsightText,
  mergeQuoteText,
  planImportFileNames
} from "../src/utils/import-preview.ts";
import { renderInsightRich } from "../src/utils/insight-markdown.ts";
import { localizeImportStoredText } from "../src/i18n/import-labels.ts";
import { IMPORT_STORAGE_TEXT, formatKindleStorageLocationLabel } from "../src/utils/import-storage-text.ts";
import { importSourceBookTag, importSourceLabel } from "../src/utils/import-types.ts";
import type {
  ClassifiedImportItem,
  ImportBookGroup,
  ImportExecutionResult,
  ImportParseResult,
  ImportParsedItem,
  ImportPreviewSummary
} from "../src/utils/import-types.ts";
import type { ZhaiZhaiSettings } from "../src/types.ts";

// 测试 bundle 输出 ESM；为延迟加载的 Node 内置模块提供 require（Obsidian 桌面端为 CJS 原生 require）
if (typeof (globalThis as unknown as { require?: unknown }).require !== "function") {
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

const CJK_RE = /[\u4e00-\u9fff]/;

function hasCjk(text: string): boolean {
  return CJK_RE.test(text);
}

function placeholderSignature(text: string): string {
  return [...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]).sort().join(",");
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 24; i += 1) await Promise.resolve();
}

function resetZh(): void {
  setLanguageFromSettings({ language: "auto" });
  setLanguage("zh");
  setLanguageFromSettings({ language: "auto" });
}

function placeGlobals(doc: MockDocument): void {
  const globals = globalThis as unknown as {
    document: unknown;
    HTMLElement: unknown;
    Option: unknown;
    window: unknown;
  };
  globals.document = doc;
  globals.HTMLElement = MockElement;
  globals.Option = class MockOption {
    text: string;
    textContent: string;
    value: string;
    constructor(text = "", value = "") {
      this.text = String(text);
      this.textContent = String(text);
      this.value = String(value);
    }
  };
  globals.window = doc.defaultView;
}

const FIXED_NOW = new Date(2024, 0, 2, 10, 0, 0);

function makeSettings(overrides: Partial<ZhaiZhaiSettings> = {}): ZhaiZhaiSettings {
  return {
    language: "en",
    booksFolder: "Books",
    excerptsFolder: "Excerpts",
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

function makeImportEnv(
  overrides: Partial<ZhaiZhaiSettings> = {},
  options: Record<string, unknown> = {},
  files: Record<string, string> = {}
) {
  const app = new App(files);
  const settings = makeSettings(overrides);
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
      platform: { isMacOS: true, isDesktop: true },
      ...options
    }
  );
  return { app, settings, books, excerpts, service };
}

function makeItem(overrides: Partial<ImportParsedItem> = {}): ImportParsedItem {
  return {
    sourceId: "s-1",
    source: "kindle",
    sourceBookId: "b-1",
    sourceBookTitle: "Atomic Habits",
    quote: "Small habits compound over time.",
    insight: "",
    sourceDate: FIXED_NOW,
    createdText: "2024/01/02",
    filenameStamp: "2024-01-02-10-00-00",
    extra: { mergedNoteCount: 0, mergedOverlapCount: 0 },
    sourceHash: "hash-1",
    matchText: "Small habits compound over time.",
    ...overrides
  };
}

function baseParseSummary() {
  return {
    rawCount: 0,
    validCount: 0,
    skippedCount: 0,
    skippedByCategory: {},
    mergedNotes: 0,
    mergedOverlaps: 0,
    mergedHighlights: 0,
    unstableIdCount: 0,
    orphanCount: 0,
    unknownMetaCount: 0,
    cloudOnlyCount: 0,
    dateFallbackCount: 0
  };
}

function makeParseResult(overrides: Partial<ImportParseResult> = {}): ImportParseResult {
  return {
    source: "kindle",
    fileName: "My Clippings.txt",
    fileMeta: "1.0 KB · UTF-8",
    checks: [],
    books: [],
    items: [],
    skippedRecords: [],
    summary: baseParseSummary(),
    validationError: null,
    ...overrides
  };
}

function emptyLedgerState() {
  return {
    version: 1 as const,
    updatedAt: "",
    bookMappings: [],
    items: {},
    ignored: [],
    skippedBooks: [],
    runs: []
  };
}

interface WorkspaceFixtureOptions {
  ledgerState?: ReturnType<typeof emptyLedgerState>;
  summary?: Record<string, unknown>;
  loadError?: string | null;
}

function makeWorkspace(doc: MockDocument, options: WorkspaceFixtureOptions = {}) {
  const app = new App({});
  const ledgerState = options.ledgerState ?? emptyLedgerState();
  const summary = options.summary ?? {
    totalActive: 3,
    mappingCount: 1,
    ignoredCount: 2,
    skippedBookCount: 0,
    lastRun: {
      id: "run-1",
      at: "2026/12/24 10:00",
      source: "kindle",
      fileLabel: "My Clippings.txt",
      createdCount: 2,
      createdBooks: 1,
      skippedImported: 0,
      skippedIgnored: 0,
      skippedInvalid: 0,
      failedCount: 0
    },
    filePath: ".obsidian/plugins/zhaizhai/import-state.json",
    loadError: null
  };
  const calls = {
    cleared: [] as string[][],
    restored: [] as string[][],
    unlinked: [] as Array<[string, string]>,
    openedBook: [] as Array<[string, string | undefined]>
  };
  const plugin = {
    app,
    settings: { excerptsFolder: "Excerpts", defaultStatus: "在读", language: "en" },
    books: { listBooks: () => [] },
    imports: {
      summary: () => summary,
      isAppleImportSupported: () => true,
      isTauriViewAutoSupported: () => true,
      getLedgerState: () => ledgerState,
      getLoadError: () => options.loadError ?? null,
      inspectAppleAccessStatus: async () => ({
        supported: true,
        booksRunning: false,
        sourceStatus: "ok",
        sourceDetail: "Found databases",
        tmpCopyDir: "/tmp/zhaizhai-apple-books",
        tmpCopyReady: false,
        tmpCopyDetail: "No copy yet"
      }),
      inspectTauriViewStatus: async () => ({
        supported: true,
        ready: true,
        resolvedDir: "/tmp/tauriview/books",
        libraryExists: true,
        annotationFileCount: 2,
        lastModifiedText: "2026/12/24 10:00",
        detail: "Detected library.json and annotation files"
      }),
      openApplePrivacySettings: async () => undefined,
      clearIgnored: async (ids: string[]) => {
        calls.cleared.push([...ids]);
        return ids.length;
      },
      restoreIgnored: async (ids: string[]) => {
        calls.restored.push([...ids]);
        return ids.length;
      },
      unlinkBookMapping: async (source: string, sourceBookId: string) => {
        calls.unlinked.push([source, sourceBookId]);
        return true;
      },
      executeImport: async () => null,
      retryFailedImport: async () => null,
      parseKindleFile: () => makeParseResult(),
      prepareImport: async () => null,
      buildPreviewWithGroups: () => null,
      refreshPreviewWithGroups: async () => null,
      loadTauriViewAuto: async () => makeParseResult({ source: "tauriview" }),
      loadTauriViewDirectory: async () => makeParseResult({ source: "tauriview" }),
      loadTauriViewSelection: async () => makeParseResult({ source: "tauriview" }),
      loadAppleAuto: async () => makeParseResult({ source: "apple" }),
      loadAppleTmpCopy: async () => makeParseResult({ source: "apple" })
    }
  };
  const host = {
    plugin,
    requestRender: () => undefined,
    openBook: (bookKey: string, bookPath?: string) => calls.openedBook.push([bookKey, bookPath]),
    returnTo: () => undefined
  } as unknown as ImportWorkspaceHost;
  const workspace = new ImportWorkspace(host);
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const paint = (): MockElement => {
    container.empty();
    workspace.render(container as unknown as HTMLElement);
    return container;
  };
  return { workspace, plugin, host, calls, ledgerState, container, paint };
}

function findButton(root: MockElement, text: string): MockElement | undefined {
  return root.querySelectorAll("button").find((button) => button.textContent.trim() === text);
}

/* =====================================================================
   1. import.* 字典完整性与英文约束
   ===================================================================== */
console.log("import.* 字典完整性与英文约束");
{
  resetZh();
  const importZhKeys = Object.keys(zh).filter((key) => key.startsWith("import.")).sort();
  const importEnKeys = Object.keys(en).filter((key) => key.startsWith("import.")).sort();
  check(
    "新增 import.* 字典 key 在 zh / en 一一对应且数量充足",
    importZhKeys.length > 800 && importZhKeys.join("\n") === importEnKeys.join("\n"),
    `zh=${importZhKeys.length} en=${importEnKeys.length}`
  );
  check(
    "import.* 全部非空且英文不含中文字符",
    importZhKeys.every((key) => {
      const value = en[key as keyof typeof en];
      return typeof value === "string" && value.trim().length > 0 && !hasCjk(value);
    }),
    importZhKeys.filter((key) => hasCjk(en[key as keyof typeof en])).join(", ")
  );
  check(
    "import.* zh / en 占位符集合逐 key 一致",
    importZhKeys.every((key) => placeholderSignature(zh[key as keyof typeof zh]) === placeholderSignature(en[key as keyof typeof en])),
    importZhKeys.filter((key) => placeholderSignature(zh[key as keyof typeof zh]) !== placeholderSignature(en[key as keyof typeof en])).join(", ")
  );
  const forbiddenTerms = ["frontmatter", "callout", "mtime", "schema", "book_key", "insight", "zhaizhai-book"];
  const termHits = importZhKeys.filter((key) =>
    forbiddenTerms.some((term) => en[key as keyof typeof en].toLowerCase().includes(term))
  );
  check("import.* 英文文案不含内部实现术语", termHits.length === 0, termHits.join(", "));
  setLanguage("en");
  check(
    "import.* 核心术语统一：高亮导入 / 账本 / 跨源合并 / 英文确认弹窗文案",
    t("import.view.titleWizard") === "Import highlights"
      && t("import.view.ledgerUnavailable") === "Import ledger unavailable:"
      && t("import.view.overlap.pill") === "Cross-source overlap"
      && t("importConfirm.cancel") === "Cancel"
      && t("importConfirm.confirm") === "Clear"
  );
  resetZh();
}

/* =====================================================================
   2. 导入视图英文渲染：Step 1 来源选择与 Step 2 三种来源
   ===================================================================== */
console.log("导入视图英文渲染：来源选择与读取校验步骤");
{
  resetZh();
  setLanguage("en");
  const doc = new MockDocument();
  placeGlobals(doc);
  const fx = makeWorkspace(doc);
  const root = fx.paint();
  const text = root.textContent;
  const stepLabels = root.querySelectorAll(".zz-imp-step").map((step) => step.textContent.trim().replace(/^[0-9]+/, ""));
  const sourceTitles = root.querySelectorAll(".zz-imp-source-title").map((title) => title.textContent);
  const sourceActions = root.querySelectorAll(".zz-imp-source-card button").map((button) => button.textContent.trim());
  const statLabels = root.querySelectorAll(".zz-imp-ledger-stat-label").map((el) => el.textContent);
  check(
    "en Step 1：标题 / 格式说明 pill / 五步步骤条 / 导入步骤 aria 为英文",
    root.querySelector(".zz-imp-page-title")?.textContent === "Import highlights"
      && root.querySelector(".zz-imp-pill-schema")?.textContent?.includes("No format changes · ledger kept in plugin folder") === true
      && stepLabels.join(",") === "Choose source,Read & validate,Match books,Preview data,Import results"
      && root.querySelector(".zz-imp-stepper")?.getAttribute("aria-label") === "Import steps",
    `${root.querySelector(".zz-imp-page-title")?.textContent} | ${stepLabels.join(" | ")}`
  );
  check(
    "en Step 1：来源卡标题 / 操作按钮为英文，且已移除本地优先与版本范围长文案",
    sourceTitles.join("|") === "Kindle local file (My Clippings.txt)|Apple Books local highlights (macOS)|TauriView local library"
      && sourceActions.join("|") === "Choose Kindle import|Choose Apple Books import|Choose TauriView import"
      && !text.includes("Strictly local-first")
      && !text.includes("Current scope:")
      && !text.includes("WeRead and Readwise CSV are not supported yet.")
      && root.querySelector(".zz-imp-intro-head p") === null,
    `${sourceTitles.join(" | ")} / ${sourceActions.join(" | ")}`
  );
  check(
    "en Step 1：账本统计标签与来源标记提示为英文（来源标记值仍为 Kindle/APPLE/TauriView）",
    statLabels.includes("Total imported")
      && statLabels.includes("Saved book mappings")
      && statLabels.includes("Ignored / deleted")
      && statLabels.includes("Last import")
      && text.includes("New book source tag:")
      && root.querySelectorAll(".zz-imp-source-hint code").map((el) => el.textContent).join(",") === "Kindle,APPLE,TauriView",
    statLabels.join(" | ")
  );
  check("en Step 1 页面无残留中文", !hasCjk(text), text);

  // 点击 Kindle 来源进入 Step 2
  findButton(root, "Choose Kindle import")?.click();
  const kindleRoot = fx.paint();
  const kindleText = kindleRoot.textContent;
  check(
    "en Kindle Step 2：标题 / 拖拽区 / 使用说明 / 底部按钮为英文",
    kindleRoot.querySelectorAll(".zz-imp-panel-title").map((el) => el.textContent).includes("Choose the local My Clippings.txt file")
      && kindleText.includes("Drag My Clippings.txt here, or click to choose a local file")
      && kindleText.includes("Get the local Kindle clippings file")
      && kindleText.includes("Copy My Clippings.txt over USB")
      && findButton(kindleRoot, "Choose local My Clippings.txt") !== undefined
      && findButton(kindleRoot, "Back") !== undefined
      && findButton(kindleRoot, "Next: match books") !== undefined
      && kindleText.includes("Choose a local file first.")
      && !hasCjk(kindleText),
    kindleText
  );

  // 返回 Step 1 选择 Apple Books
  findButton(kindleRoot, "Back")?.click();
  const step1Again = fx.paint();
  findButton(step1Again, "Choose Apple Books import")?.click();
  await flushMicrotasks();
  const appleRoot = fx.paint();
  const appleText = appleRoot.textContent;
  check(
    "en Apple Step 2：标题 / 模式切换 / 授权说明 / 校验区与按钮为英文",
    appleRoot.querySelector(".zz-imp-panel-title")?.textContent === "Apple Books highlight import (macOS · EPUB only)"
      && appleRoot.querySelector(".zz-imp-apple-mode-seg")?.getAttribute("aria-label") === "Apple Books read method"
      && appleText.includes("Auto read (needs permission)")
      && appleText.includes("Manual read (/tmp)")
      && appleText.includes("Read Apple Books data")
      && appleText.includes("Open System Settings to grant access")
      && appleText.includes("Validation result")
      && appleText.includes("Re-check / refresh permission")
      && appleText.includes("Apple Books data detected. Click \"Read Apple Books data\" to start the read-only check")
      && !hasCjk(appleText),
    appleText
  );
  check(
    "en Apple 手动复制命令输出英文提示且仍为只读 /tmp 目标命令",
    buildAppleManualCopyCommand().includes("DST='/tmp/zhaizhai-apple-books';")
      && buildAppleManualCopyCommand().includes("Cannot read the Apple Books database")
      && buildAppleManualCopyCommand().includes("Complete Apple Books database files")
      && buildAppleManualCopyCommand().includes("Copy failed: $f")
      && buildAppleManualCopyCommand().includes("Return to Glean and click Read database copy from /tmp")
      && !hasCjk(buildAppleManualCopyCommand())
  );
  const manualBtn = appleRoot.querySelectorAll(".zz-imp-seg-btn").find((button) => button.textContent.trim() === "Manual read (/tmp)");
  manualBtn?.click();
  await flushMicrotasks();
  const appleManualRoot = fx.paint();
  const appleManualText = appleManualRoot.textContent;
  check(
    "en Apple 手动模式：说明 / 复制命令 / 读取按钮 / 副本提示为英文",
    appleManualText.includes("/tmp/zhaizhai-apple-books")
      && appleManualText.includes("Copy command")
      && appleManualText.includes("Read database copy from /tmp")
      && appleManualRoot.querySelector(".zz-imp-command-box code")?.textContent?.includes("Cannot read the Apple Books database") === true
      && appleManualText.includes("No valid copy found in /tmp/zhaizhai-apple-books/ yet")
      && !hasCjk(appleManualText),
    appleManualText
  );

  // 返回 Step 1 选择 TauriView
  findButton(appleManualRoot, "Back")?.click();
  const step1Third = fx.paint();
  findButton(step1Third, "Choose TauriView import")?.click();
  await flushMicrotasks();
  const tvRoot = fx.paint();
  const tvText = tvRoot.textContent;
  check(
    "en TauriView Step 2（自动探测）：标题 / 模式 / 状态 / 路径 placeholder / 按钮为英文",
    tvRoot.querySelector(".zz-imp-panel-title")?.textContent === "Read the TauriView local library"
      && tvText.includes("Auto-detect local folder")
      && tvText.includes("Choose folder / JSON manually")
      && tvText.includes("Local library detected")
      && tvText.includes("Detected library.json and annotation files · last modified 2026/12/24 10:00. No need to quit TauriView")
      && tvRoot.querySelector(".zz-imp-tv-custom-row input")?.getAttribute("placeholder")
        === "Optional: enter a custom TauriView books folder path (leave empty to use the default path)"
      && findButton(tvRoot, "Detect again") !== undefined
      && findButton(tvRoot, "Read and validate") !== undefined
      && tvText.includes("Read and validate the TauriView library first")
      && !hasCjk(tvText),
    tvText
  );
  const tvManualBtn = tvRoot.querySelectorAll(".zz-imp-seg-btn").find((button) => button.textContent.trim() === "Choose folder / JSON manually");
  tvManualBtn?.click();
  const tvManualRoot = fx.paint();
  const tvManualText = tvManualRoot.textContent;
  check(
    "en TauriView Step 2（手动选择）：拖拽区 / 按钮文案为英文",
    tvManualText.includes("Choose the TauriView books folder, or drag in library.json and *.annotations.json")
      && tvManualText.includes("Reads local JSON files read-only without copying them into the vault")
      && findButton(tvManualRoot, "Choose books folder") !== undefined
      && findButton(tvManualRoot, "Select multiple JSON files") !== undefined
      && findButton(tvManualRoot, "Back: change source") !== undefined
      && !hasCjk(tvManualText),
    tvManualText
  );

  // 切回 zh 后同一视图恢复原有中文
  resetZh();
  const zhFx = makeWorkspace(doc);
  const zhRoot = zhFx.paint();
  check(
    "切回 zh 后导入视图恢复既有中文文案",
    zhRoot.querySelector(".zz-imp-page-title")?.textContent === "高亮导入"
      && zhRoot.querySelector(".zz-imp-pill-schema")?.textContent?.includes("零 Schema 变更 · 账本存插件目录") === true
      && zhRoot.querySelectorAll(".zz-imp-source-title").map((el) => el.textContent).includes("Kindle 本地文件（My Clippings.txt）")
  );
  resetZh();
}

/* =====================================================================
   3. 导入视图英文渲染：Step 3 书目匹配
   ===================================================================== */
console.log("导入视图英文渲染：书目匹配步骤");
{
  resetZh();
  setLanguage("en");
  const doc = new MockDocument();
  placeGlobals(doc);
  const fx = makeWorkspace(doc);
  (fx.plugin.books as unknown as { listBooks: () => unknown[] }).listBooks = () => [
    { name: "Shelf Book", author: ["Shelf Author"], source: [], excerptCount: 0, path: "Books/Shelf Book.md", bookKey: "KSHELF", file: null }
  ];
  const itemNew = makeItem({ sourceId: "s-new", sourceBookId: "b-new", sourceBookTitle: "New Book" });
  const itemMatched = makeItem({ sourceId: "s-match", sourceBookId: "b-match", sourceBookTitle: "Deep Work" });
  const parseResult = makeParseResult({ items: [itemNew, itemMatched] });
  const newGroup: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-new",
    sourceTitle: "New Book",
    sourceAuthor: "New Author",
    isUnknownMeta: false,
    matchOrigin: "unmatched",
    candidates: [],
    action: "new",
    targetBookKey: "",
    rememberSkip: false,
    newBookDraft: { name: "New Book", author: "New Author", source: "Kindle", status: "在读" }
  };
  const matchedGroup: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-match",
    sourceTitle: "Deep Work",
    sourceAuthor: "Cal Newport",
    isUnknownMeta: false,
    matchOrigin: "unique",
    candidates: [{ bookKey: "KEYDW", name: "Deep Work", author: ["Cal Newport"], source: ["APPLE"] }],
    action: "existing",
    targetBookKey: "KEYDW",
    rememberSkip: false,
    existingSources: ["APPLE"],
    appendSourceTag: true,
    authorHint: "Source author: Cal Newport | Library author: C. Newport",
    newBookDraft: { name: "Deep Work", author: "Cal Newport", source: "Kindle", status: "在读" }
  };
  const skippedGroup: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-skip",
    sourceTitle: "Skipped Book",
    sourceAuthor: "",
    isUnknownMeta: false,
    matchOrigin: "remembered-skip",
    candidates: [],
    action: "skip",
    targetBookKey: "",
    rememberSkip: true,
    newBookDraft: { name: "Skipped Book", author: "", source: "Kindle", status: "在读" }
  };
  const pendingGroup: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-pending",
    sourceTitle: "",
    sourceAuthor: "",
    isUnknownMeta: true,
    matchOrigin: "unknown",
    candidates: [],
    action: "pending",
    targetBookKey: "",
    rememberSkip: false,
    conflictReason: "Source has no valid title; no “Unknown” book will be created",
    newBookDraft: { name: "", author: "", source: "Kindle", status: "在读" }
  };
  const classified: ClassifiedImportItem[] = [
    { item: itemNew, group: newGroup, bucket: "new", label: "New excerpt card to create" },
    { item: itemMatched, group: matchedGroup, bucket: "new", label: "New excerpt card to create" }
  ];
  const summary: ImportPreviewSummary = {
    newCount: 2,
    mergeCount: 0,
    undecidedMergeCount: 0,
    conflictCount: 0,
    importedCount: 0,
    ignoredCount: 0,
    skippedCount: 1,
    pendingBooks: 1,
    newBooksCount: 1
  };
  const state = (fx.workspace as unknown as { state: Record<string, unknown> }).state;
  Object.assign(state, {
    step: 3,
    source: "kindle",
    parseResult,
    groups: [pendingGroup, newGroup, matchedGroup, skippedGroup],
    classified,
    summary,
    plannedPaths: {},
    mergeDecisions: {},
    autoMatchedExpanded: true,
    skippedGroupsExpanded: true,
    editingNewBookId: "b-new",
    busy: false,
    previewError: null
  });
  const root = fx.paint();
  const text = root.textContent;
  const select = root.querySelector(".zz-imp-brow-controls select");
  const options = root.querySelectorAll(".zz-imp-brow-controls select option").map((option) => option.textContent);
  const groups = root.querySelectorAll(".zz-imp-group-title").map((el) => el.textContent);
  const selectAria = root.querySelectorAll(".zz-imp-brow-controls select").map((el) => el.getAttribute("aria-label"));
  check(
    "en Step 3：需要确认 / 将新建 / 已匹配 / 已跳过分区标题为英文",
    groups.includes("Needs confirmation: 1")
      && groups.includes("New books to create: 1")
      && groups.some((label) => label.startsWith("Matched existing books: 1"))
      && groups.includes("Skipped: 1"),
    groups.join(" | ")
  );
  check(
    "en Step 3：缺失书名占位 / 新书 meta / 来源标记与默认状态显示英文（存储值仍中文）",
    text.includes("(Missing title)")
      && text.includes("New excerpts: 1 · source tag Kindle · default status “Reading”")
      && newGroup.newBookDraft.status === "在读"
      && text.includes("New Author")
  );
  check(
    "en Step 3：新书行内编辑标签 / placeholder / 固定来源与状态说明为英文",
    root.querySelectorAll(".zz-imp-inline-field label").map((label) => label.textContent).join(",") === "Title,Author"
      && root.querySelectorAll(".zz-imp-inline-field input").map((input) => input.getAttribute("placeholder")).join(",")
        === "Enter a title,Separate multiple authors with commas"
      && text.includes("Source: Kindle · Status: Reading")
  );
  check(
    "en Step 3：归属下拉选项 / optgroup / aria / 记住跳过提示为英文",
    selectAria.some((value) => value?.startsWith("Choose where ")) === true
      && selectAria.some((value) => value === "Choose where “Deep Work” belongs") === true
      && options.includes("— Choose an action —")
      && options.includes("+ New book")
      && options.includes("Skip this book")
      && root.querySelectorAll("optgroup").map((group) => group.getAttribute("label")).includes("Suggested books")
      && root.querySelectorAll("optgroup").map((group) => group.getAttribute("label")).includes("Existing books on your shelf")
      && text.includes("Remember to skip this book")
      && root.querySelectorAll(".zz-imp-remember-skip").some((label) => label.getAttribute("title") === "Check to skip this book automatically on future imports"),
    JSON.stringify({
      selectAria,
      options,
      optgroups: root.querySelectorAll("optgroup").map((group) => group.getAttribute("label")),
      rememberTitles: root.querySelectorAll(".zz-imp-remember-skip").map((label) => label.getAttribute("title")),
      hasRememberLabel: text.includes("Remember to skip this book")
    }, null, 2)
  );
  check(
    "en Step 3：跨源 append source 说明 / 作者略异提示 / 已跳过来源标签为英文",
    text.includes("Also add Kindle to this book's source property (keep existing APPLE)")
      && text.includes("Author differs")
      && root.querySelector(".zz-imp-hint-chip")?.getAttribute("aria-label") === "Author differs: Source author: Cal Newport | Library author: C. Newport"
      && text.includes("Set to always skip")
      && text.includes("Cross-source: APPLE → +Kindle")
      && root.querySelectorAll(".zz-imp-brow-count").some((el) => el.textContent === "1 new")
      && root.querySelectorAll(".zz-imp-brow-count").some((el) => el.textContent === "1 item")
  );
  check(
    "en Step 3 底部下一步按钮为英文（待确认时禁用）",
    findButton(root, "Next: preview & confirm") !== undefined
      && findButton(root, "Next: preview & confirm")?.disabled === true
  );
  check(
    "en Step 3 底部待确认提示为英文",
    text.includes("Books still needing confirmation: 1 (resolve them to continue to the preview)"),
    text.slice(-400)
  );
  check("en Step 3 页面无残留中文", !hasCjk(text), text);
  resetZh();
}

/* =====================================================================
   4. 导入视图英文渲染：Step 4 数据预览 / 跨源合并 / 跳过明细
   ===================================================================== */
console.log("导入视图英文渲染：数据预览与跨源合并决策");
{
  resetZh();
  setLanguage("en");
  const doc = new MockDocument();
  placeGlobals(doc);
  const fx = makeWorkspace(doc);
  const matchedItem = makeItem({
    sourceId: "s-mm",
    sourceBookId: "b-match",
    sourceBookTitle: "Deep Work",
    quote: "Focus is the new IQ.",
    insight: "Useful note",
    page: 12,
    extra: { mergedNoteCount: 2, mergedOverlapCount: 1 }
  });
  const newItem = makeItem({
    sourceId: "s-new",
    sourceBookId: "b-new",
    sourceBookTitle: "New Book",
    quote: "New idea.",
    insight: "",
    page: undefined
  });
  const overlapItem1 = makeItem({
    sourceId: "s-ov1",
    sourceBookId: "b-match",
    sourceBookTitle: "Deep Work",
    quote: "Focus is the new IQ.",
    insight: ""
  });
  const overlapItem2 = makeItem({
    sourceId: "s-ov2",
    sourceBookId: "b-match",
    sourceBookTitle: "Deep Work",
    quote: "A different longer quote text",
    insight: "Fresh insight"
  });
  const importedItem = makeItem({ sourceId: "s-imp", sourceBookId: "b-match", sourceBookTitle: "Deep Work", quote: "Already there" });
  const ignoredItem = makeItem({ sourceId: "s-ign", sourceBookId: "b-match", sourceBookTitle: "Deep Work", quote: "Deleted before" });
  const skippedItem = makeItem({ sourceId: "s-skip", sourceBookId: "b-match", sourceBookTitle: "Deep Work", quote: "Out of scope" });
  const parseResult = makeParseResult({
    items: [matchedItem, newItem],
    skippedRecords: [
      {
        key: "kindle:skip:bookmark:1",
        source: "kindle",
        category: "bookmark",
        label: "Bookmark entry skipped automatically",
        count: 2,
        quotePreview: "Bookmark preview",
        bookTitle: "Deep Work",
        sourceDate: "2024/01/02"
      },
      {
        key: "kindle:skip:empty:2",
        source: "kindle",
        category: "empty",
        label: "Empty entry skipped",
        count: 1,
        quotePreview: "Empty preview",
        sourceDate: "2024/01/02"
      }
    ]
  });
  const matchedGroup: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-match",
    sourceTitle: "Deep Work",
    sourceAuthor: "Cal Newport",
    isUnknownMeta: false,
    matchOrigin: "unique",
    candidates: [{ bookKey: "KEYDW", name: "Deep Work", author: ["Cal Newport"] }],
    action: "existing",
    targetBookKey: "KEYDW",
    rememberSkip: false,
    newBookDraft: { name: "Deep Work", author: "Cal Newport", source: "Kindle", status: "在读" }
  };
  const newGroup: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-new",
    sourceTitle: "New Book",
    sourceAuthor: "New Author",
    isUnknownMeta: false,
    matchOrigin: "unmatched",
    candidates: [],
    action: "new",
    targetBookKey: "",
    rememberSkip: false,
    newBookDraft: { name: "New Book", author: "New Author", source: "Kindle", status: "在读" }
  };
  const classified: ClassifiedImportItem[] = [
    { item: matchedItem, group: matchedGroup, bucket: "new", label: "New excerpt card to create" },
    { item: newItem, group: newGroup, bucket: "new", label: "New excerpt card to create" },
    {
      item: overlapItem1,
      group: matchedGroup,
      bucket: "merge",
      label: "Cross-source overlap · merge decision pending",
      overlap: {
        kind: "same-quote-new-note",
        similarity: 100,
        cardPath: "Excerpts/existing-1.md",
        bookKey: "KEYDW",
        existingQuote: "Focus is the new IQ.",
        existingInsight: "",
        existingSources: [],
        incomingQuoteMoreComplete: false,
        incomingQuoteReplacesExisting: false,
        recommended: "merge"
      }
    },
    {
      item: overlapItem2,
      group: matchedGroup,
      bucket: "merge",
      label: "Cross-source merge · append the note to the existing card",
      mergeDecision: { action: "merge", updateQuote: false, replaceQuote: false },
      overlap: {
        kind: "fuzzy-quote",
        similarity: 82,
        cardPath: "Excerpts/existing-2.md",
        bookKey: "KEYDW",
        existingQuote: "Old quote text",
        existingInsight: "Old note",
        existingSources: ["APPLE"],
        incomingQuoteMoreComplete: false,
        incomingQuoteReplacesExisting: true,
        recommended: "merge"
      }
    },
    {
      item: importedItem,
      group: matchedGroup,
      bucket: "imported",
      label: "Already imported · local edits kept",
      baselinePath: "Excerpts/old.md",
      baselineNew: true
    },
    {
      item: ignoredItem,
      group: matchedGroup,
      bucket: "ignored",
      label: "Deleted and ignored: Deleted in Glean",
      ignored: {
        sourceId: "s-ign",
        source: "kindle",
        bookName: "Deep Work",
        quotePreview: "Deleted before",
        deletedAt: "2026-12-24T10:00:00.000Z",
        reason: "glean-delete"
      }
    },
    {
      item: skippedItem,
      group: matchedGroup,
      bucket: "skipped",
      label: "Book set to skip"
    }
  ];
  const summary: ImportPreviewSummary = {
    newCount: 2,
    mergeCount: 1,
    undecidedMergeCount: 1,
    conflictCount: 2,
    importedCount: 1,
    ignoredCount: 1,
    skippedCount: 3,
    pendingBooks: 0,
    newBooksCount: 1
  };
  const state = (fx.workspace as unknown as { state: Record<string, unknown> }).state;
  Object.assign(state, {
    step: 4,
    source: "kindle",
    parseResult,
    groups: [matchedGroup, newGroup],
    classified,
    summary,
    plannedPaths: {},
    mergeDecisions: {},
    previewExpandedBookIds: ["b-match", "b-new"],
    deferredItemsExpanded: true,
    busy: false,
    previewError: null
  });
  const root = fx.paint();
  const text = root.textContent;
  check(
    "en Step 4：汇总指标 / 展开收起 / 跳过明细按钮为英文",
    text.includes("New 2 excerpts")
      && text.includes("Merged 1 item")
      && text.includes("Merges to confirm: 1")
      && text.includes("Matched 1 book")
      && text.includes("New books 1 book")
      && text.includes("Collapse all")
      && text.includes("Skipped details (5) ▴")
  );
  check(
    "en Step 4：跨源重叠标题 / 批量按钮 / 类型与状态标签为英文",
    text.includes("Cross-source overlap")
      && text.includes("Confirm merges for identical/similar excerpts (2 · 1 still undecided)")
      && findButton(root, "Merge all as recommended") !== undefined
      && findButton(root, "Skip all and keep existing") !== undefined
      && findButton(root, "Create new cards for all") !== undefined
      && text.includes("Same quote · new source adds a note")
      && text.includes("Partial quote overlap · 82% similar")
      && text.includes("Needs confirmation")
      && text.includes("Chosen: merge into existing card")
  );
  check(
    "en Step 4：左右对比标签 / 合并预览 / 处理方式按钮为英文",
    text.includes("Current card (Obsidian)")
      && text.includes("Existing card")
      && text.includes("This import (new source)")
      && text.includes("Quote")
      && text.includes("Current note")
      && text.includes("(Empty · no note yet)")
      && text.includes("(Empty · no note)")
      && text.includes("Preview after merge")
      && text.includes("Replace the entire current quote with the new source text")
      && text.includes("Keep the current quote unchanged")
      && text.includes("Note (workspace preview):")
      && text.includes("From Kindle · 2024/01/02")
      && text.includes("Action:")
      && findButton(root, "Add note to existing card (recommended)") !== undefined
      && findButton(root, "Skip and keep the current card") !== undefined
      && findButton(root, "Create a separate new card") !== undefined,
    text
  );
  check(
    "en Step 4：书目卡片 / 条目行 / 徽章为英文（隐藏 page 徽章，保留合并与章节徽章）",
    text.includes("Matched existing books (books: 1 · new excerpts: 1)")
      && text.includes("New books (books: 1 · new excerpts: 1 · Source Kindle)")
      && root.querySelectorAll(".zz-imp-pbook-name").map((el) => el.textContent).includes("“Deep Work”")
      && text.includes("+1 item")
      && text.includes("Note: Useful note")
      && text.includes("Page 12")
      && text.includes("Merged 2 notes")
      && text.includes("Overlapping locations merged")
      && text.includes("No chapter")
      && !root.querySelectorAll(".zz-mini-badge").some((badge) => badge.textContent === "Page number saved")
  );
  check(
    "en Step 4：跳过、已导入与忽略明细及恢复按钮为英文",
    text.includes("Skipped, imported, and ignored details (5)")
      && text.includes("Already imported and skipped (1 · local-first keeps local edits)")
      && text.includes("Deleted and ignored (1 · ledger tombstones prevent revival)")
      && text.includes("Out-of-scope / invalid / skipped books (3)")
      && text.includes("(Out-of-scope / invalid item)")
      && text.includes("Already exists")
      && findButton(root, "Restore this import") !== undefined
  );
  check(
    "en Step 4：底部未决合并提示与确认按钮为英文",
    text.includes("Overlaps still needing a merge decision: 1. Confirm them above one by one or use the batch actions.")
      && findButton(root, "Import (new: 2 · merged: 1)") !== undefined
      && findButton(root, "Back: edit book matches") !== undefined
  );
  check("en Step 4 页面无残留中文（文件名前缀摘抄_ 为存储规则保留）", !hasCjk(text.replace(/摘抄_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(?:-\d+)?\.md/g, "")), text);
  resetZh();
}

/* =====================================================================
   5. 导入视图英文渲染：Step 5 进度 / 结果与账本管理 / 清除确认弹窗
   ===================================================================== */
console.log("导入视图英文渲染：进度 / 结果 / 账本管理 / 确认弹窗");
{
  resetZh();
  setLanguage("en");
  const doc = new MockDocument();
  placeGlobals(doc);
  const fx = makeWorkspace(doc);
  const item = makeItem({ sourceId: "s-1", sourceBookId: "b-new", sourceBookTitle: "Atomic Habits" });
  const group: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-new",
    sourceTitle: "Atomic Habits",
    sourceAuthor: "James Clear",
    isUnknownMeta: false,
    matchOrigin: "unmatched",
    candidates: [],
    action: "new",
    targetBookKey: "",
    rememberSkip: false,
    newBookDraft: { name: "Atomic Habits", author: "James Clear", source: "Kindle", status: "在读" }
  };
  const state = (fx.workspace as unknown as { state: Record<string, unknown> }).state;
  Object.assign(state, {
    step: 5,
    source: "kindle",
    execState: "running",
    execError: null,
    lastResult: null,
    execProgress: {
      done: 1,
      total: 3,
      currentLabel: "Writing “Atomic Habits” · 摘抄_2024-01-02-10-00-00.md",
      recentLogs: [{ ok: true, text: "Wrote “Atomic Habits” · Excerpts/摘抄_2024-01-02-10-00-00.md" }]
    }
  });
  const progressRoot = fx.paint();
  const progressText = progressRoot.textContent;
  check(
    "en Step 5 进度：标题 / 计数 / 日志 / 静默说明 / 取消按钮为英文",
    progressText.includes("Writing excerpt cards…")
      && progressText.includes("1 / 3 (33%)")
      && progressText.includes("Wrote “Atomic Habits” · Excerpts/摘抄_2024-01-02-10-00-00.md")
      && progressText.includes("Cards are created silently in batches")
      && findButton(progressRoot, "Cancel remaining import") !== undefined
  );

  const result: ImportExecutionResult = {
    source: "kindle",
    fileName: "My Clippings.txt",
    wasCancelled: false,
    createdCount: 2,
    mergedCount: 1,
    mergedItems: [
      {
        sourceId: "s-merge",
        bookName: "Atomic Habits",
        cardPath: "Excerpts/existing.md",
        existingSources: ["APPLE"],
        updatedQuote: true,
        updatedInsight: false
      }
    ],
    createdBooksCount: 1,
    skippedImported: 1,
    skippedIgnored: 1,
    skippedInvalid: 2,
    remainingOnCancel: 0,
    failedItems: [
      {
        item,
        group,
        fileHint: "Excerpts/broken.md",
        error: "disk full"
      }
    ],
    perBook: [
      {
        sourceBookId: "b-new",
        title: "Atomic Habits",
        bookKey: "KEYNEW",
        bookPath: "Books/Atomic Habits.md",
        isNewBook: true,
        isSkippedBook: false,
        created: 2,
        merged: 1,
        skippedImported: 1,
        skippedIgnored: 1,
        skippedInvalid: 2,
        failed: 1
      }
    ],
    runId: "run-1"
  };
  Object.assign(state, { step: 5, execState: "done", execError: null, lastResult: result, execProgress: { done: 3, total: 3, currentLabel: "", recentLogs: [] } });
  const resultRoot = fx.paint();
  const resultText = resultRoot.textContent;
  check(
    "en Step 5 结果：标题 / 来源说明 / 操作按钮为英文",
    resultRoot.querySelector(".zz-imp-result-hero h2")?.textContent === "Import finished (failed items: 1, can retry)"
      && resultText.includes("Source: Kindle My Clippings.txt (My Clippings.txt) · import record saved to plugin folder import-state.json")
      && findButton(resultRoot, "Manage import ledger") !== undefined
      && findButton(resultRoot, "Import another source") !== undefined
      && findButton(resultRoot, "Go to all excerpts") !== undefined
  );
  check(
    "en Step 5 结果：KPI / 合并面板 / 失败面板 / 分书目表格文案为英文",
    resultText.includes("New excerpt cards")
      && resultText.includes("New books: 1")
      && resultText.includes("Existing cards updated")
      && resultText.includes("Bound to both sources; no revival")
      && resultText.includes("Existing cards updated in this import (1)")
      && resultText.includes("+ Kindle")
      && resultText.includes("Quote updated (confirmed)")
      && resultText.includes("Failed items (1)")
      && findButton(resultRoot, "Retry failed items") !== undefined
      && resultText.includes("Quote snippet: Small habits compound over time.")
      && resultText.includes("Already imported: 1")
      && resultText.includes("Deleted & ignored: 1")
      && resultText.includes("Invalid/skipped: 2")
      && resultText.includes("Failed: 1")
      && findButton(resultRoot, "View book") !== undefined
  );
  check("en Step 5 结果页无残留中文", !hasCjk(resultText), resultText);

  // 账本管理视图
  const ledgerState = {
    version: 1 as const,
    updatedAt: "2026-12-24T10:00:00.000Z",
    bookMappings: [
      {
        source: "kindle" as const,
        sourceBookId: "b-1",
        sourceTitle: "Atomic Habits",
        sourceAuthor: "James Clear",
        bookKey: "KEYATOM",
        updatedAt: "2026-12-24T10:00:00.000Z"
      }
    ],
    items: {},
    ignored: [
      {
        sourceId: "s-ignored",
        source: "kindle" as const,
        bookKey: "KEYATOM",
        bookName: "Atomic Habits",
        quotePreview: "A deleted quote",
        sourceDate: "2024/01/02",
        cardPath: "Excerpts/deleted.md",
        deletedAt: "2026-12-24T10:00:00.000Z",
        reason: "glean-delete" as const
      }
    ],
    skippedBooks: [],
    runs: [
      {
        id: "run-1",
        at: "2026/12/24 10:00",
        source: "kindle" as const,
        fileLabel: "My Clippings.txt",
        createdCount: 2,
        mergedCount: 1,
        createdBooks: 1,
        skippedImported: 1,
        skippedIgnored: 1,
        skippedInvalid: 2,
        failedCount: 1
      }
    ]
  };
  const ledgerFx = makeWorkspace(doc, { ledgerState });
  const ledgerStateObj = (ledgerFx.workspace as unknown as { state: Record<string, unknown> }).state;
  Object.assign(ledgerStateObj, { view: "ledger", ledgerTab: "ignored", ledgerSourceFilter: "all", ledgerBookFilter: "all", ledgerSearch: "" });
  const ledgerRoot = ledgerFx.paint();
  const ledgerText = ledgerRoot.textContent;
  check(
    "en 账本管理（已忽略记录）：标题 / 返回向导 / Tab / 筛选 / 搜索 placeholder 为英文",
    ledgerRoot.querySelector(".zz-imp-page-title")?.textContent === "Ignored items & import ledger"
      && findButton(ledgerRoot, "Back to import wizard") !== undefined
      && ledgerText.includes("Ignored / deleted records")
      && ledgerText.includes("Book links & import history")
      && ledgerText.includes("Kindle: 1")
      && ledgerText.includes("Apple Books: 0")
      && ledgerText.includes("TauriView: 0")
      && ledgerText.includes("All (1)")
      && ledgerRoot.querySelector(".zz-imp-ledger-book-select option")?.textContent === "All books"
      && ledgerRoot.querySelector(".zz-imp-ledger-search input")?.getAttribute("placeholder") === "Search text or book title…"
      && findButton(ledgerRoot, "Clear current ignored records (1)") !== undefined
  );
  check(
    "en 账本管理：忽略记录行原因 / 日期 / 恢复与清除 aria 为英文",
    ledgerText.includes("“Atomic Habits”")
      && ledgerText.includes("Deleted in Glean")
      && ledgerText.includes("A deleted quote")
      && /Original highlight date: 2024\/01\/02 · Ignored at: 2026\/12\/24 \d{2}:\d{2}/.test(ledgerText)
      && ledgerRoot.querySelector(".zz-imp-tombstone-actions .zz-btn")?.getAttribute("title") === "Un-ignore: this card will be recreated on the next import"
      && ledgerRoot.querySelector(".zz-imp-tombstone-actions .zz-icon-btn-danger")?.getAttribute("title") === "Clear this ignored record"
      && !hasCjk(ledgerText),
    ledgerText
  );
  // 点击清除图标 -> 英文确认弹窗
  Notice.messages.length = 0;
  ledgerRoot.querySelector(".zz-imp-tombstone-actions .zz-icon-btn-danger")?.click();
  const modalEl = doc.body.querySelector(".zz-delete-modal");
  const modalText = modalEl?.textContent ?? "";
  check(
    "en 清除忽略记录确认弹窗：标题 / 说明 / 按钮为英文",
    modalEl !== null
      && modalEl?.querySelector(".zz-modal-title")?.textContent === "Clear this ignored record?"
      && modalText.includes("After clearing, this ignored record is removed from import-state.json")
      && findButton(modalEl as unknown as MockElement, "Cancel") !== undefined
      && findButton(modalEl as unknown as MockElement, "Clear") !== undefined
      && !hasCjk(modalText),
    modalText
  );
  (findButton(modalEl as unknown as MockElement, "Clear"))?.click();
  await flushMicrotasks();
  check(
    "en 清除忽略记录确认后英文 Notice 且调用 clearIgnored",
    Notice.messages.includes("Cleared ignored records: 1. They will be recreated on the next import.")
      && ledgerFx.calls.cleared.length === 1
      && ledgerFx.calls.cleared[0].join(",") === "s-ignored",
    Notice.messages.join(" | ")
  );

  // 书目关联与导入历史 Tab
  Object.assign(ledgerStateObj, { ledgerTab: "mappings" });
  const mappingRoot = ledgerFx.paint();
  const mappingText = mappingRoot.textContent;
  check(
    "en 账本管理（书目关联与导入历史）：映射标题 / 解除关联 / 历史表头与统计为英文",
    mappingText.includes("Saved book links (1)")
      && mappingText.includes("After unlinking, the next import of this book asks you to confirm the match again")
      && mappingText.includes("Atomic Habits")
      && mappingText.includes("(Book no longer exists)")
      && /Author: James Clear · Last updated: 2026\/12\/24 \d{2}:\d{2}/.test(mappingText)
      && findButton(mappingRoot, "Unlink") !== undefined
      && mappingText.includes("Recent import history")
      && mappingText.includes("Time")
      && mappingText.includes("Source file")
      && mappingText.includes("Summary")
      && mappingText.includes("Added 2 · merged: 1 (new books: 1) · already imported: 1 · ignored: 1 · invalid skipped: 2 · failed: 1")
      && !hasCjk(mappingText),
    mappingText
  );

  // 直接验证 ImportConfirmModal 默认按钮（保留既有默认行为并接入 i18n）
  const directModal = new ImportConfirmModal(new App({}) as never, {
    title: "Clear all?",
    message: "This is a custom message.",
    onConfirm: async () => undefined
  });
  directModal.open();
  const directEl = doc.body.querySelector(".zz-delete-modal");
  check(
    "en ImportConfirmModal 默认取消/确认按钮与调用方文案完整英文",
    directEl !== null
      && directEl?.querySelector(".zz-modal-title")?.textContent === "Clear all?"
      && directEl?.textContent?.includes("This is a custom message.")
      && findButton(directEl as unknown as MockElement, "Cancel") !== undefined
      && findButton(directEl as unknown as MockElement, "Clear") !== undefined
  );
  directModal.close();
  resetZh();
}

/* =====================================================================
   6. 导入链路服务 / 工具英文输出
   ===================================================================== */
console.log("导入链路服务与工具英文输出");
{
  resetZh();
  setLanguage("en");
  check(
    "en 账本原因标签与账本校验错误为英文",
    ignoredReasonLabel("glean-delete") === "Deleted in Glean"
      && ignoredReasonLabel("vault-delete") === "Deleted outside Glean"
      && ignoredReasonLabel("manual-skip") === "Skipped manually during import"
      && ignoredReasonLabel("unknown") === "Ignored"
  );
  let invalidMessage = "";
  try {
    normalizeImportState(null);
  } catch (error) {
    invalidMessage = error instanceof Error ? error.message : String(error);
  }
  let versionMessage = "";
  try {
    normalizeImportState({ version: 99 });
  } catch (error) {
    versionMessage = error instanceof Error ? error.message : String(error);
  }
  check(
    "en 账本结构错误与版本错误为英文",
    invalidMessage === "Invalid import ledger file format: Top level must be a JSON object"
      && versionMessage.includes("Unsupported version: 99 (only version 1 is supported)")
      && !hasCjk(invalidMessage)
      && !hasCjk(versionMessage),
    `${invalidMessage} | ${versionMessage}`
  );

  const store = new ImportStateStore({
    exists: async () => true,
    read: async () => "{bad json",
    write: async () => undefined
  }, ".obsidian/plugins/zhaizhai");
  let storeMessage = "";
  try {
    await store.load();
  } catch (error) {
    storeMessage = error instanceof Error ? error.message : String(error);
  }
  const failingStore = new ImportStateStore({
    exists: async () => { throw new Error("EACCES"); },
    read: async () => "{}",
    write: async () => undefined
  }, ".obsidian/plugins/zhaizhai");
  let storeCheckMessage = "";
  try {
    await failingStore.load();
  } catch (error) {
    storeCheckMessage = error instanceof Error ? error.message : String(error);
  }
  check(
    "en 账本读取失败（坏 JSON / 无法检查存在性）为英文",
    storeMessage.includes("Failed to read the import ledger (.obsidian/plugins/zhaizhai/import-state.json): content is not valid JSON")
      && storeCheckMessage.includes("Failed to read the import ledger")
      && storeCheckMessage.includes("could not check whether the file exists (EACCES)")
      && !hasCjk(storeMessage)
      && !hasCjk(storeCheckMessage),
    `${storeMessage} | ${storeCheckMessage}`
  );

  // Kindle
  const brokenKindle = parseKindleClippings("not a clipping file", { fileName: "broken.txt", now: FIXED_NOW });
  const kindleText = [
    "Atomic Habits (James Clear)",
    "- Your Highlight on page 12 | Location 10-12 | Added on Tuesday, January 2, 2024 10:00:00 AM",
    "Small habits compound over time.",
    "==========",
    "Atomic Habits (James Clear)",
    "- Your Bookmark on page 13 | Location 20 | Added on Tuesday, January 2, 2024 10:00:00 AM",
    "",
    "==========",
    "Atomic Habits (James Clear)",
    "- Your Note on page 12 | Location 11 | Added on Tuesday, January 2, 2024 10:00:00 AM",
    "A useful note",
    "=========="
  ].join("\n");
  const kindleResult = parseKindleClippings(kindleText, { fileName: "My Clippings.txt", now: FIXED_NOW });
  check(
    "en Kindle 错误 / 校验提示 / 跳过标签 / 文件摘要为英文",
    brokenKindle.validationError === "The file format is not supported or the file is empty. Select a valid My Clippings.txt file."
      && brokenKindle.checks[0]?.title === "No valid Kindle clippings separators found"
      && /^\d+ B · parse failed$/.test(brokenKindle.fileMeta)
      && kindleResult.validationError === null
      && kindleResult.checks.every((item) => !hasCjk(item.title) && !hasCjk(item.desc))
      && kindleResult.checks.some((item) => item.title === "File encoding and separator check passed")
      && kindleResult.checks.some((item) => item.title === "Notes and overlapping locations normalized")
      && kindleResult.skippedRecords[0]?.label === "Bookmark entry skipped automatically"
      && kindleResult.items[0]?.extra.locationLabel === "第 12 页 · 位置 #10-12"
      && kindleResult.fileMeta.includes("raw entries")
      && !hasCjk(kindleResult.fileMeta)
      && kindleResult.items[0]?.insight === "A useful note"
      && summarizeQuote("") === "（无摘抄正文）",
    JSON.stringify({ brokenKindle, kindleResult }, null, 2).slice(0, 1200)
  );

  // TauriView
  const tvMissing = parseTauriViewDataset({ fileName: "TauriView", libraryJsonText: null, annotationFiles: {} }, { now: FIXED_NOW });
  const tvValid = parseTauriViewDataset(
    {
      fileName: "",
      libraryJsonText: JSON.stringify({ books: [{ id: "b1", title: "Atomic Habits", author: "James Clear", kind: "epub" }] }),
      annotationFiles: {
        b1: JSON.stringify([
          { id: "h1", text: "Small habits compound.", note: "Good note", createdAt: FIXED_NOW.getTime(), chapter: "Chapter 1" }
        ])
      },
      bookmarkCount: 2
    },
    { now: FIXED_NOW }
  );
  check(
    "en TauriView 解析错误 / 校验提示 / 跳过说明为英文",
    tvMissing.validationError === "Missing the TauriView library index file library.json"
      && tvMissing.checks[0]?.title === "library.json not found"
      && tvValid.validationError === null
      && tvValid.fileName === "TauriView 本地书库"
      && tvValid.checks.every((item) => !hasCjk(item.title) && !hasCjk(item.desc))
      && tvValid.checks.some((item) => item.title === "library.json check passed (books: 1)")
      && tvValid.skippedRecords[0]?.label === "Bookmarks (*.bookmarks.json, not imported)"
      && tvValid.fileMeta.includes("highlights/notes")
      && !hasCjk(tvValid.fileMeta),
    JSON.stringify({ tvMissing, tvValid }, null, 2).slice(0, 1200)
  );
  const tvStatusUnsupported = await inspectTauriViewStatus({
    fs: {
      exists: async () => false,
      readdir: async () => [],
      readTextFile: async () => ""
    },
    candidateDirs: ["/tmp/tv"],
    supported: false
  });
  const tvStatusMissing = await inspectTauriViewStatus({
    fs: {
      exists: async () => false,
      readdir: async () => [],
      readTextFile: async () => ""
    },
    candidateDirs: ["/tmp/tv"]
  });
  const tvDirMissing = await readTauriViewDirectory({
    fs: {
      exists: async () => false,
      readdir: async () => [],
      readTextFile: async () => ""
    },
    dirPath: "/tmp/missing-tv-books",
    now: FIXED_NOW
  });
  const tvNoFiles = await readTauriViewSelectedFiles([], { now: FIXED_NOW });
  check(
    "en TauriView 服务：平台不支持 / 未检测到目录 / 目录不存在 / 未选文件提示为英文",
    tvStatusUnsupported.detail.includes("Auto-detecting local paths is not supported on this platform")
      && tvStatusMissing.detail.includes("library.json was not found at the default path (/tmp/tv)")
      && tvDirMissing.validationError === "Folder not found: /tmp/missing-tv-books"
      && tvDirMissing.checks[0]?.title === "TauriView library folder not found"
      && tvNoFiles.validationError === "No files selected"
      && !hasCjk(tvStatusUnsupported.detail)
      && !hasCjk(tvStatusMissing.detail)
      && !hasCjk(JSON.stringify(tvDirMissing))
      && !hasCjk(JSON.stringify(tvNoFiles))
  );

  // Apple Books
  const appleSchema = validateAppleBooksSchema({
    annotationColumns: ["Z_PK"],
    libraryColumns: [],
    hasAnnotationTable: true,
    hasLibraryTable: false
  });
  const appleMapped = mapAppleBooksSqlite({
    annotationRows: [
      {
        pk: 1,
        uuid: "UUID-1",
        type: 2,
        asset_id: "ASSET-1",
        selected_text: "Small habits compound.",
        note: "Good note",
        creation_date: 1325376000
      },
      { pk: 2, uuid: "UUID-2", type: 1, asset_id: "ASSET-1", creation_date: 1325376000 }
    ],
    libraryRows: [{ asset_id: "ASSET-1", title: "Atomic Habits", author: "James Clear", content_type: 1 }],
    now: FIXED_NOW
  });
  check(
    "en Apple 解析 / schema 校验 / 跳过统计提示为英文",
    appleSchema.errors.length === 2
      && appleSchema.errors.some((line) => line.includes("missing required columns"))
      && appleSchema.errors.some((line) => line.includes("missing the ZBKLIBRARYASSET table"))
      && appleMapped.items.length === 1
      && appleMapped.validationError === null
      && appleMapped.checks.every((item) => !hasCjk(item.title) && !hasCjk(item.desc))
      && appleMapped.checks.some((item) => item.title === "EPUB scope filtering complete (read-only check passed; the original library is untouched)")
      && appleMapped.skippedRecords[0]?.label === "Bookmarks are out of scope (1 skipped)"
      && appleMapped.items[0]?.extra.locationLabel === "EPUB · 页码/章节留空（CFI 仅存账本）"
      && appleMapped.fileName === "Apple Books 副本（AEAnnotation + BKLibrary）"
      && !hasCjk(appleMapped.fileMeta),
    JSON.stringify({ appleSchema, appleMapped }, null, 2).slice(0, 1200)
  );
  const applePermission = buildApplePermissionErrorResult("EPERM", false);
  const appleMissing = buildAppleMissingErrorResult(undefined, "/tmp/a", "/tmp/b");
  const appleTmpMissing = await readAppleTmpCopy({
    fs: {
      readdir: async () => { throw Object.assign(new Error("no such directory"), { code: "ENOENT" }); },
      access: async () => false,
      copyFile: async () => undefined,
      mkdir: async () => undefined,
      mkdtemp: async () => "/tmp/x",
      rm: async () => undefined
    },
    reader: {
      quickCheck: async () => "ok",
      tableColumns: async () => [],
      queryRows: async () => []
    },
    now: FIXED_NOW,
    tmpCopyDir: "/tmp/zhaizhai-apple-books",
    tempRoot: "/tmp",
    isBooksRunning: async () => false
  });
  check(
    "en Apple 权限 / 缺失 / /tmp 副本错误结果与 appleAccessError 分类保持英文且分类不变",
    applePermission.appleAccessError === "permission"
      && applePermission.validationError?.startsWith("Permission not granted:")
      && applePermission.checks.every((item) => !hasCjk(item.title) && !hasCjk(item.desc))
      && appleMissing.appleAccessError === "missing"
      && appleMissing.validationError?.startsWith("Apple Books data not found:")
      && appleMissing.checks[0]?.desc?.includes("/tmp/a") === true
      && appleMissing.checks[0]?.desc?.includes("/tmp/b") === true
      && appleTmpMissing.appleAccessError === "missing"
      && appleTmpMissing.validationError?.includes("No valid database copy found in /tmp/zhaizhai-apple-books/") === true
      && appleTmpMissing.checks.every((item) => !hasCjk(item.title) && !hasCjk(item.desc))
      && !hasCjk(applePermission.validationError ?? "")
      && !hasCjk(appleMissing.validationError ?? "")
      && !hasCjk(appleTmpMissing.validationError ?? "")
      && applePermission.fileName === IMPORT_STORAGE_TEXT.appleAutoOriginalFileName
      && appleMissing.fileName === IMPORT_STORAGE_TEXT.appleAutoOriginalFileName,
    JSON.stringify({ applePermission: applePermission.validationError, appleMissing: appleMissing.validationError, appleTmpMissing: appleTmpMissing.validationError }, null, 2)
  );
  const appleStatus = await inspectAppleAccessStatus({
    fs: {
      readdir: async (dir: string) => {
        if (dir.includes("AEAnnotation")) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
      access: async () => false,
      copyFile: async () => undefined,
      mkdir: async () => undefined,
      mkdtemp: async () => "/tmp/x",
      rm: async () => undefined
    },
    documentsRoot: "/tmp/apple-docs",
    tmpCopyDir: "/tmp/zhaizhai-apple-books",
    isBooksRunning: async () => false
  });
  check(
    "en Apple 状态检测：权限 / /tmp 缺失说明为英文且状态分类不变",
    appleStatus.sourceStatus === "permission"
      && appleStatus.tmpCopyReady === false
      && !hasCjk(appleStatus.sourceDetail)
      && !hasCjk(appleStatus.tmpCopyDetail)
      && appleStatus.sourceDetail.includes("Permission not granted")
      && appleStatus.tmpCopyDetail.includes("No copy found in /tmp/zhaizhai-apple-books/ yet"),
    JSON.stringify(appleStatus)
  );
  const appleReadFail = await readAppleBooksCopy({
    annotationPath: "/tmp/AEAnnotation.sqlite",
    libraryPath: "/tmp/BKLibrary.sqlite",
    annotationName: "AEAnnotation.sqlite",
    libraryName: "BKLibrary.sqlite",
    hasAnnotationWal: false,
    hasLibraryWal: false,
    reader: {
      quickCheck: async () => { throw new Error("disk I/O error"); },
      tableColumns: async () => [],
      queryRows: async () => []
    },
    now: FIXED_NOW
  });
  let stageMissing = "";
  try {
    await stageAppleBooksCopy([{ name: "notes.txt", path: "/tmp/notes.txt" }]);
  } catch (error) {
    stageMissing = error instanceof Error ? error.message : String(error);
  }
  check(
    "en Apple 副本读取失败 / 未选择副本错误为英文",
    appleReadFail.validationError?.startsWith("Copy read failed: annotation database: disk I/O error.") === true
      && appleReadFail.checks.some((item) => item.title.startsWith("Failed to read annotation database:"))
      && !hasCjk(JSON.stringify(appleReadFail.checks))
      && stageMissing === "No AEAnnotation*.sqlite or BKLibrary*.sqlite copy selected. Follow the guide to copy the files and select them again.",
    JSON.stringify({ validationError: appleReadFail.validationError, checks: appleReadFail.checks, stageMissing }, null, 2)
  );

  // 书目匹配
  const candidatePresentation = presentCandidateButtons(
    [
      { bookKey: "k1", name: "Same Title", author: ["Author One"] },
      { bookKey: "k2", name: "Same Title", author: ["Author Two"] }
    ],
    [],
    1
  );
  const duplicateTitleGroups = buildImportBookGroups({
    source: "kindle",
    rawBooks: [
      { sourceBookId: "tb1", source: "kindle", sourceTitle: "TauriView", sourceAuthor: "A", isUnknownMeta: false, isOrphan: false },
      { sourceBookId: "tb2", source: "kindle", sourceTitle: "Same Title", sourceAuthor: "A", isUnknownMeta: false }
    ],
    books: [
      { bookKey: "k1", name: "Same Title", author: ["Author One"] },
      { bookKey: "k2", name: "Same Title", author: ["Author Two"] }
    ],
    ledger: emptyLedgerState(),
    defaultStatus: "在读"
  });
  check(
    "en 书目匹配提示 / 冲突原因 / 新书校验 / 候选按钮为英文",
    buildAuthorHintFor("Alice", ["Bob"]) === "Source author: Alice | Library author: Bob"
      && buildAuthorHintFor("", []) === "Source author: Not provided | Library author: Not set"
      && forbiddenNewBookNameReason("") === "Book title cannot be empty"
      && forbiddenNewBookNameReason("Unknown") === "Do not use a placeholder title like “Unknown”; enter the real book title"
      && newBookNameError(
        {
          source: "kindle",
          sourceBookId: "g1",
          sourceTitle: "Same Title",
          sourceAuthor: "",
          isUnknownMeta: false,
          matchOrigin: "unmatched",
          candidates: [],
          action: "new",
          targetBookKey: "",
          rememberSkip: false,
          newBookDraft: { name: "Same Title", author: "", source: "Kindle", status: "在读" }
        },
        [{ bookKey: "k1", name: "Same Title", author: [] }]
      )?.includes("“Same Title” already exists on your shelf") === true
      && candidatePresentation.hiddenCount === 1
      && candidatePresentation.chips[0].label === "“Same Title” (Author One)"
      && candidatePresentation.chips[0].ariaLabel === "Match: “Same Title” (Author One)"
      && duplicateTitleGroups[1].conflictReason === "Matched 2 books with the same or a similar title on your shelf; please choose the right one"
      && !hasCjk(JSON.stringify(candidatePresentation)),
    JSON.stringify({
      hint: buildAuthorHintFor("Alice", ["Bob"]),
      emptyHint: buildAuthorHintFor("", []),
      emptyName: forbiddenNewBookNameReason(""),
      unknownName: forbiddenNewBookNameReason("Unknown"),
      duplicateName: newBookNameError({
        source: "kindle", sourceBookId: "g1", sourceTitle: "Same Title", sourceAuthor: "", isUnknownMeta: false,
        matchOrigin: "unmatched", candidates: [], action: "new", targetBookKey: "", rememberSkip: false,
        newBookDraft: { name: "Same Title", author: "", source: "Kindle", status: "在读" }
      }, [{ bookKey: "k1", name: "Same Title", author: [] }]),
      presentation: candidatePresentation,
      conflict: duplicateTitleGroups[1]?.conflictReason
    }, null, 2)
  );

  // 预览与门禁
  const matchingGate = evaluateMatchingNextGate({
    groups: [],
    summaryPendingBooks: 2
  });
  const busyGate = evaluateMatchingNextGate({
    groups: [],
    summaryPendingBooks: 0,
    busy: true
  });
  const newEntry: ClassifiedImportItem = {
    item: makeItem({ sourceId: "s-gate", sourceBookId: "b-gate" }),
    group: {
      source: "kindle",
      sourceBookId: "b-gate",
      sourceTitle: "Atomic Habits",
      sourceAuthor: "",
      isUnknownMeta: false,
      matchOrigin: "unmatched",
      candidates: [],
      action: "new",
      targetBookKey: "",
      rememberSkip: false,
      newBookDraft: { name: "Atomic Habits", author: "", source: "Kindle", status: "在读" }
    },
    bucket: "new",
    label: "New excerpt card to create"
  };
  const confirmGate = evaluateImportConfirmation({
    summary: { ...summaryForGate(2), },
    classified: [newEntry],
    groups: [],
    ledger: emptyLedgerState()
  });
  const ledgerOnlyGate = evaluateImportConfirmation({
    summary: summaryForGate(0),
    classified: [],
    groups: [],
    ledger: emptyLedgerState()
  });
  const noopGate = evaluateImportConfirmation({
    summary: summaryForGate(0),
    classified: [],
    groups: [],
    ledger: emptyLedgerState()
  });
  const previewEnglish = buildImportPreview({
    parseResult: makeParseResult({ items: [newEntry.item] }),
    groups: [newEntry.group!],
    ledger: emptyLedgerState(),
    books: [],
    existingExcerpts: [],
    existingPaths: [],
    excerptsFolder: "Excerpts"
  });
  check(
    "en 书目门禁 / 确认门闩 / 账本工作摘要 / 预览分类标签为英文",
    matchingGate.label === "Next: preview & confirm"
      && matchingGate.reason === "Books still needing confirmation: 2"
      && busyGate.reason === "Working…"
      && confirmGate.allowed === true
      && confirmGate.action === "import"
      && confirmGate.label === "Confirm and import: 1"
      && ledgerOnlyGate.action === "noop"
      && ledgerOnlyGate.label === "Nothing to import"
      && ledgerOnlyGate.reason === "There are no new excerpts to create and no confirmed results to save to the ledger"
      && describeImportLedgerWork({ baselineCount: 1, mappingChangeCount: 2, skipChangeCount: 3 })
        === "baseline matches: 1, book mappings: 2, skip settings: 3"
      && previewEnglish.classified[0]?.label === "New excerpt card to create"
      && noopGate.action === "noop",
    JSON.stringify({ matchingGate, confirmGate, describing: describeImportLedgerWork({ baselineCount: 1, mappingChangeCount: 2, skipChangeCount: 3 }), previewEnglish: previewEnglish.classified[0]?.label }, null, 2)
  );

  // ImportService 英文错误：非 macOS 平台与待确认书目
  const env = makeImportEnv({}, { platform: { isMacOS: false, isDesktop: true } });
  await env.service.init();
  const unsupported = await env.service.loadAppleSelection([{ name: "AEAnnotation.sqlite", path: "/tmp/AEAnnotation.sqlite" }]);
  check(
    "en ImportService 非 macOS 平台错误为英文且分类字段不变",
    unsupported.source === "apple"
      && unsupported.checks[0]?.title === "Apple Books copy import is not supported on this platform"
      && unsupported.validationError === "Apple Books import is only available in Obsidian desktop on macOS; use Kindle My Clippings.txt instead or switch to macOS desktop."
      && unsupported.checks.every((item) => !hasCjk(item.title) && !hasCjk(item.desc))
  );
  const macEnv = makeImportEnv();
  await macEnv.service.init();
  let pendingError = "";
  try {
    await macEnv.service.executeImport({
      parseResult: makeParseResult({ items: [makeItem({ sourceId: "s-pending" })] }),
      groups: [{
        source: "kindle",
        sourceBookId: "b-pending",
        sourceTitle: "Pending Book",
        sourceAuthor: "",
        isUnknownMeta: true,
        matchOrigin: "unknown",
        candidates: [],
        action: "pending",
        targetBookKey: "",
        rememberSkip: false,
        newBookDraft: { name: "", author: "", source: "Kindle", status: "在读" }
      }]
    });
  } catch (error) {
    pendingError = error instanceof Error ? error.message : String(error);
  }
  check(
    "en ImportService 待确认书目阻断错误为英文",
    pendingError === "Books still needing a match: 1. Finish matching on the “Match books” step before importing.",
    pendingError
  );
  resetZh();
}

function summaryForGate(newCount: number): ImportPreviewSummary {
  return {
    newCount,
    mergeCount: 0,
    undecidedMergeCount: 0,
    conflictCount: 0,
    importedCount: 0,
    ignoredCount: 0,
    skippedCount: 0,
    pendingBooks: 0,
    newBooksCount: newCount > 0 ? 1 : 0
  };
}

/* =====================================================================
   7. 数据格式与存储值在英文 locale 下不变（含英文端到端导入）
   ===================================================================== */
console.log("英文 locale 下数据格式与存储值不变");
{
  resetZh();
  setLanguage("en");
  check(
    "en 合并文本分隔标记仍为 [来自 …] 与 ---（存储格式不改写）",
    mergeInsightText("Existing", "Incoming", "tauriview", "2026/12/20")
      === "Existing\n\n---\n[来自 TauriView · 2026/12/20]\nIncoming"
      && mergeInsightText("Existing", "Incoming", "apple")
      === "Existing\n\n---\n[来自 Apple Books]\nIncoming"
      && mergeQuoteText("Old", "Old plus more", true, { allowReplace: true }) === "Old plus more"
      && mergeQuoteText("Old", "Replacement", true) === undefined
  );
  check(
    "en 来源标记常量与文件名规则不变（不回退翻译）",
    importSourceBookTag("apple") === "APPLE"
      && importSourceBookTag("tauriview") === "TauriView"
      && importSourceBookTag("kindle") === "Kindle"
      && importSourceLabel("apple") === "Apple Books"
      && statusLabel("在读") === "Reading"
      && BOOK_STATUS_OPTIONS.join(",") === "在读,读完,想读,搁置"
  );
  const clipText = [
    "Atomic Habits (James Clear)",
    "- Your Highlight on page 12 | Location 10-12 | Added on Tuesday, January 2, 2024 10:00:00 AM",
    "Small habits compound over time.",
    "=========="
  ].join("\n");
  setLanguage("zh");
  const zhItems = parseKindleClippings(clipText, { fileName: "My Clippings.txt", now: FIXED_NOW });
  const zhPaths = planImportFileNames(zhItems.items, [], "Excerpts");
  const zhGroups = buildImportBookGroups({
    source: "kindle",
    rawBooks: zhItems.books,
    books: [],
    ledger: emptyLedgerState(),
    defaultStatus: "在读"
  });
  setLanguage("en");
  const enItems = parseKindleClippings(clipText, { fileName: "My Clippings.txt", now: FIXED_NOW });
  const enPaths = planImportFileNames(enItems.items, [], "Excerpts");
  const enGroups = buildImportBookGroups({
    source: "kindle",
    rawBooks: enItems.books,
    books: [],
    ledger: emptyLedgerState(),
    defaultStatus: "在读"
  });
  check(
    "en 与 zh 解析同一剪贴文本得到相同 sourceId / 书 ID / 哈希 / 文件名戳 / 规划路径",
    enItems.items[0]?.sourceId === zhItems.items[0]?.sourceId
      && enItems.items[0]?.sourceBookId === zhItems.items[0]?.sourceBookId
      && enItems.items[0]?.sourceHash === zhItems.items[0]?.sourceHash
      && enItems.items[0]?.filenameStamp === zhItems.items[0]?.filenameStamp
      && JSON.stringify(enPaths) === JSON.stringify(zhPaths)
      && enPaths[enItems.items[0]!.sourceId] === "Excerpts/摘抄_2024-01-02-10-00-00.md"
  );
  check(
    "en 新书草稿仍保存中文默认状态与来源标记（仅显示层翻译）",
    enGroups[0]?.action === "new"
      && enGroups[0]?.newBookDraft.status === "在读"
      && enGroups[0]?.newBookDraft.source === "Kindle"
      && enGroups[0]?.newBookDraft.name === "Atomic Habits"
      && enGroups[0]?.newBookDraft.author === "James Clear"
  );
  check(
    "en 账本序列化结构与键名不变",
    (() => {
      const state = emptyLedgerState();
      state.bookMappings.push({
        source: "kindle",
        sourceBookId: "b1",
        sourceTitle: "Atomic Habits",
        sourceAuthor: "James Clear",
        bookKey: "KEY1",
        updatedAt: "2026-12-24T10:00:00.000Z"
      });
      state.runs.push({
        id: "run-1",
        at: "2026/12/24 10:00",
        source: "kindle",
        fileLabel: "My Clippings.txt",
        createdCount: 1,
        createdBooks: 1,
        skippedImported: 0,
        skippedIgnored: 0,
        skippedInvalid: 0,
        failedCount: 0
      });
      const json = JSON.parse(serializeImportState(state)) as Record<string, unknown>;
      return JSON.stringify(Object.keys(json).sort()) === JSON.stringify(["bookMappings", "ignored", "items", "runs", "skippedBooks", "updatedAt", "version"])
        && (json.version as number) === 1
        && (json.bookMappings as Array<Record<string, unknown>>)[0].source === "kindle";
    })()
  );

  // 英文 locale 端到端导入：写入 frontmatter / 账本仍为存储值
  const env = makeImportEnv();
  await env.service.init();
  const parseResult = env.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(clipText));
  const preview = await env.service.prepareImport(parseResult);
  check(
    "en 端到端预览：分类标签与确认门闩按钮为英文",
    preview.classified[0]?.label === "New excerpt card to create"
      && preview.groups[0]?.newBookDraft.status === "在读"
      && preview.groups[0]?.newBookDraft.source === "Kindle"
  );
  const gate = evaluateImportConfirmation({
    summary: preview.summary,
    classified: preview.classified,
    groups: preview.groups,
    ledger: env.service.getLedgerState(),
    books: []
  });
  const progressLabels: string[] = [];
  const progressLogs: string[] = [];
  const execResult = await env.service.executeImport({
    parseResult,
    groups: preview.groups,
    onProgress: (progress) => {
      progressLabels.push(progress.currentLabel);
      progressLogs.push(...progress.recentLogs.map((log) => log.text));
    }
  });
  check(
    "en 端到端导入：确认按钮 / 进度 / 结果日志为英文且结果计数正确",
    gate.allowed === true
      && gate.label === "Confirm and import: 1"
      && execResult.createdCount === 1
      && execResult.createdBooksCount === 1
      && progressLabels.length > 0
      && progressLabels.every((label) => !hasCjk(label) || label.includes("摘抄_"))
      && progressLogs.some((log) => log.startsWith("Wrote “Atomic Habits”"))
      && progressLabels.some((label) => label.startsWith("Merging") || label.startsWith("Writing “Atomic Habits”"))
  );
  const importedExcerpt = env.excerpts.listExcerpts()[0];
  const excerptContent = env.app.vault.contents.get(importedExcerpt.path) ?? "";
  const importedBook = env.books.listBooks()[0];
  const bookContent = env.app.vault.contents.get(importedBook.path) ?? "";
  check(
    "en 端到端导入：摘抄/书籍 frontmatter 存储值不变（状态中文、名称为《》文件规则、来源 Kindle）",
    importedExcerpt.path === "Excerpts/摘抄_2024-01-02-10-00-00.md"
      && excerptContent.includes("quote: Small habits compound over time.")
      && excerptContent.includes("created: 2024/01/02")
      && importedBook.path === "Books/《Atomic Habits》.md"
      && bookContent.includes("name: Atomic Habits")
      && bookContent.includes("  - Kindle")
      && bookContent.includes("status: 在读")
      && /^[A-F0-9]{32}$/.test(importedBook.bookKey),
    JSON.stringify({ path: importedExcerpt.path, bookPath: importedBook.path, bookContent, bookKey: importedBook.bookKey }, null, 2)
  );
  const ledgerFile = env.app.vault.adapter.files.get(".obsidian/plugins/zhaizhai/import-state.json") ?? "";
  const ledgerJson = JSON.parse(ledgerFile) as Record<string, unknown>;
  check(
    "en 端到端导入：账本落盘结构与键名不变且无中文界面文案污染",
    typeof ledgerJson.version === "number"
      && Array.isArray(ledgerJson.bookMappings)
      && Array.isArray(ledgerJson.items) === false
      && typeof ledgerJson.items === "object"
      && Array.isArray(ledgerJson.ignored)
      && Array.isArray(ledgerJson.runs)
      && (ledgerJson.runs as Array<Record<string, unknown>>)[0].source === "kindle"
      && !hasCjk(JSON.stringify(Object.keys(ledgerJson)))
  );

  // [来自 …] 仅本地化显示前缀，不改变存储/解析
  const doc = new MockDocument();
  placeGlobals(doc);
  const host = doc.createElement("div");
  renderInsightRich(host as unknown as HTMLElement, "[来自 Kindle · 2024/01/02]\nBody text");
  check(
    "en [来自 …] 来源标记在 UI 仅本地化显示前缀为 From（存储格式仍为 [来自 …]）",
    host.querySelector(".zz-insight-source-tag")?.textContent === "From Kindle · 2024/01/02"
      && mergeInsightText("A", "B", "kindle", "2024/01/02").includes("---\n[来自 Kindle · 2024/01/02]\nB")
  );
  setLanguage("zh");
  const hostZh = doc.createElement("div");
  renderInsightRich(hostZh as unknown as HTMLElement, "[来自 Kindle · 2024/01/02]\nBody text");
  check(
    "zh 下 [来自 …] 来源标记显示前缀仍为「来自」",
    hostZh.querySelector(".zz-insight-source-tag")?.textContent === "来自 Kindle · 2024/01/02"
  );
  resetZh();
}

/* =====================================================================
   7b. 英文 locale 下导入账本落盘探针：zh 与 en 完全一致（基线中文存储字面量）
   ===================================================================== */
console.log("英文 locale 下账本落盘探针（zh/en 相等）");
{
  function probeBookNote(name: string, key: string, author: string): string {
    return [
      "---",
      "start: 2024/01/01",
      `book_key: ${key}`,
      "cover:",
      `name: ${name}`,
      "author:",
      `  - ${author}`,
      "description:",
      "score:",
      "category:",
      "source:",
      "  - Kindle",
      "status: 在读",
      "---",
      "",
      "## 读书卡片",
      ""
    ].join("\n");
  }

  function probeFiles(): Record<string, string> {
    return {
      "Books/Existing Book.md": probeBookNote("Existing Book", "KEYEXIST", "Existing Author"),
      "Books/Atomic Habits.md": probeBookNote("Atomic Habits", "KEYATOM", "James Clear")
    };
  }

  async function runStorageProbe(language: "zh" | "en", scenario: "kindle" | "apple" | "tauriview") {
    resetZh();
    setLanguage(language);
    const env = makeImportEnv({}, {}, probeFiles());
    await env.service.init();
    const clippingsText = [
      "Atomic Habits (James Clear)",
      "- Your Highlight on page 12 | Location 10-12 | Added on Tuesday, January 2, 2024 10:00:00 AM",
      "Small habits compound over time.",
      "=========="
    ].join("\n");
    let parseResult: ImportParseResult;
    if (scenario === "kindle") {
      const unknownKindle = [
        "- Your Highlight on page 12 | Location 10-12 | Added on Tuesday, January 2, 2024 10:00:00 AM",
        "Unknown meta quote",
        "=========="
      ].join("\n");
      parseResult = env.service.parseKindleFile("My Clippings.txt", new TextEncoder().encode(unknownKindle));
      const preview = await env.service.prepareImport(parseResult);
      const groups = preview.groups.map((group) => ({ ...group }));
      const unknownGroup = groups.find((group) => group.sourceBookId === "kindle:unknown");
      if (!unknownGroup) throw new Error("missing kindle unknown group");
      unknownGroup.action = "existing";
      unknownGroup.targetBookKey = "KEYEXIST";
      unknownGroup.existingSources = ["Kindle"];
      unknownGroup.appendSourceTag = false;
      unknownGroup.conflictReason = undefined;
      await env.service.executeImport({ parseResult, groups });
    } else if (scenario === "apple") {
      const cocoaNow = Math.floor(FIXED_NOW.getTime() / 1000) - 978307200;
      parseResult = mapAppleBooksSqlite({
        annotationRows: [
          {
            pk: 1,
            uuid: "UUID-VALID",
            type: 2,
            asset_id: "ASSET-1",
            selected_text: "Small habits compound over time.",
            note: "",
            creation_date: cocoaNow
          },
          {
            pk: 2,
            uuid: "UUID-ORPHAN",
            type: 2,
            asset_id: "ORPHAN1",
            selected_text: "Orphan quote",
            note: "",
            creation_date: cocoaNow
          }
        ],
        libraryRows: [
          { asset_id: "ASSET-1", title: "Atomic Habits", author: "James Clear", content_type: 1 }
        ],
        now: FIXED_NOW
      });
      const preview = await env.service.prepareImport(parseResult);
      const groups = preview.groups.map((group) => ({ ...group }));
      const orphanGroup = groups.find((group) => group.sourceBookId === "apple:asset:ORPHAN1");
      if (!orphanGroup) throw new Error("missing apple orphan group");
      orphanGroup.action = "skip";
      orphanGroup.rememberSkip = true;
      orphanGroup.targetBookKey = "";
      await env.service.executeImport({ parseResult, groups });
    } else {
      parseResult = parseTauriViewDataset(
        {
          fileName: "",
          libraryJsonText: JSON.stringify({
            books: [{ id: "b1", title: "Atomic Habits", author: "James Clear", kind: "epub" }]
          }),
          annotationFiles: {
            b1: JSON.stringify([
              { id: "h1", text: "Small habits compound over time.", note: "", createdAt: FIXED_NOW.getTime() }
            ]),
            orphan1: JSON.stringify([
              { id: "h2", text: "Orphan quote", note: "", createdAt: FIXED_NOW.getTime() }
            ])
          }
        },
        { now: FIXED_NOW }
      );
      const preview = await env.service.prepareImport(parseResult);
      const groups = preview.groups.map((group) => ({ ...group }));
      const orphanGroup = groups.find((group) => group.sourceBookId === "tauriview:book:orphan1");
      if (!orphanGroup) throw new Error("missing tauriview orphan group");
      orphanGroup.action = "skip";
      orphanGroup.rememberSkip = true;
      orphanGroup.targetBookKey = "";
      await env.service.executeImport({ parseResult, groups });
    }
    const ledgerRaw = env.app.vault.adapter.files.get(".obsidian/plugins/zhaizhai/import-state.json") ?? "";
    return { ledgerRaw, ledger: JSON.parse(ledgerRaw) as Record<string, any>, parseResult };
  }

  check(
    "Kindle 账本 locationLabel 四个基线分支在 en/zh locale 下输出一致中文",
    formatKindleStorageLocationLabel(12, { start: 10, end: 12 }) === "第 12 页 · 位置 #10-12"
      && formatKindleStorageLocationLabel(undefined, { start: 10, end: 12 }) === "位置 #10-12"
      && formatKindleStorageLocationLabel(12, null) === "第 12 页"
      && formatKindleStorageLocationLabel(undefined, null) === "位置信息仅存账本"
      && (() => {
        setLanguage("zh");
        const zh = [
          formatKindleStorageLocationLabel(12, { start: 10, end: 12 }),
          formatKindleStorageLocationLabel(undefined, { start: 10, end: 12 }),
          formatKindleStorageLocationLabel(12, null),
          formatKindleStorageLocationLabel(undefined, null)
        ].join("|");
        setLanguage("en");
        const en = [
          formatKindleStorageLocationLabel(12, { start: 10, end: 12 }),
          formatKindleStorageLocationLabel(undefined, { start: 10, end: 12 }),
          formatKindleStorageLocationLabel(12, null),
          formatKindleStorageLocationLabel(undefined, null)
        ].join("|");
        return zh === en;
      })()
  );

  // ---- Kindle：未知书名 Mapping.sourceTitle + items.extra.locationLabel ----
  const kindleZh = await runStorageProbe("zh", "kindle");
  const kindleEn = await runStorageProbe("en", "kindle");
  const kindleEnItem = Object.values(kindleEn.ledger.items)[0] as Record<string, any>;
  const kindleEnMapping = (kindleEn.ledger.bookMappings as Array<Record<string, any>>)[0];
  check(
    "en Kindle 账本：未知书名 bookMappings.sourceTitle 与 items.extra.locationLabel 均保持基线中文，与 zh 落盘逐字节一致",
    kindleZh.ledgerRaw === kindleEn.ledgerRaw
      && kindleEnMapping?.sourceTitle === "（未识别书名 / 元数据缺失）"
      && kindleEnItem?.extra?.locationLabel === "第 12 页 · 位置 #10-12"
      && kindleEn.ledger.runs?.[0]?.fileLabel === "My Clippings.txt"
      && kindleZh.ledger.bookMappings?.[0]?.sourceTitle === kindleEnMapping?.sourceTitle,
    JSON.stringify({ zh: kindleZh.ledger, en: kindleEn.ledger }, null, 2).slice(0, 2000)
  );

  // ---- Apple：默认 fileLabel + 孤儿 skippedBooks.sourceTitle + items.extra.locationLabel ----
  const appleZh = await runStorageProbe("zh", "apple");
  const appleEn = await runStorageProbe("en", "apple");
  const appleEnItem = Object.values(appleEn.ledger.items)[0] as Record<string, any>;
  const appleEnSkipped = (appleEn.ledger.skippedBooks as Array<Record<string, any>>)[0];
  check(
    "en Apple 账本：默认 runs.fileLabel / 孤儿 skippedBooks.sourceTitle / extra.locationLabel 保持基线中文，与 zh 落盘逐字节一致",
    appleZh.ledgerRaw === appleEn.ledgerRaw
      && appleEn.ledger.runs?.[0]?.fileLabel === "Apple Books 副本（AEAnnotation + BKLibrary）"
      && appleEnSkipped?.sourceTitle === "（未匹配书目 · ORPHAN1）"
      && appleEnItem?.extra?.locationLabel === "EPUB · 页码/章节留空（CFI 仅存账本）"
      && appleEn.ledger.runs?.[0]?.fileLabel === appleZh.ledger.runs?.[0]?.fileLabel,
    JSON.stringify({ zh: appleZh.ledger, en: appleEn.ledger }, null, 2).slice(0, 2200)
  );

  // ---- TauriView：默认 fileLabel + 孤儿 skippedBooks.sourceTitle ----
  const tauriZh = await runStorageProbe("zh", "tauriview");
  const tauriEn = await runStorageProbe("en", "tauriview");
  const tauriEnSkipped = (tauriEn.ledger.skippedBooks as Array<Record<string, any>>)[0];
  check(
    "en TauriView 账本：默认 runs.fileLabel 与孤儿 skippedBooks.sourceTitle 保持基线中文，与 zh 落盘逐字节一致",
    tauriZh.ledgerRaw === tauriEn.ledgerRaw
      && tauriEn.ledger.runs?.[0]?.fileLabel === "TauriView 本地书库"
      && tauriEnSkipped?.sourceTitle === "未匹配书目（orphan1）"
      && tauriEn.ledger.runs?.[0]?.fileLabel === tauriZh.ledger.runs?.[0]?.fileLabel,
    JSON.stringify({ zh: tauriZh.ledger, en: tauriEn.ledger }, null, 2).slice(0, 2200)
  );

  // ---- 空 quotePreview（summarizeQuote）写入账本仍为基线中文 ----
  function emptyQuoteLedgerProbe(language: "zh" | "en"): string {
    resetZh();
    setLanguage(language);
    const state = recordActiveItem(emptyImportState(), {
      sourceId: "s-empty",
      sourceHash: "hash-empty",
      bookKey: "KEYEMPTY",
      cardPath: "Excerpts/empty.md",
      importedAt: FIXED_NOW.toISOString(),
      status: "active",
      source: "kindle",
      sourceBookId: "b-empty",
      quotePreview: summarizeQuote(""),
      sourceDate: "2024/01/02"
    });
    return serializeImportState(state);
  }
  const emptyZh = emptyQuoteLedgerProbe("zh");
  const emptyEn = emptyQuoteLedgerProbe("en");
  check(
    "en 空 quotePreview 落盘仍为基线中文占位且 zh/en 序列化完全一致",
    summarizeQuote("") === "（无摘抄正文）"
      && emptyZh === emptyEn
      && emptyEn.includes('"quotePreview": "（无摘抄正文）"'),
    `${emptyZh} | ${emptyEn}`
  );

  // ---- 英文界面渲染账本/预览时按需本地化存储占位，不改变存储值 ----
  const doc = new MockDocument();
  placeGlobals(doc);
  const placeholderLedger = {
    version: 1 as const,
    updatedAt: "2026-12-24T10:00:00.000Z",
    bookMappings: [
      {
        source: "kindle" as const,
        sourceBookId: "kindle:unknown",
        sourceTitle: IMPORT_STORAGE_TEXT.kindleUnknownTitle,
        sourceAuthor: "",
        bookKey: "KEYEXIST",
        updatedAt: "2026-12-24T10:00:00.000Z"
      }
    ],
    items: {},
    ignored: [
      {
        sourceId: "s-placeholder",
        source: "apple" as const,
        bookKey: "KEYATOM",
        bookName: "（未匹配书目 · ORPHAN1）",
        quotePreview: IMPORT_STORAGE_TEXT.emptyQuotePreview,
        sourceDate: "2024/01/02",
        cardPath: "Excerpts/empty.md",
        deletedAt: "2026-12-24T10:00:00.000Z",
        reason: "manual-skip" as const
      }
    ],
    skippedBooks: [],
    runs: [
      {
        id: "run-1",
        at: "2026/12/24 10:00",
        source: "tauriview" as const,
        fileLabel: IMPORT_STORAGE_TEXT.tauriDefaultFileName,
        createdCount: 0,
        createdBooks: 0,
        skippedImported: 0,
        skippedIgnored: 1,
        skippedInvalid: 0,
        failedCount: 0
      }
    ]
  };
  setLanguage("en");
  const placeholderFx = makeWorkspace(doc, { ledgerState: placeholderLedger });
  const placeholderState = (placeholderFx.workspace as unknown as { state: Record<string, unknown> }).state;
  Object.assign(placeholderState, { view: "ledger", ledgerTab: "ignored", ledgerSourceFilter: "all", ledgerBookFilter: "all", ledgerSearch: "" });
  const ignoredEnRoot = placeholderFx.paint();
  const ignoredEnText = ignoredEnRoot.textContent;
  check(
    "en 账本渲染：基线中文占位（bookName/quotePreview）按显示映射为英文，不修改存储值",
    ignoredEnText.includes("(Unmatched book · ORPHAN1)")
      && ignoredEnText.includes("(No excerpt text)")
      && !ignoredEnText.includes("（未匹配书目 · ORPHAN1）")
      && !ignoredEnText.includes("（无摘抄正文）")
      && placeholderLedger.ignored[0].bookName === "（未匹配书目 · ORPHAN1）"
      && placeholderLedger.ignored[0].quotePreview === "（无摘抄正文）",
    ignoredEnText
  );
  Object.assign(placeholderState, { ledgerTab: "mappings" });
  const mappingsEnRoot = placeholderFx.paint();
  const mappingsEnText = mappingsEnRoot.textContent;
  check(
    "en 账本渲染：基线中文 bookMappings.sourceTitle / runs.fileLabel 显示为英文",
    mappingsEnText.includes("(Unknown title / missing metadata)")
      && mappingsEnText.includes("TauriView local library")
      && !mappingsEnText.includes(IMPORT_STORAGE_TEXT.kindleUnknownTitle)
      && !mappingsEnText.includes(IMPORT_STORAGE_TEXT.tauriDefaultFileName)
      && placeholderLedger.bookMappings[0].sourceTitle === IMPORT_STORAGE_TEXT.kindleUnknownTitle
      && placeholderLedger.runs[0].fileLabel === IMPORT_STORAGE_TEXT.tauriDefaultFileName,
    mappingsEnText
  );
  resetZh();
  const placeholderZhFx = makeWorkspace(doc, { ledgerState: placeholderLedger });
  const placeholderZhState = (placeholderZhFx.workspace as unknown as { state: Record<string, unknown> }).state;
  Object.assign(placeholderZhState, { view: "ledger", ledgerTab: "ignored", ledgerSourceFilter: "all", ledgerBookFilter: "all", ledgerSearch: "" });
  const ignoredZhText = placeholderZhFx.paint().textContent;
  check(
    "zh 账本渲染恢复基线中文占位（未匹配书目 / 无摘抄正文 / 手动跳过）",
    ignoredZhText.includes("（未匹配书目 · ORPHAN1）")
      && ignoredZhText.includes("（无摘抄正文）")
      && ignoredZhText.includes("导入时手动跳过")
  );

  // ---- 预览界面（Step 3 / Step 4）渲染基线中文占位时按需本地化显示 ----
  setLanguage("en");
  const previewFx = makeWorkspace(doc);
  const storedUnknownGroup: ImportBookGroup = {
    source: "kindle",
    sourceBookId: "b-unknown",
    sourceTitle: IMPORT_STORAGE_TEXT.kindleUnknownTitle,
    sourceAuthor: "",
    isUnknownMeta: true,
    matchOrigin: "unknown",
    candidates: [],
    action: "pending",
    targetBookKey: "",
    rememberSkip: false,
    conflictReason: "Source has no valid title",
    newBookDraft: { name: "", author: "", source: "Kindle", status: "在读" }
  };
  const storedUnknownItem = makeItem({
    sourceId: "s-unknown",
    sourceBookId: "b-unknown",
    sourceBookTitle: IMPORT_STORAGE_TEXT.kindleUnknownTitle
  });
  const previewState = (previewFx.workspace as unknown as { state: Record<string, unknown> }).state;
  Object.assign(previewState, {
    step: 3,
    source: "kindle",
    parseResult: makeParseResult({ items: [storedUnknownItem] }),
    groups: [storedUnknownGroup],
    classified: [{ item: storedUnknownItem, group: storedUnknownGroup, bucket: "skipped", label: "Skipped" }],
    summary: {
      newCount: 0,
      mergeCount: 0,
      undecidedMergeCount: 0,
      conflictCount: 0,
      importedCount: 0,
      ignoredCount: 0,
      skippedCount: 1,
      pendingBooks: 1,
      newBooksCount: 0
    },
    plannedPaths: {},
    mergeDecisions: {},
    previewError: null,
    busy: false
  });
  const storedPreviewEnText = previewFx.paint().textContent;
  Object.assign(previewState, {
    step: 4,
    parseResult: makeParseResult({
      source: "apple",
      skippedRecords: [
        {
          key: "apple:skip:pdf:1",
          source: "apple",
          category: "pdf",
          label: "PDF highlights are out of scope (2 skipped)",
          count: 1,
          quotePreview: IMPORT_STORAGE_TEXT.emptyQuotePreview,
          bookTitle: IMPORT_STORAGE_TEXT.appleOrphanTitleNoAsset
        }
      ]
    }),
    source: "apple",
    groups: [],
    classified: [],
    summary: {
      newCount: 0,
      mergeCount: 0,
      undecidedMergeCount: 0,
      conflictCount: 0,
      importedCount: 0,
      ignoredCount: 0,
      skippedCount: 1,
      pendingBooks: 0,
      newBooksCount: 0
    },
    deferredItemsExpanded: true
  });
  const storedDeferredEnText = previewFx.paint().textContent;
  check(
    "en 预览渲染：Step 3 未知书名与 Step 4 跳过明细占位按显示映射本地化，不改写存储值",
    storedPreviewEnText.includes("(Unknown title / missing metadata)")
      && !storedPreviewEnText.includes(IMPORT_STORAGE_TEXT.kindleUnknownTitle)
      && storedDeferredEnText.includes("(Unmatched book)")
      && storedDeferredEnText.includes("(No excerpt text)")
      && !storedDeferredEnText.includes(IMPORT_STORAGE_TEXT.emptyQuotePreview)
      && storedUnknownGroup.sourceTitle === IMPORT_STORAGE_TEXT.kindleUnknownTitle,
    `${storedPreviewEnText}\n---\n${storedDeferredEnText}`
  );

  // ---- localizeImportStoredText 显示映射覆盖全部已知基线占位/默认名 ----
  setLanguage("zh");
  const zhMapped = [
    IMPORT_STORAGE_TEXT.kindleUnknownTitle,
    IMPORT_STORAGE_TEXT.appleOrphanTitleNoAsset,
    "（未匹配书目 · ORPHAN1）",
    "（元数据缺失）",
    "（元数据缺失 · ASSET1）",
    "未匹配书目（orphan1）",
    IMPORT_STORAGE_TEXT.tauriUnknownBookTitle,
    IMPORT_STORAGE_TEXT.appleLocationLabel,
    IMPORT_STORAGE_TEXT.kindleLocationLedgerOnly,
    "第 12 页 · 位置 #10-12",
    "第 12 页",
    "位置 #10-12",
    IMPORT_STORAGE_TEXT.emptyQuotePreview,
    IMPORT_STORAGE_TEXT.appleDefaultFileName,
    IMPORT_STORAGE_TEXT.appleAutoOriginalFileName,
    IMPORT_STORAGE_TEXT.appleCopyFileName,
    IMPORT_STORAGE_TEXT.tauriDefaultFileName,
    "TauriView 手动选择（3 个标注文件）"
  ].map((value) => localizeImportStoredText(value));
  const sourceValues = [
    IMPORT_STORAGE_TEXT.kindleUnknownTitle,
    IMPORT_STORAGE_TEXT.appleOrphanTitleNoAsset,
    "（未匹配书目 · ORPHAN1）",
    "（元数据缺失）",
    "（元数据缺失 · ASSET1）",
    "未匹配书目（orphan1）",
    IMPORT_STORAGE_TEXT.tauriUnknownBookTitle,
    IMPORT_STORAGE_TEXT.appleLocationLabel,
    IMPORT_STORAGE_TEXT.kindleLocationLedgerOnly,
    "第 12 页 · 位置 #10-12",
    "第 12 页",
    "位置 #10-12",
    IMPORT_STORAGE_TEXT.emptyQuotePreview,
    IMPORT_STORAGE_TEXT.appleDefaultFileName,
    IMPORT_STORAGE_TEXT.appleAutoOriginalFileName,
    IMPORT_STORAGE_TEXT.appleCopyFileName,
    IMPORT_STORAGE_TEXT.tauriDefaultFileName,
    "TauriView 手动选择（3 个标注文件）"
  ];
  setLanguage("en");
  const enMapped = sourceValues.map((value) => localizeImportStoredText(value));
  check(
    "localizeImportStoredText：zh 下映射结果保持基线中文文案，en 下全部转为英文且不改写原值",
    zhMapped.every((value, index) => value === sourceValues[index])
      && enMapped.every((value) => value.trim().length > 0 && !hasCjk(value))
      && enMapped[0] === "(Unknown title / missing metadata)"
      && enMapped[2] === "(Unmatched book · ORPHAN1)"
      && enMapped[4] === "(Missing metadata · ASSET1)"
      && enMapped[5] === "Unmatched book (orphan1)"
      && enMapped[9] === "Page 12 · Location #10-12"
      && enMapped[12] === "(No excerpt text)"
      && enMapped[13] === "Apple Books copy (AEAnnotation + BKLibrary)"
      && enMapped[17] === "TauriView manual selection (3 annotation files)"
      && localizeImportStoredText("My Own Book") === "My Own Book"
      && localizeImportStoredText("") === ""
  );
  resetZh();
}

/* =====================================================================
   8. 源码与样式静态约束
   ===================================================================== */
console.log("源码与样式静态约束");
{
  const importViewSource = await readFile("src/ui/import-view.ts", "utf8");
  const offending = importViewSource.split("\n").map((line, index) => ({ line, index: index + 1 }))
    .filter(({ line }) => {
      const trimmed = line.trim();
      if (!CJK_RE.test(line)) return false;
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return false;
      if (/\.test\(text\)/.test(line)) return false;
      return true;
    });
  check(
    "import-view.ts 除注释与兼容中文错误分类的匹配正则外无硬编码中文",
    offending.length === 0,
    offending.map((item) => `${item.index}: ${item.line.trim()}`).join("\n")
  );
  const importServiceSource = await readFile("src/services/import-service.ts", "utf8");
  const serviceOffending = importServiceSource.split("\n").map((line, index) => ({ line, index: index + 1 }))
    .filter(({ line }) => {
      const trimmed = line.trim();
      if (!CJK_RE.test(line)) return false;
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return false;
      return true;
    });
  check(
    "import-service.ts 除注释外无硬编码中文",
    serviceOffending.length === 0,
    serviceOffending.map((item) => `${item.index}: ${item.line.trim()}`).join("\n")
  );
  const css = await readFile("styles.css", "utf8");
  const marker = "/* ===== 导入视图英文长文案窄屏换行适配（仅 .zz-imp-shell 作用域，无 !important） ===== */";
  const start = css.indexOf(marker);
  const end = css.indexOf("/* ===== 工作台英文长文案窄屏换行适配", start);
  const section = start >= 0 && end > start ? css.slice(start, end) : "";
  const sectionBody = section.slice(section.indexOf("\n"));
  const selectorLines = sectionBody.split("\n").filter((line) => line.trim().endsWith("{"));
  check(
    "styles.css 导入视图英文换行适配仅作用 .zz-imp-shell 且零 !important / 无全局污染",
    start >= 0
      && section.length > 100
      && !sectionBody.includes("!important")
      && !sectionBody.includes("zhaizhai-view")
      && !sectionBody.includes("markdown-preview")
      && !sectionBody.includes(".zz-book-embed")
      && !sectionBody.includes(":root")
      && selectorLines.length > 0
      && selectorLines.every((line) => line.trim().startsWith(".zz-imp-shell") || line.trim().startsWith("@container zz"))
      && sectionBody.includes(".zz-imp-shell .zz-imp-headbar")
      && sectionBody.includes("flex-wrap: wrap"),
    selectorLines.filter((line) => !line.trim().startsWith(".zz-imp-shell") && !line.trim().startsWith("@container zz")).join("\n")
  );
}

/* =====================================================================
   9. 末尾恢复默认 zh
   ===================================================================== */
{
  resetZh();
  check(
    "测试结束恢复默认 auto + zh",
    getCurrentLocale() === "zh" && t("import.view.titleWizard") === "高亮导入"
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} i18n import test(s) failed`);
  process.exit(1);
}
console.log("all i18n import tests passed");
