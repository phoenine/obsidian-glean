/**
 * P3 高亮导入服务（Obsidian 侧编排）：
 * - 解析结果 → 账本对账 → 书目匹配 → 预览分类/5 桶统计 → 批量执行/取消/重试
 * - 账本读写事务化（先保存后提交内存状态），失败给可读错误且不留半套状态
 * - 删除/重命名事件维护墓碑与路径；支持恢复导入、清除忽略记录、解除书目关联
 */
import { App, Platform, TFile, normalizePath } from "obsidian";
import type { BookService } from "./book-service";
import type { ExcerptService } from "./excerpt-service";
import {
  APPLE_SQLITE_BINARY,
  readAppleBooksCopy,
  stageAppleBooksCopy,
  SystemSqliteReader,
  type AppleBooksSqliteReader,
  type SelectedLocalFile
} from "./apple-books-reader";
import {
  buildApplePermissionErrorResult,
  createNodeAppleAccessFs,
  defaultIsAppleBooksRunning,
  inspectAppleAccessStatus as inspectAppleAccessStatusWith,
  openApplePrivacySettings,
  readAppleBooksAutomatically,
  readAppleTmpCopy,
  resolveDefaultAppleDocumentsRoot,
  resolveDefaultAppleTempRoot,
  type AppleAccessFs
} from "./apple-books-access";
import { ImportStateStore, type ImportStateStorageAdapter } from "./import-state-store";
import { buildAppleErrorResult } from "../utils/apple-import";
import {
  APPLE_TMP_COPY_DIR,
  classifyAppleAccessError,
  type AppleAccessStatus
} from "../utils/apple-access";
import { buildImportBookGroups, countPendingBooks, newBookNameError } from "../utils/book-match";
import { parseKindleClippings } from "../utils/kindle-import";
import {
  applyCardDeleted,
  applyGroupPersistence,
  applyVaultRename,
  clearIgnored as clearIgnoredPure,
  cloneImportState,
  emptyImportState,
  findBookMapping,
  linkBookMapping,
  normalizeImportState,
  prependRunRecord,
  reconcileMissingCards,
  recordActiveItem,
  restoreIgnored as restoreIgnoredPure,
  unlinkBookMapping as unlinkBookMappingPure,
  updateRunRecord,
  type ReconcileResult
} from "../utils/import-ledger";
import {
  formatFilenameTimestampLocal,
  formatRunTimeLocal,
  normalizeAuthorList,
  normalizeTitleBase,
  stableHash,
  summarizeQuote
} from "../utils/import-normalize";
import {
  buildImportPreview,
  buildInitialPerBookResults
} from "../utils/import-preview";
import type {
  ClassifiedImportItem,
  ImportBookGroup,
  ImportExecutionProgress,
  ImportExecutionResult,
  ImportFailedItem,
  ImportIgnoredReason,
  ImportItemRecord,
  ImportLedgerSummary,
  ImportParseResult,
  ImportParsedItem,
  ImportPerBookResult,
  ImportPreview,
  ImportSource,
  ImportState,
  MatchBook
} from "../utils/import-types";
import type { Book, ZhaiZhaiSettings } from "../types";

export interface ImportServiceOptions {
  pluginDir?: string;
  pluginId?: string;
  store?: ImportStateStore;
  reader?: AppleBooksSqliteReader;
  now?: () => Date;
  platform?: { isMacOS: boolean; isDesktop: boolean };
  /** Apple Books 自动读取/手动 /tmp 读取的可注入依赖（测试用）。 */
  appleDocumentsRoot?: string;
  appleTempRoot?: string;
  appleTmpCopyDir?: string;
  appleAccessFs?: AppleAccessFs;
  isAppleBooksRunning?: () => Promise<boolean>;
  openAppleSettings?: () => Promise<void>;
}

interface ResolvedBook {
  bookKey: string;
  name: string;
  basename: string;
  path?: string;
}

interface RunExecutionParams {
  parseResult: ImportParseResult;
  groups: ImportBookGroup[];
  onProgress?: (progress: ImportExecutionProgress) => void;
  shouldCancel?: () => boolean;
}

function sourceTagFor(source: ImportSource): string {
  return source === "apple" ? "APPLE" : "Kindle";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delayTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}


function extractBookKeyFromContent(content: string): string {
  const match = /^book_key:\s*(.+?)\s*$/m.exec(content);
  if (!match) return "";
  return match[1].trim().replace(/^["']|["']$/g, "");
}

export class ImportService {
  private state: ImportState = emptyImportState();
  private loadError: string | null = null;
  private initialized = false;
  private store: ImportStateStore;
  private reader: AppleBooksSqliteReader;
  private nowFn: () => Date;
  private platform: { isMacOS: boolean; isDesktop: boolean };
  private appleFs: AppleAccessFs;
  private appleDocumentsRootOption?: string;
  private appleTempRootOption?: string;
  private appleTmpCopyDir: string;
  private isBooksRunningFn: () => Promise<boolean>;
  private openSettingsFn: () => Promise<void>;
  private mutationChain: Promise<unknown> = Promise.resolve();
  private inPluginDeletePaths = new Set<string>();

  constructor(
    private app: App,
    private getSettings: () => ZhaiZhaiSettings,
    private books: BookService,
    private excerpts: ExcerptService,
    options: ImportServiceOptions = {}
  ) {
    this.nowFn = options.now ?? (() => new Date());
    this.reader = options.reader ?? new SystemSqliteReader(APPLE_SQLITE_BINARY);
    this.platform = options.platform ?? { isMacOS: Platform.isMacOS, isDesktop: Platform.isDesktop };
    this.appleFs = options.appleAccessFs ?? createNodeAppleAccessFs();
    this.appleDocumentsRootOption = options.appleDocumentsRoot;
    this.appleTempRootOption = options.appleTempRoot;
    this.appleTmpCopyDir = options.appleTmpCopyDir ?? APPLE_TMP_COPY_DIR;
    this.isBooksRunningFn = options.isAppleBooksRunning ?? defaultIsAppleBooksRunning;
    this.openSettingsFn = options.openAppleSettings ?? (() => openApplePrivacySettings());
    if (options.store) {
      this.store = options.store;
    } else {
      const configDir = normalizePath(this.app.vault.configDir || ".obsidian");
      const pluginId = options.pluginId ?? "zhaizhai";
      const pluginDir = options.pluginDir ?? normalizePath(`${configDir}/plugins/${pluginId}`);
      const adapter = this.app.vault.adapter as unknown as ImportStateStorageAdapter;
      this.store = new ImportStateStore(adapter, pluginDir);
    }
  }

  /** 启动加载账本：失败时记录可读错误并阻断账本写操作（不覆盖损坏文件、不建半套状态）。 */
  async init(): Promise<void> {
    this.initialized = true;
    try {
      this.state = await this.store.load();
      this.loadError = null;
    } catch (error) {
      this.loadError = errorMessage(error);
      this.state = emptyImportState();
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) await this.init();
  }

  private async ensureReady(): Promise<void> {
    await this.ensureInitialized();
    if (this.loadError) throw new Error(this.loadError);
  }

  getLoadError(): string | null {
    return this.loadError;
  }

  getLedgerPath(): string {
    return this.store.filePath;
  }

  isAppleImportSupported(): boolean {
    return this.platform.isDesktop && this.platform.isMacOS;
  }

  getLedgerState(): ImportState {
    return this.state;
  }

  summary(): ImportLedgerSummary {
    return {
      totalActive: Object.keys(this.state.items).length,
      mappingCount: this.state.bookMappings.length,
      ignoredCount: this.state.ignored.length,
      skippedBookCount: this.state.skippedBooks.length,
      lastRun: this.state.runs[0],
      filePath: this.store.filePath,
      loadError: this.loadError
    };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.mutationChain.then(task, task);
    this.mutationChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async commitState(next: ImportState): Promise<void> {
    if (this.loadError) throw new Error(this.loadError);
    // 写盘前再校验一次，确保不会把非法状态写入磁盘
    normalizeImportState(next);
    await this.store.save(next);
    // 提交内存状态时保留独立副本，避免后续草稿修改污染已提交状态
    this.state = cloneImportState(next);
  }

  /* ============================ 解析入口 ============================ */

  parseKindleFile(fileName: string, bytes: Uint8Array | ArrayBuffer | string): ImportParseResult {
    return parseKindleClippings(bytes, { fileName, now: this.nowFn() });
  }

  /** 读取用户选择的 Apple Books 副本文件（只读副本，不改原库）。 */
  async loadAppleSelection(files: readonly SelectedLocalFile[]): Promise<ImportParseResult> {
    await this.ensureInitialized();
    const label = files.map((file) => file.name).filter(Boolean).slice(0, 3).join(" + ") || "Apple Books 副本";
    if (!this.isAppleImportSupported()) {
      return buildAppleErrorResult({
        fileName: label,
        checks: [
          {
            status: "error",
            title: "当前平台不支持 Apple Books 副本导入",
            desc: "Apple Books 导入仅支持 macOS 桌面端 Obsidian；当前平台不可用。桌面端可使用「授权自动读取」或「手动副本 / 复制命令（无需授权）」。"
          }
        ],
        validationError: "Apple Books 导入仅支持 macOS 桌面端；请改用 Kindle My Clippings.txt 或切换到 macOS 桌面端。"
      });
    }
    let staged: Awaited<ReturnType<typeof stageAppleBooksCopy>> | null = null;
    try {
      staged = await stageAppleBooksCopy(files);
      return await readAppleBooksCopy({
        annotationPath: staged.annotationPath,
        libraryPath: staged.libraryPath,
        annotationName: staged.annotationName,
        libraryName: staged.libraryName,
        hasAnnotationWal: staged.hasAnnotationWal,
        hasLibraryWal: staged.hasLibraryWal,
        reader: this.reader,
        now: this.nowFn()
      });
    } catch (error) {
      const message = errorMessage(error);
      const accessKind = classifyAppleAccessError(error);
      if (accessKind === "permission") {
        return buildApplePermissionErrorResult(message);
      }
      const checks = [
        { status: "error" as const, title: "Apple Books 副本读取失败", desc: message },
        {
          status: "warn" as const,
          title: "只读保护与排查提示",
          desc: "请先 ⌘Q 完全退出 Apple Books，再将 AEAnnotation/AEAnnotation*.sqlite 与 BKLibrary/BKLibrary*.sqlite 及伴随 -wal/-shm 复制到临时文件夹后重新选择；插件仅读取所选副本，不修改原库内容。"
        }
      ];
      return buildAppleErrorResult({ fileName: label, checks, validationError: `无法读取所选副本：${message}` });
    } finally {
      if (staged) await staged.cleanup();
    }
  }

  private getAppleDocumentsRoot(): string {
    return this.appleDocumentsRootOption ?? resolveDefaultAppleDocumentsRoot();
  }

  private getAppleTempRoot(): string {
    return this.appleTempRootOption ?? resolveDefaultAppleTempRoot();
  }

  private buildApplePlatformErrorResult(action: string): ImportParseResult {
    const result = buildAppleErrorResult({
      fileName: "Apple Books",
      checks: [
        {
          status: "error",
          title: `当前平台不支持 Apple Books ${action}`,
          desc: "Apple Books 自动读取与 /tmp 副本读取仅支持 macOS 桌面端 Obsidian；当前平台不可用，插件不会读取系统原库；手动副本 / 复制命令（无需授权）亦需在桌面端操作。"
        }
      ],
      validationError: "Apple Books 导入仅支持 macOS 桌面端；请改用 Kindle My Clippings.txt 或切换到 macOS 桌面端。"
    });
    return result;
  }

  /** 自动授权读取 Apple Books 原库（复制含 -wal/-shm 临时副本后只读校验，用后清理）。 */
  async loadAppleAuto(): Promise<ImportParseResult> {
    await this.ensureInitialized();
    if (!this.isAppleImportSupported()) return this.buildApplePlatformErrorResult("自动读取");
    return readAppleBooksAutomatically({
      fs: this.appleFs,
      reader: this.reader,
      now: this.nowFn(),
      documentsRoot: this.getAppleDocumentsRoot(),
      tempRoot: this.getAppleTempRoot(),
      isBooksRunning: this.isBooksRunningFn
    });
  }

  /** 读取默认 /tmp/zhaizhai-apple-books/ 中的手动副本（扫描后复用只读校验流程）。 */
  async loadAppleTmpCopy(): Promise<ImportParseResult> {
    await this.ensureInitialized();
    if (!this.isAppleImportSupported()) return this.buildApplePlatformErrorResult("/tmp 副本读取");
    return readAppleTmpCopy({
      fs: this.appleFs,
      reader: this.reader,
      now: this.nowFn(),
      tmpCopyDir: this.appleTmpCopyDir,
      tempRoot: this.getAppleTempRoot(),
      isBooksRunning: this.isBooksRunningFn
    });
  }

  /** 检测系统授权/原库可读性、Books 运行状态与 /tmp 副本是否就绪。 */
  async inspectAppleAccessStatus(): Promise<AppleAccessStatus> {
    await this.ensureInitialized();
    if (!this.isAppleImportSupported()) {
      return {
        supported: false,
        booksRunning: false,
        sourceStatus: "missing",
        sourceDetail: "Apple Books 自动读取仅支持 macOS 桌面端 Obsidian；当前平台不可用。",
        tmpCopyDir: this.appleTmpCopyDir,
        tmpCopyReady: false,
        tmpCopyDetail: "仅支持 macOS 桌面端"
      };
    }
    return inspectAppleAccessStatusWith({
      fs: this.appleFs,
      documentsRoot: this.getAppleDocumentsRoot(),
      tmpCopyDir: this.appleTmpCopyDir,
      isBooksRunning: this.isBooksRunningFn
    });
  }

  /** 打开 macOS 系统设置对应隐私页（失败时回退 open 命令/打开系统设置）。 */
  async openApplePrivacySettings(): Promise<void> {
    if (!this.isAppleImportSupported()) {
      throw new Error("打开系统设置配置 Apple Books 权限仅支持 macOS 桌面端 Obsidian。");
    }
    await this.openSettingsFn();
  }

  /* ============================ 预览准备 ============================ */

  private listMatchBooks(): { full: Book[]; match: MatchBook[] } {
    const all = this.books.listBooks();
    const valid = all.filter((book) => book.bookKey.trim().length > 0);
    return {
      full: valid,
      match: valid.map((book) => ({
        bookKey: book.bookKey,
        name: book.name,
        author: book.author,
        excerptCount: book.excerptCount,
        path: book.path
      }))
    };
  }

  private existingExcerpts() {
    return this.excerpts.listExcerpts().map((excerpt) => ({
      path: excerpt.path,
      bookKey: excerpt.bookKey,
      quote: excerpt.quote,
      insight: excerpt.insight,
      book: excerpt.book
    }));
  }

  /** 账本对账：active 但路径缺失 → ignored；excerpts 目录为空时中止对账防误判。 */
  async reconcileLedger(): Promise<{ moved: number; aborted: boolean }> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const files = this.app.vault.getFiles();
      const excerptsFiles = files.filter((file) => this.excerpts.isExcerptPath(file.path));
      const existingPaths = new Set(files.map((file) => normalizePath(file.path)));
      const result: ReconcileResult = reconcileMissingCards(
        this.state,
        existingPaths,
        { excerptsFolderHasFiles: excerptsFiles.length > 0 },
        this.nowFn().toISOString()
      );
      if (result.changed) await this.commitState(result.state);
      return { moved: result.moved, aborted: result.aborted };
    });
  }

  /** 显式导入进入预览前：先对账账本，再构建书目匹配与分类预览。 */
  async prepareImport(parseResult: ImportParseResult): Promise<ImportPreview> {
    await this.ensureReady();
    await this.reconcileLedger();
    const { match } = this.listMatchBooks();
    const groups = buildImportBookGroups({
      source: parseResult.source,
      rawBooks: parseResult.books,
      books: match,
      ledger: this.state,
      defaultStatus: this.getSettings().defaultStatus
    });
    return this.buildPreviewWithGroups(parseResult, groups);
  }

  /**
   * 从结果页/步骤条回退时重算预览：刷新账本对账与书架，同时保留用户已做的书目归属决定。
   * 不重建 groups（避免丢弃人工解决过的多候选/新建/跳过），仅在最新账本与书架状态下重算摘要。
   */
  async refreshPreviewWithGroups(parseResult: ImportParseResult, groups: ImportBookGroup[]): Promise<ImportPreview> {
    await this.ensureReady();
    await this.reconcileLedger();
    return this.buildPreviewWithGroups(parseResult, groups);
  }

  /** 用户调整书目匹配/新建书草稿/记住跳过后，同步重算预览与 5 桶统计。 */
  buildPreviewWithGroups(parseResult: ImportParseResult, groups: ImportBookGroup[]): ImportPreview {
    if (this.loadError) throw new Error(this.loadError);
    const { match } = this.listMatchBooks();
    return buildImportPreview({
      parseResult,
      groups,
      ledger: this.state,
      books: match,
      existingExcerpts: this.existingExcerpts(),
      existingPaths: this.app.vault.getFiles().map((file) => normalizePath(file.path)),
      excerptsFolder: normalizePath(this.getSettings().excerptsFolder)
    });
  }

  /* ============================ 批量执行 ============================ */

  async executeImport(params: RunExecutionParams): Promise<ImportExecutionResult> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const now = this.nowFn();
      const nowIso = now.toISOString();
      const { full, match } = this.listMatchBooks();
      const preview = buildImportPreview({
        parseResult: params.parseResult,
        groups: params.groups,
        ledger: this.state,
        books: match,
        existingExcerpts: this.existingExcerpts(),
        existingPaths: this.app.vault.getFiles().map((file) => normalizePath(file.path)),
        excerptsFolder: normalizePath(this.getSettings().excerptsFolder)
      });
      const pending = countPendingBooks(params.groups, match);
      if (pending > 0) {
        throw new Error(`还有 ${pending} 本书目待确认匹配，请先在「书目匹配确认」完成归属后再开始导入。`);
      }
      this.validateGroupsForExecution(params.groups, full);

      let draft = cloneImportState(this.state);
      draft = applyGroupPersistence(draft, params.groups, nowIso);

      // 基线匹配已有卡片：写入账本 active（不重复建卡）
      const bookFullByKey = new Map(full.map((book) => [book.bookKey, book]));
      for (const entry of preview.classified) {
        if (entry.bucket !== "imported" || !entry.baselineNew || !entry.baselinePath || !entry.group) continue;
        const targetKey = entry.baselineBookKey ?? entry.group.targetBookKey ?? "";
        const targetBook = targetKey ? bookFullByKey.get(targetKey) : undefined;
        const existingRecord = draft.items[entry.item.sourceId];
        if (existingRecord) continue;
        draft = recordActiveItem(draft, {
          sourceId: entry.item.sourceId,
          sourceHash: entry.item.sourceHash,
          bookKey: targetKey,
          bookName: targetBook?.name
            || (entry.group.action === "new" ? entry.group.newBookDraft.name.trim() : "")
            || entry.group.sourceTitle,
          cardPath: normalizePath(entry.baselinePath),
          importedAt: nowIso,
          status: "active",
          source: entry.item.source,
          sourceBookId: entry.item.sourceBookId,
          quotePreview: summarizeQuote(entry.item.quote || entry.item.insight),
          sourceDate: entry.item.createdText,
          extra: entry.item.extra,
          unstableId: entry.item.unstableId,
          baseline: true
        });
      }

      const perBook = buildInitialPerBookResults(params.groups, match, preview.classified);
      const queue = preview.classified
        .filter((entry) => entry.bucket === "new")
        .map((entry) => entry.item);
      const runId = this.makeRunId(draft, params.parseResult, now);
      const result = await this.runQueue({
        draft,
        preview,
        queue,
        groups: params.groups,
        perBook,
        nowIso,
        nowAt: formatRunTimeLocal(now),
        runId,
        source: params.parseResult.source,
        fileName: params.parseResult.fileName,
        onProgress: params.onProgress,
        shouldCancel: params.shouldCancel,
        baseResult: null
      });
      return result;
    });
  }

  async retryFailedImport(params: {
    result: ImportExecutionResult;
    onProgress?: (progress: ImportExecutionProgress) => void;
    shouldCancel?: () => boolean;
  }): Promise<ImportExecutionResult> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const failed = params.result.failedItems;
      if (failed.length === 0) return params.result;
      const now = this.nowFn();
      const nowIso = now.toISOString();
      const { match } = this.listMatchBooks();
      const draft = cloneImportState(this.state);
      const queue = failed.map((entry) => entry.item);
      const groups = uniqueGroups(failed.map((entry) => entry.group));
      const perBook: ImportPerBookResult[] = params.result.perBook.map((row) => ({ ...row }));
      const emptySummary = {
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
      const previewStub: ImportPreview = {
        parseResult: {
          source: params.result.source,
          fileName: params.result.fileName,
          fileMeta: "",
          checks: [],
          books: [],
          items: [],
          skippedRecords: [],
          summary: emptySummary,
          validationError: null
        },
        groups,
        classified: [],
        summary: {
          newCount: queue.length,
          importedCount: params.result.skippedImported,
          ignoredCount: params.result.skippedIgnored,
          skippedCount: params.result.skippedInvalid,
          pendingBooks: 0,
          newBooksCount: 0
        },
        plannedPaths: {}
      };
      const result = await this.runQueue({
        draft,
        preview: previewStub,
        queue,
        groups,
        perBook,
        nowIso,
        nowAt: formatRunTimeLocal(now),
        runId: params.result.runId,
        source: params.result.source,
        fileName: params.result.fileName,
        onProgress: params.onProgress,
        shouldCancel: params.shouldCancel,
        baseResult: params.result,
        matchBooks: match,
        originalFailedEntries: failed
      });
      return result;
    });
  }

  private validateGroupsForExecution(groups: ImportBookGroup[], fullBooks: Book[]): void {
    const booksByKey = new Map(fullBooks.map((book) => [book.bookKey, book]));
    for (const group of groups) {
      if (group.action === "pending") {
        throw new Error(`书目《${group.sourceTitle}》尚未确认归属。`);
      }
      if (group.action === "existing") {
        if (!group.targetBookKey || !booksByKey.has(group.targetBookKey)) {
          throw new Error(`书目《${group.sourceTitle}》匹配的现有书籍不存在，请重新选择。`);
        }
      }
      if (group.action === "new") {
        if (group.isUnknownMeta) {
          throw new Error("元数据缺失或未匹配书目禁止新建 Unknown 书，请匹配现有书或跳过。");
        }
        const nameError = newBookNameError(group, fullBooks);
        if (nameError) {
          throw new Error(`新书书名校验失败：${nameError}`);
        }
      }
    }
  }

  private makeRunId(state: ImportState, parseResult: ImportParseResult, now: Date): string {
    const base = `run-${stableHash(`${parseResult.source}:${parseResult.fileName}:${now.toISOString()}:${state.runs.length}`).slice(0, 12)}`;
    let candidate = base;
    let suffix = 1;
    while (state.runs.some((run) => run.id === candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  private async runQueue(input: {
    draft: ImportState;
    preview: ImportPreview;
    queue: ImportParsedItem[];
    groups: ImportBookGroup[];
    perBook: ImportPerBookResult[];
    nowIso: string;
    nowAt: string;
    runId: string;
    source: ImportSource;
    fileName: string;
    onProgress?: (progress: ImportExecutionProgress) => void;
    shouldCancel?: () => boolean;
    baseResult: ImportExecutionResult | null;
    matchBooks?: MatchBook[];
    originalFailedEntries?: ImportFailedItem[];
  }): Promise<ImportExecutionResult> {
    const settings = this.getSettings();
    const excerptsFolder = normalizePath(settings.excerptsFolder);
    let draft = cloneImportState(input.draft);
    const fullBooks = this.books.listBooks().filter((book) => book.bookKey.trim().length > 0);
    const bookByKey = new Map<string, ResolvedBook>();
    for (const book of fullBooks) {
      bookByKey.set(book.bookKey, {
        bookKey: book.bookKey,
        name: book.name,
        basename: book.file?.basename ?? book.name,
        path: book.path
      });
    }
    const groupByBookId = new Map(input.groups.map((group) => [group.sourceBookId, group]));
    const previewPaths = input.preview.plannedPaths ?? {};
    const total = input.queue.length;
    let cursor = 0;
    let createdCount = input.baseResult?.createdCount ?? 0;
    let createdBooksCount = input.baseResult?.createdBooksCount ?? 0;
    const failedItems: ImportFailedItem[] = [];
    const recentLogs: { ok: boolean; text: string }[] = [];
    let wasCancelled = false;
    let remainingOnCancel = 0;
    const retryMode = input.baseResult !== null;
    if (retryMode) {
      // 重试时重置相关行的 failed 计数，结束时按剩余失败项重新汇总
      for (const row of input.perBook) row.failed = 0;
    }

    // 恢复 group.createdBookKey 对应的已存在书籍（重试不重复建书）
    for (const group of input.groups) {
      if (group.createdBookKey) {
        const existing = bookByKey.get(group.createdBookKey);
        if (existing) {
          group.createdBookBasename = existing.basename;
          group.createdBookName = existing.name;
        }
      }
    }

    const emit = (label: string): void => {
      input.onProgress?.({
        done: cursor,
        total,
        currentLabel: label,
        recentLogs: [...recentLogs]
      });
    };

    while (cursor < total) {
      if (input.shouldCancel?.()) {
        wasCancelled = true;
        remainingOnCancel = total - cursor;
        break;
      }
      const item = input.queue[cursor];
      const group = groupByBookId.get(item.sourceBookId);
      if (!group) {
        failedItems.push({
          item,
          group: {
            source: item.source,
            sourceBookId: item.sourceBookId,
            sourceTitle: item.sourceBookTitle,
            sourceAuthor: "",
            isUnknownMeta: true,
            matchOrigin: "unknown",
            candidates: [],
            action: "skip",
            targetBookKey: "",
            rememberSkip: false,
            newBookDraft: { name: "", author: "", source: sourceTagFor(item.source), status: settings.defaultStatus }
          },
          fileHint: `${excerptsFolder}/文章摘要_${item.filenameStamp}.md`,
          error: "未找到对应书目分组"
        });
        cursor += 1;
        continue;
      }
      const row = input.perBook.find((entry) => entry.sourceBookId === item.sourceBookId);
      const pendingLabel = `正在写入《${row?.title ?? group?.sourceTitle ?? item.sourceBookTitle}》· 文章摘要_${item.filenameStamp}.md`;
      emit(pendingLabel);

      let plannedPath = previewPaths[item.sourceId] ?? "";
      try {
        const target = await this.ensureTargetBook({
          group,
          draft,
          bookByKey,
          settings,
          nowIso: input.nowIso,
          isRetry: retryMode,
          updateDraft: (next) => {
            draft = next;
          },
          onBookCreated: () => {
            createdBooksCount += 1;
          }
        });
        if (row) {
          row.bookKey = target.bookKey;
          row.bookPath = target.path;
          row.title = target.name;
        }
        plannedPath = plannedPath || this.excerpts.previewImportedExcerptPath(item.sourceDate) || `${excerptsFolder}/文章摘要_${item.filenameStamp}.md`;
        const file = await this.excerpts.createImportedExcerpt({
          bookKey: target.bookKey,
          bookBasename: target.basename,
          quote: item.quote,
          insight: item.insight,
          created: item.sourceDate,
          page: input.source === "kindle" ? item.page : undefined
        });
        createdCount += 1;
        if (row) {
          row.created += 1;
          row.bookKey = target.bookKey;
          row.bookPath = target.path;
          row.title = target.name;
        }
        const record: ImportItemRecord = {
          sourceId: item.sourceId,
          sourceHash: item.sourceHash,
          bookKey: target.bookKey,
          bookName: target.name,
          cardPath: normalizePath(file.path),
          importedAt: input.nowIso,
          status: "active",
          source: item.source,
          sourceBookId: item.sourceBookId,
          quotePreview: summarizeQuote(item.quote || item.insight),
          sourceDate: item.createdText,
          extra: item.extra,
          unstableId: item.unstableId
        };
        draft = recordActiveItem(draft, record);
        recentLogs.push({ ok: true, text: `已写入《${target.name}》· ${file.path}` });
        if (recentLogs.length > 3) recentLogs.shift();
        cursor += 1;
        emit(`已写入《${target.name}》· ${file.path}`);
      } catch (error) {
        const message = errorMessage(error);
        const fileHint = plannedPath || `${excerptsFolder}/文章摘要_${item.filenameStamp}.md`;
        failedItems.push({ item, group, fileHint, error: message });
        if (row) row.failed += 1;
        recentLogs.push({ ok: false, text: `写入失败：${message}` });
        if (recentLogs.length > 3) recentLogs.shift();
        cursor += 1;
        emit(`写入失败《${row?.title ?? group?.sourceTitle ?? item.sourceBookTitle}》· ${message}`);
      }
      if (input.onProgress) await delayTick();
    }

    // 重试过程中取消：未处理的失败项原样保留在失败列表中，便于继续重试
    if (wasCancelled && input.originalFailedEntries && cursor < total) {
      for (const entry of input.originalFailedEntries.slice(cursor)) {
        failedItems.push({ ...entry });
      }
    }

    // 清理重试模式下每本书的剩余失败计数（按最终 failedItems 重算）
    for (const row of input.perBook) {
      const remaining = failedItems.filter((entry) => entry.group?.sourceBookId === row.sourceBookId).length;
      row.failed = remaining;
    }

    // 写入书目映射 / 记住跳过等确认状态
    draft = applyGroupPersistence(draft, input.groups, input.nowIso);
    draft.updatedAt = input.nowIso;
    const skippedImported = input.baseResult?.skippedImported ?? input.preview.summary.importedCount;
    const skippedIgnored = input.baseResult?.skippedIgnored ?? input.preview.summary.ignoredCount;
    const skippedInvalid = input.baseResult?.skippedInvalid ?? input.preview.summary.skippedCount;
    const runId = input.baseResult ? input.baseResult.runId : input.runId;

    if (input.baseResult) {
      draft = updateRunRecord(draft, runId, {
        createdCount,
        createdBooks: createdBooksCount,
        failedCount: failedItems.length
      });
    } else {
      draft = prependRunRecord(draft, {
        id: runId,
        at: input.nowAt,
        source: input.source,
        fileLabel: input.fileName,
        createdCount,
        createdBooks: createdBooksCount,
        skippedImported,
        skippedIgnored,
        skippedInvalid,
        failedCount: failedItems.length
      });
    }
    await this.commitState(draft);

    return {
      source: input.source,
      fileName: input.fileName,
      wasCancelled: wasCancelled || (input.baseResult?.wasCancelled ?? false),
      createdCount,
      createdBooksCount,
      skippedImported,
      skippedIgnored,
      skippedInvalid,
      remainingOnCancel,
      failedItems,
      perBook: input.perBook,
      runId
    };
  }

  private async ensureTargetBook(input: {
    group: ImportBookGroup;
    draft: ImportState;
    bookByKey: Map<string, ResolvedBook>;
    settings: ZhaiZhaiSettings;
    nowIso: string;
    isRetry: boolean;
    updateDraft: (next: ImportState) => void;
    onBookCreated: () => void;
  }): Promise<ResolvedBook> {
    const { group, bookByKey, settings, nowIso } = input;
    if (group.action === "existing") {
      const book = bookByKey.get(group.targetBookKey);
      if (!book) throw new Error(`目标书籍不存在：${group.targetBookKey || "（空）"}`);
      return book;
    }
    if (group.action !== "new") {
      throw new Error(`书目《${group.sourceTitle}》未确认匹配方式`);
    }
    if (group.isUnknownMeta) {
      throw new Error("元数据缺失或未匹配书目禁止新建 Unknown 书");
    }
    const draftName = group.newBookDraft.name.trim();
    const booksForValidation = [...bookByKey.values()].map((book) => ({
      bookKey: book.bookKey,
      name: book.name,
      author: [] as string[],
      path: book.path
    }));
    const nameError = newBookNameError(group, booksForValidation);
    if (nameError) {
      throw new Error(`新书书名校验失败：${nameError}`);
    }

    // 1. 已有创建记录（重试 / 同批次已建）
    if (group.createdBookKey) {
      const existing = bookByKey.get(group.createdBookKey);
      if (existing) {
        group.createdBookName = existing.name;
        group.createdBookBasename = existing.basename;
        return existing;
      }
      // 尝试刷新书架
      const refreshed = this.books.listBooks().find((book) => book.bookKey === group.createdBookKey);
      if (refreshed) {
        const resolved: ResolvedBook = {
          bookKey: refreshed.bookKey,
          name: refreshed.name,
          basename: refreshed.file?.basename ?? refreshed.name,
          path: refreshed.path
        };
        bookByKey.set(resolved.bookKey, resolved);
        group.createdBookName = resolved.name;
        group.createdBookBasename = resolved.basename;
        return resolved;
      }
    }

    const normalizedDraftName = normalizeTitleBase(draftName);
    // 2/3. 仅失败重试时允许按旧映射/同名已建书恢复幂等；用户主动新建首跑绝不取旧书或同名书
    if (input.isRetry) {
      const mapping = findBookMapping(input.draft, group.source, group.sourceBookId);
      if (mapping) {
        const existing = bookByKey.get(mapping.bookKey);
        if (existing) {
          group.createdBookKey = existing.bookKey;
          group.createdBookName = existing.name;
          group.createdBookBasename = existing.basename;
          return existing;
        }
      }
      const sameName = [...bookByKey.values()].find((book) => normalizeTitleBase(book.name) === normalizedDraftName);
      if (sameName) {
        group.createdBookKey = sameName.bookKey;
        group.createdBookName = sameName.name;
        group.createdBookBasename = sameName.basename;
        const linked = linkBookMapping(input.draft, {
          source: group.source,
          sourceBookId: group.sourceBookId,
          sourceTitle: group.sourceTitle,
          sourceAuthor: group.sourceAuthor,
          bookKey: sameName.bookKey,
          updatedAt: nowIso
        });
        input.updateDraft(linked);
        await this.commitState(linked);
        return sameName;
      }
    }

    // 4. 统一走 BookService 规则创建新书（32hex 随机 book_key / 来源标记 / 默认状态）
    const sourceTag = sourceTagFor(group.source);
    const created = await this.books.createBook({
      name: draftName,
      author: normalizeAuthorList(group.newBookDraft.author),
      description: "",
      score: "",
      category: "",
      source: [sourceTag],
      status: group.newBookDraft.status?.trim() || settings.defaultStatus,
      start: "",
      cover: "",
      bookKey: ""
    });
    let bookFile: TFile | null = created;
    if (!bookFile) {
      // 仅失败重试时允许恢复同名已建书；用户明确新建遇到同名冲突必须报错，禁止任取第一本
      if (input.isRetry) {
        const refreshed = this.books
          .listBooks()
          .find((book) => normalizeTitleBase(book.name) === normalizedDraftName);
        if (refreshed) {
          const resolved: ResolvedBook = {
            bookKey: refreshed.bookKey,
            name: refreshed.name,
            basename: refreshed.file?.basename ?? refreshed.name
          };
          bookByKey.set(resolved.bookKey, resolved);
          group.createdBookKey = resolved.bookKey;
          group.createdBookName = resolved.name;
          group.createdBookBasename = resolved.basename;
          const linked = linkBookMapping(input.draft, {
            source: group.source,
            sourceBookId: group.sourceBookId,
            sourceTitle: group.sourceTitle,
            sourceAuthor: group.sourceAuthor,
            bookKey: resolved.bookKey,
            updatedAt: nowIso
          });
          input.updateDraft(linked);
          await this.commitState(linked);
          return resolved;
        }
      }
      throw new Error(`创建书籍失败：《${draftName}》同名文件冲突，请修改书名或选择匹配现有书`);
    }

    const content = await this.app.vault.read(bookFile);
    const bookKey = extractBookKeyFromContent(content);
    if (!bookKey) {
      throw new Error(`创建书籍失败：未能读取《${draftName}》的 book_key`);
    }
    const resolved: ResolvedBook = {
      bookKey,
      name: draftName,
      basename: bookFile.basename,
      path: bookFile.path
    };
    bookByKey.set(bookKey, resolved);
    group.createdBookKey = bookKey;
    group.createdBookName = draftName;
    group.createdBookBasename = bookFile.basename;
    input.onBookCreated();
    const linked = linkBookMapping(input.draft, {
      source: group.source,
      sourceBookId: group.sourceBookId,
      sourceTitle: group.sourceTitle,
      sourceAuthor: group.sourceAuthor,
      bookKey,
      updatedAt: nowIso
    });
    input.updateDraft(linked);
    // 立即持久化映射：即使后续建卡失败或中断，重试/下次导入也能复用该书、不重复建书
    await this.commitState(linked);
    return resolved;
  }

  /* ============================ 删除 / 重命名 / 账本管理 ============================ */

  /** 拾墨内删除路径前登记，确保 Vault delete 事件写入「拾墨内删除」原因。 */
  beginInPluginDelete(cardPath: string): void {
    this.inPluginDeletePaths.add(normalizePath(cardPath));
  }

  endInPluginDelete(cardPath: string): void {
    this.inPluginDeletePaths.delete(normalizePath(cardPath));
  }

  async recordDeletedCard(
    cardPath: string,
    reason: ImportIgnoredReason = "vault-delete"
  ): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const normalized = normalizePath(cardPath);
      const result = applyCardDeleted(this.state, normalized, reason, this.nowFn().toISOString());
      if (!result.changed) return false;
      await this.commitState(result.state);
      return true;
    });
  }

  /** Vault delete 事件：已导入的摘抄卡片写入墓碑（重复导入不复活）；非摘抄路径直接忽略。 */
  async handleVaultFileDeleted(path: string): Promise<boolean> {
    const normalized = normalizePath(path);
    if (!this.excerpts.isExcerptPath(normalized)) return false;
    const reason: ImportIgnoredReason = this.inPluginDeletePaths.has(normalized) ? "glean-delete" : "vault-delete";
    return this.recordDeletedCard(normalized, reason);
  }

  /** Vault rename 事件：迁移账本中 active / ignored 的卡片路径。 */
  async handleVaultFileRenamed(oldPath: string, newPath: string): Promise<boolean> {
    const normalizedOld = normalizePath(oldPath);
    const normalizedNew = normalizePath(newPath);
    if (!this.excerpts.isExcerptPath(normalizedOld) && !this.excerpts.isExcerptPath(normalizedNew)) {
      return false;
    }
    return this.enqueue(async () => {
      await this.ensureReady();
      const result = applyVaultRename(this.state, normalizedOld, normalizedNew);
      if (!result.changed) return false;
      await this.commitState(result.state);
      return true;
    });
  }

  /** 恢复导入：仅取消忽略（移除 ignored 记录），下次导入按正常流程重建。 */
  async restoreIgnored(sourceIds: readonly string[]): Promise<number> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const result = restoreIgnoredPure(this.state, sourceIds);
      if (result.removed === 0) return 0;
      const next = cloneImportState(result.state);
      next.updatedAt = this.nowFn().toISOString();
      await this.commitState(next);
      return result.removed;
    });
  }

  /** 单条 / 批量清除忽略记录（语义同恢复导入，UI 侧负责二次确认）。 */
  async clearIgnored(sourceIds: readonly string[]): Promise<number> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const result = clearIgnoredPure(this.state, sourceIds);
      if (result.removed === 0) return 0;
      const next = cloneImportState(result.state);
      next.updatedAt = this.nowFn().toISOString();
      await this.commitState(next);
      return result.removed;
    });
  }

  /** 解除书目关联：下次导入该书目重新进入匹配确认。 */
  async unlinkBookMapping(source: ImportSource, sourceBookId: string): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const existing = findBookMapping(this.state, source, sourceBookId);
      if (!existing) return false;
      const next = unlinkBookMappingPure(this.state, source, sourceBookId);
      next.updatedAt = this.nowFn().toISOString();
      await this.commitState(next);
      return true;
    });
  }
}

function uniqueGroups(groups: ImportBookGroup[]): ImportBookGroup[] {
  const map = new Map<string, ImportBookGroup>();
  for (const group of groups) {
    if (!map.has(group.sourceBookId)) map.set(group.sourceBookId, group);
  }
  return [...map.values()];
}

export type { ClassifiedImportItem };
