/**
 * P3 高亮导入服务（Obsidian 侧编排）：
 * - 解析结果 → 账本对账 → 书目匹配 → 预览分类/5 桶统计 → 批量执行/取消/重试
 * - 账本读写事务化（先保存后提交内存状态），失败给可读错误且不留半套状态
 * - 删除/重命名事件维护墓碑与路径；支持恢复导入、清除忽略记录、解除书目关联
 */
import { App, Platform, TFile, normalizePath } from "obsidian";
import { DEFAULT_EXCERPT_FILE_PREFIX } from "../constants";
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
import {
  createNodeTauriViewAccessFs,
  inspectTauriViewStatus as inspectTauriViewStatusWith,
  readTauriViewDirectory,
  readTauriViewSelectedFiles,
  resolveDefaultTauriViewDirs,
  type SelectedTauriViewFile,
  type TauriViewAccessFs,
  type TauriViewAccessStatus
} from "./tauriview-reader";
import { ImportStateStore, type ImportStateStorageAdapter } from "./import-state-store";
import { buildAppleErrorResult } from "../utils/apple-import";
import { parseFrontmatterEntries } from "../utils/frontmatter";
import {
  APPLE_TMP_COPY_DIR,
  classifyAppleAccessError,
  type AppleAccessStatus
} from "../utils/apple-access";
import {
  buildImportBookGroups,
  canReuseCreatedBook,
  computeExistingSourcesForBook,
  countPendingBooks,
  findBookCandidates,
  hasSourceTag,
  newBookNameError,
  toCandidate
} from "../utils/book-match";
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
  cleanRawText,
  formatRunTimeLocal,
  normalizeAuthorList,
  normalizeTitleBase,
  stableHash,
  summarizeQuote
} from "../utils/import-normalize";
import {
  buildImportPreview,
  buildInitialPerBookResults,
  mergeInsightText,
  mergeQuoteText,
  resolveOverlapDecision
} from "../utils/import-preview";
import {
  importSourceBookTag,
  type ClassifiedImportItem,
  type ImportBookGroup,
  type ImportExecutionProgress,
  type ImportExecutionResult,
  type ImportFailedItem,
  type ImportIgnoredReason,
  type ImportItemRecord,
  type ImportLedgerSummary,
  type ImportMergeDecision,
  type ImportMergedItemResult,
  type ImportParseResult,
  type ImportParsedItem,
  type ImportPerBookResult,
  type ImportPreview,
  type ImportSource,
  type ImportState,
  type MatchBook
} from "../utils/import-types";
import type { Book, ZhaiZhaiSettings } from "../types";
import {
  isLegacyMatchKey,
  legacyMatchKeyPath,
  matchKeyForBook,
  normalizeBookKey,
  readBookKeyFromContent
} from "../utils/book-key";
import { t } from "../i18n";
import { IMPORT_STORAGE_TEXT } from "../utils/import-storage-text";
import { scheduleTimeout } from "../utils/timers";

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
  /** TauriView 自动探测/目录读取的可注入依赖（测试用）。 */
  tauriviewDirs?: readonly string[];
  tauriviewAccessFs?: TauriViewAccessFs;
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
  mergeDecisions?: Readonly<Record<string, ImportMergeDecision>>;
  /**
   * 用户确认数据预览时的预览结果（含各跨源合并项的目标卡片与 quote/insight/book_key 基线）。
   * 未显式传入时使用本服务最近一次 prepareImport/refreshPreviewWithGroups/buildPreviewWithGroups
   * 为该 parseResult 生成的预览快照；executeImport 不会用执行期重算结果替代该基线。
   */
  confirmedPreview?: ImportPreview;
  onProgress?: (progress: ImportExecutionProgress) => void;
  shouldCancel?: () => boolean;
}

function sourceTagFor(source: ImportSource): string {
  return importSourceBookTag(source);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delayTick(): Promise<void> {
  return new Promise((resolve) => {
    scheduleTimeout(() => resolve(), 0);
  });
}


function extractBookKeyFromContent(content: string): string {
  return readBookKeyFromContent(content);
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
  private tauriviewFs: TauriViewAccessFs;
  private tauriviewDirsOption?: readonly string[];
  private mutationChain: Promise<unknown> = Promise.resolve();
  private inPluginDeletePaths = new Set<string>();
  private previewSnapshots = new WeakMap<ImportParseResult, ImportPreview>();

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
    this.tauriviewFs = options.tauriviewAccessFs ?? createNodeTauriViewAccessFs();
    this.tauriviewDirsOption = options.tauriviewDirs;
    if (options.store) {
      this.store = options.store;
    } else {
      const configDir = normalizePath(this.app.vault.configDir);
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

  isTauriViewAutoSupported(): boolean {
    return this.platform.isDesktop;
  }

  private getTauriViewCandidateDirs(): readonly string[] {
    return this.tauriviewDirsOption ?? resolveDefaultTauriViewDirs();
  }

  async inspectTauriViewStatus(): Promise<TauriViewAccessStatus> {
    await this.ensureInitialized();
    return inspectTauriViewStatusWith({
      fs: this.tauriviewFs,
      candidateDirs: this.getTauriViewCandidateDirs(),
      supported: this.isTauriViewAutoSupported()
    });
  }

  async loadTauriViewAuto(): Promise<ImportParseResult> {
    await this.ensureInitialized();
    const status = await this.inspectTauriViewStatus();
    if (!status.ready) {
      return readTauriViewDirectory({
        fs: this.tauriviewFs,
        dirPath: status.resolvedDir,
        now: this.nowFn()
      });
    }
    return readTauriViewDirectory({
      fs: this.tauriviewFs,
      dirPath: status.resolvedDir,
      now: this.nowFn()
    });
  }

  async loadTauriViewDirectory(dirPath: string): Promise<ImportParseResult> {
    await this.ensureInitialized();
    return readTauriViewDirectory({
      fs: this.tauriviewFs,
      dirPath,
      now: this.nowFn()
    });
  }

  async loadTauriViewSelection(files: readonly SelectedTauriViewFile[]): Promise<ImportParseResult> {
    await this.ensureInitialized();
    return readTauriViewSelectedFiles(files, { now: this.nowFn() });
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
    const label = files.map((file) => file.name).filter(Boolean).slice(0, 3).join(" + ") || IMPORT_STORAGE_TEXT.appleCopyFileName;
    if (!this.isAppleImportSupported()) {
      return buildAppleErrorResult({
        fileName: label,
        checks: [
          {
            status: "error",
            title: t("import.service.appleUnsupportedTitle"),
            desc: t("import.service.appleUnsupportedDesc")
          }
        ],
        validationError: t("import.service.appleUnsupportedValidation")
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
        { status: "error" as const, title: t("import.service.appleCopyReadFailTitle"), desc: message },
        {
          status: "warn" as const,
          title: t("import.service.readOnlyTipTitle"),
          desc: t("import.service.readOnlyTipDesc")
        }
      ];
      return buildAppleErrorResult({
        fileName: label,
        checks,
        validationError: t("import.service.appleCopyReadFailValidation", { error: message })
      });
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
          title: t("import.service.platformUnsupportedTitle", { action }),
          desc: t("import.service.platformUnsupportedDesc")
        }
      ],
      validationError: t("import.service.appleUnsupportedValidation")
    });
    return result;
  }

  /** 自动授权读取 Apple Books 原库（复制含 -wal/-shm 临时副本后只读校验，用后清理）。 */
  async loadAppleAuto(): Promise<ImportParseResult> {
    await this.ensureInitialized();
    if (!this.isAppleImportSupported()) return this.buildApplePlatformErrorResult(t("import.service.platformAutoAction"));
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
    if (!this.isAppleImportSupported()) return this.buildApplePlatformErrorResult(t("import.service.platformTmpAction"));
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
        sourceDetail: t("import.service.appleSyncUnsupportedDetail"),
        tmpCopyDir: this.appleTmpCopyDir,
        tmpCopyReady: false,
        tmpCopyDetail: t("import.service.appleSyncUnsupportedTmp")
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
      throw new Error(t("import.service.appleSettingsUnsupported"));
    }
    await this.openSettingsFn();
  }

  /* ============================ 预览准备 ============================ */

  private listMatchBooks(): { full: Book[]; match: MatchBook[] } {
    const all = this.books.listBooks();
    return {
      full: all,
      match: all.map((book) => ({
        bookKey: matchKeyForBook(book),
        name: book.name,
        author: book.author,
        source: book.source,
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
      book: excerpt.book,
      created: excerpt.created
    }));
  }

  /** 将分组里的目标引用（真实 key / 旧路径 ref）解析为当前书架匹配 key。 */
  private resolveMatchTargetKey(
    targetKeyInput: string,
    match: readonly MatchBook[],
    full: readonly Book[]
  ): string | null {
    const targetKey = normalizeBookKey(targetKeyInput);
    if (!targetKey) return null;
    if (match.some((book) => book.bookKey === targetKey)) return targetKey;
    const legacyPath = legacyMatchKeyPath(targetKey);
    if (legacyPath) {
      const normalized = normalizePath(legacyPath);
      const raw = full.find((book) => normalizePath(book.path) === normalized);
      if (raw) return matchKeyForBook(raw);
    }
    const raw = full.find((book) => normalizeBookKey(book.bookKey) === targetKey);
    return raw ? matchKeyForBook(raw) : null;
  }

  /**
   * 导入匹配/绑定无 key 旧书时的安全路径：
   * 先把匹配到的旧书补齐合法 32 位 hex book_key 并写回笔记，
   * 再把分组目标与候选引用切换为真实 key，后续账本映射与摘抄写入都不会出现空 key。
   */
  private async backfillKeylessExistingGroups(
    groups: ImportBookGroup[],
    books: Book[]
  ): Promise<boolean> {
    const replacements = new Map<string, string>();
    for (const group of groups) {
      if (group.action !== "existing" || !group.targetBookKey) continue;
      const targetKey = normalizeBookKey(group.targetBookKey);
      if (!targetKey) continue;
      let book = books.find(
        (entry) =>
          matchKeyForBook(entry) === targetKey
          || (normalizeBookKey(entry.bookKey) !== "" && normalizeBookKey(entry.bookKey) === targetKey)
      );
      if (!book) {
        const legacyPath = legacyMatchKeyPath(targetKey);
        if (legacyPath) {
          const normalized = normalizePath(legacyPath);
          book = books.find((entry) => normalizePath(entry.path) === normalized);
        }
      }
      if (!book || normalizeBookKey(book.bookKey)) continue;
      if (!book.file) {
        throw new Error(t("import.service.backfillNoFile", { name: book.name }));
      }
      const oldMatchKey = matchKeyForBook(book);
      let ensuredKey = "";
      try {
        ensuredKey = (await this.books.ensureBookKey(book.file)).bookKey;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(t("import.service.backfillFailed", { name: book.name, error: message }));
      }
      if (!ensuredKey || isLegacyMatchKey(ensuredKey)) {
        throw new Error(t("import.service.backfillInvalid", { name: book.name }));
      }
      book.bookKey = ensuredKey;
      book.bookKeyMissing = false;
      replacements.set(oldMatchKey, ensuredKey);
      replacements.set(group.targetBookKey, ensuredKey);
      replacements.set(targetKey, ensuredKey);
    }
    if (replacements.size === 0) return false;
    for (const group of groups) {
      const nextTarget = replacements.get(group.targetBookKey);
      if (nextTarget && nextTarget !== group.targetBookKey) group.targetBookKey = nextTarget;
      group.candidates = group.candidates.map((candidate) => {
        const nextKey = replacements.get(candidate.bookKey);
        return nextKey && nextKey !== candidate.bookKey ? { ...candidate, bookKey: nextKey } : candidate;
      });
    }
    return true;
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
    const { full, match } = this.listMatchBooks();
    const groups = buildImportBookGroups({
      source: parseResult.source,
      rawBooks: parseResult.books,
      books: match,
      ledger: this.state,
      defaultStatus: this.getSettings().defaultStatus
    });
    await this.backfillKeylessExistingGroups(groups, full);
    return this.buildPreviewWithGroups(parseResult, groups);
  }

  /**
   * 从结果页/步骤条回退时重算预览：刷新账本对账与书架，同时保留用户已做的书目归属决定。
   * 不重建 groups（避免丢弃人工解决过的多候选/新建/跳过），仅在最新账本与书架状态下重算摘要。
   */
  async refreshPreviewWithGroups(
    parseResult: ImportParseResult,
    groups: ImportBookGroup[],
    mergeDecisions?: Readonly<Record<string, ImportMergeDecision>>
  ): Promise<ImportPreview> {
    await this.ensureReady();
    await this.reconcileLedger();
    const { full, match } = this.listMatchBooks();
    const bookByKey = new Map(match.map((book) => [book.bookKey, book]));
    const validated = groups.map((group) => {
      // 所有组都按最新书架重建候选，避免共享候选列表残留已删除书
      const freshCandidates = findBookCandidates(group.sourceTitle, match).candidates.map(toCandidate);
      if (group.action === "existing" && group.targetBookKey) {
        const targetKey = this.resolveMatchTargetKey(group.targetBookKey, match, full);
        const targetBook = targetKey
          ? match.find((book) => book.bookKey === targetKey)
          : undefined;
        if (!targetBook) {
          return {
            ...group,
            action: "pending" as const,
            targetBookKey: "",
            existingSources: [],
            appendSourceTag: false,
            candidates: freshCandidates,
            conflictReason: t("import.service.targetBookRemoved"),
            authorHint: undefined
          };
        }
        const existingSources = computeExistingSourcesForBook(targetBook, this.state);
        const tag = sourceTagFor(group.source);
        return {
          ...group,
          targetBookKey: targetBook.bookKey,
          candidates: freshCandidates,
          existingSources,
          appendSourceTag: group.appendSourceTag ?? !hasSourceTag(existingSources, tag)
        };
      }
      if (group.action === "new" && group.createdBookKey && (!bookByKey.has(group.createdBookKey) || !canReuseCreatedBook(group))) {
        const copy = { ...group, candidates: freshCandidates };
        delete copy.createdBookKey;
        delete copy.createdBookName;
        delete copy.createdBookBasename;
        return copy;
      }
      return { ...group, candidates: freshCandidates };
    });
    await this.backfillKeylessExistingGroups(validated, full);
    return this.buildPreviewWithGroups(parseResult, validated, mergeDecisions);
  }

  /** 用户调整书目匹配/新建书草稿/记住跳过/合并决定后，同步重算预览与统计。 */
  buildPreviewWithGroups(
    parseResult: ImportParseResult,
    groups: ImportBookGroup[],
    mergeDecisions?: Readonly<Record<string, ImportMergeDecision>>
  ): ImportPreview {
    if (this.loadError) throw new Error(this.loadError);
    const { match } = this.listMatchBooks();
    const preview = buildImportPreview({
      parseResult,
      groups,
      ledger: this.state,
      books: match,
      existingExcerpts: this.existingExcerpts(),
      existingPaths: this.app.vault.getFiles().map((file) => normalizePath(file.path)),
      excerptsFolder: normalizePath(this.getSettings().excerptsFolder),
      mergeDecisions
    });
    // 保存用户预览/确认时的快照（含目标卡片基线）；executeImport 首次执行只能以该快照为准。
    this.previewSnapshots.set(parseResult, preview);
    return preview;
  }

  private resolveConfirmedPreview(
    parseResult: ImportParseResult,
    explicit?: ImportPreview
  ): ImportPreview | null {
    if (explicit) return explicit;
    return this.previewSnapshots.get(parseResult) ?? null;
  }

  /* ============================ 批量执行 ============================ */

  async executeImport(params: RunExecutionParams): Promise<ImportExecutionResult> {
    return this.enqueue(async () => {
      await this.ensureReady();
      const now = this.nowFn();
      const nowIso = now.toISOString();
      let { full, match } = this.listMatchBooks();
      await this.backfillKeylessExistingGroups(params.groups, full);
      ({ full, match } = this.listMatchBooks());
      // 执行期按当前 Vault 重算仅用于分类/新建队列/账本确认；
      // 合并项的冲突基线必须来自用户确认预览，不能使用这里的重算结果。
      const preview = buildImportPreview({
        parseResult: params.parseResult,
        groups: params.groups,
        ledger: this.state,
        books: match,
        existingExcerpts: this.existingExcerpts(),
        existingPaths: this.app.vault.getFiles().map((file) => normalizePath(file.path)),
        excerptsFolder: normalizePath(this.getSettings().excerptsFolder),
        mergeDecisions: params.mergeDecisions
      });
      const confirmedPreview = this.resolveConfirmedPreview(params.parseResult, params.confirmedPreview);
      const pending = countPendingBooks(params.groups, match);
      if (pending > 0) {
        throw new Error(t("import.service.pendingGroups", { count: pending }));
      }
      if (preview.summary.undecidedMergeCount > 0) {
        throw new Error(t("import.service.undecidedMerges", { count: preview.summary.undecidedMergeCount }));
      }
      this.validateGroupsForExecution(params.groups, full);
      const {
        mergeEntries,
        mergePreflightErrors,
        confirmedMergeSourceIds
      } = this.resolveMergeEntriesForExecution({
        groups: params.groups,
        mergeDecisions: params.mergeDecisions,
        executionPreview: preview,
        confirmedPreview
      });

      let draft = cloneImportState(this.state);
      draft = applyGroupPersistence(draft, params.groups, nowIso);

      // 基线匹配已有卡片（含跨源重叠选择跳过的条目）：写入账本 active（不重复建卡）
      const bookFullByKey = new Map<string, Book>();
      for (const book of full) {
        bookFullByKey.set(matchKeyForBook(book), book);
        const actualKey = normalizeBookKey(book.bookKey);
        if (actualKey) bookFullByKey.set(actualKey, book);
      }
      for (const entry of preview.classified) {
        if (entry.bucket !== "imported" || !entry.baselineNew || !entry.baselinePath || !entry.group) continue;
        // 已确认为合并（或已记为合并失败）的条目由合并流程/失败项管理，不能误记为基线 active。
        if (confirmedMergeSourceIds.has(entry.item.sourceId)) continue;
        const targetKey = normalizeBookKey(entry.baselineBookKey) || normalizeBookKey(entry.group.targetBookKey);
        const targetBook = targetKey ? bookFullByKey.get(targetKey) : undefined;
        const existingRecord = draft.items[entry.item.sourceId];
        if (existingRecord) continue;
        if (targetKey) {
          const baselineFile = this.app.vault.getAbstractFileByPath(normalizePath(entry.baselinePath));
          if (baselineFile instanceof TFile) {
            try {
              await this.excerpts.ensureExcerptBookKey(baselineFile, targetKey);
            } catch {
              // 旧卡补齐 book_key 失败不阻断账本记录（不产生新的空 key 摘抄）
            }
          }
        }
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

      // 跨源映射到现有书且勾选追加来源标记：安全追加到书籍 frontmatter 的 source 数组
      for (const group of params.groups) {
        if (group.action !== "existing" || !group.targetBookKey || !group.appendSourceTag) continue;
        const targetBook = bookFullByKey.get(group.targetBookKey);
        if (!targetBook?.file) continue;
        try {
          await this.books.appendBookSource(targetBook.file, sourceTagFor(group.source));
        } catch {
          // 追加来源标记失败不阻断核心摘抄导入与账本写入
        }
      }

      const perBook = buildInitialPerBookResults(params.groups, match, preview.classified);
      const queue = preview.classified
        .filter((entry) => entry.bucket === "new" && !confirmedMergeSourceIds.has(entry.item.sourceId))
        .map((entry) => entry.item);
      const runId = this.makeRunId(draft, params.parseResult, now);
      const result = await this.runQueue({
        draft,
        preview,
        mergeEntries,
        mergePreflightErrors,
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

  /**
   * 解析首次执行要重放的合并项：以用户确认预览快照中的 overlap 基线与决定为准；
   * 预览后目标卡片消失、字段变化或不再是同一合并目标时先记为预检错误（由 runQueue 记入失败项），
   * 绝不退化为新建卡片；确认快照缺失时退回执行期预览以保持旧调用兼容。
   */
  private resolveMergeEntriesForExecution(input: {
    groups: ImportBookGroup[];
    mergeDecisions?: Readonly<Record<string, ImportMergeDecision>>;
    executionPreview: ImportPreview;
    confirmedPreview: ImportPreview | null;
  }): {
    mergeEntries: ClassifiedImportItem[];
    mergePreflightErrors: Map<string, string>;
    confirmedMergeSourceIds: Set<string>;
  } {
    const mergePreflightErrors = new Map<string, string>();
    const confirmedMergeSourceIds = new Set<string>();
    const { executionPreview, confirmedPreview, mergeDecisions } = input;
    if (!confirmedPreview) {
      const mergeEntries = executionPreview.classified.filter(
        (entry) => entry.bucket === "merge" && entry.mergeDecision?.action === "merge" && Boolean(entry.overlap)
      );
      return { mergeEntries, mergePreflightErrors, confirmedMergeSourceIds };
    }

    const confirmedBySourceId = new Map<string, ClassifiedImportItem>();
    for (const entry of confirmedPreview.classified) {
      confirmedBySourceId.set(entry.item.sourceId, entry);
    }
    const executionBySourceId = new Map<string, ClassifiedImportItem>();
    for (const entry of executionPreview.classified) {
      executionBySourceId.set(entry.item.sourceId, entry);
    }
    const mergeSourceIds = new Set<string>();
    for (const [sourceId, decision] of Object.entries(mergeDecisions ?? {})) {
      if (decision.action === "merge") mergeSourceIds.add(sourceId);
    }
    for (const entry of confirmedPreview.classified) {
      if (entry.mergeDecision?.action === "merge") mergeSourceIds.add(entry.item.sourceId);
    }
    for (const sourceId of mergeSourceIds) confirmedMergeSourceIds.add(sourceId);

    const executionGroupByBookId = new Map(input.groups.map((group) => [group.sourceBookId, group]));
    const confirmedGroupByBookId = new Map(confirmedPreview.groups.map((group) => [group.sourceBookId, group]));
    const mergeEntries: ClassifiedImportItem[] = [];
    for (const sourceId of mergeSourceIds) {
      const confirmedEntry = confirmedBySourceId.get(sourceId);
      const executionEntry = executionBySourceId.get(sourceId);
      const baselineOverlap = confirmedEntry?.overlap;
      if (!baselineOverlap) {
        // 确认快照中没有该条目的合并基线：仅在执行期预览仍是同一合并目标时按旧路径处理，
        // 避免把已确认合并但基线丢失的条目误当新建。
        if (
          executionEntry?.bucket === "merge"
          && executionEntry.mergeDecision?.action === "merge"
          && executionEntry.overlap
        ) {
          mergeEntries.push(executionEntry);
        }
        continue;
      }
      const decisionInput = mergeDecisions?.[sourceId]
        ?? confirmedEntry.mergeDecision
        ?? { action: "merge" as const };
      const resolvedDecision = resolveOverlapDecision(baselineOverlap, {
        ...decisionInput,
        action: "merge"
      });
      const item = executionEntry?.item ?? confirmedEntry.item;
      const group = executionEntry?.group
        ?? confirmedEntry.group
        ?? executionGroupByBookId.get(item.sourceBookId)
        ?? confirmedGroupByBookId.get(item.sourceBookId);
      mergeEntries.push({
        item,
        group,
        bucket: "merge",
        label: t("import.service.label.replayMerge"),
        overlap: baselineOverlap,
        mergeDecision: resolvedDecision
      });
      const sameTarget = Boolean(
        executionEntry?.bucket === "merge"
          && executionEntry.overlap
          && normalizePath(executionEntry.overlap.cardPath) === normalizePath(baselineOverlap.cardPath)
      );
      if (!sameTarget) {
        const targetFile = this.app.vault.getAbstractFileByPath(baselineOverlap.cardPath);
        const reason = targetFile instanceof TFile
          ? t("import.service.mergeTargetChanged", { path: baselineOverlap.cardPath })
          : t("import.service.mergeTargetMissing", { path: baselineOverlap.cardPath });
        mergePreflightErrors.set(sourceId, reason);
      }
    }
    return { mergeEntries, mergePreflightErrors, confirmedMergeSourceIds };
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
      const { full, match } = this.listMatchBooks();
      const draft = cloneImportState(this.state);
      const failedMerges = failed.filter((entry) => entry.merge);
      const failedCreates: ImportFailedItem[] = [];
      const mergeEntries: ClassifiedImportItem[] = [];
      for (const entry of failed) {
        if (entry.merge) {
          mergeEntries.push({
            item: entry.item,
            group: entry.group,
            bucket: "merge",
            label: t("import.service.label.retryMerge"),
            overlap: entry.merge.overlap,
            mergeDecision: entry.merge.decision
          });
        } else {
          failedCreates.push(entry);
        }
      }
      const queue = failedCreates.map((entry) => entry.item);
      const groups = uniqueGroups(failed.map((entry) => entry.group));
      await this.backfillKeylessExistingGroups(groups, full);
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
          mergeCount: mergeEntries.length,
          undecidedMergeCount: 0,
          conflictCount: failedMerges.length,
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
        mergeEntries,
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
        // runQueue 先处理合并再处理新建；取消时按这个实际顺序保留剩余失败项。
        originalFailedEntries: [...failedMerges, ...failedCreates]
      });
      return result;
    });
  }

  private validateGroupsForExecution(groups: ImportBookGroup[], fullBooks: Book[]): void {
    const booksByKey = new Map(fullBooks.map((book) => [matchKeyForBook(book), book]));
    for (const group of groups) {
      if (group.action === "pending") {
        throw new Error(t("import.service.groupPending", { title: group.sourceTitle }));
      }
      if (group.action === "existing") {
        if (!group.targetBookKey || !booksByKey.has(group.targetBookKey)) {
          throw new Error(t("import.service.groupTargetMissing", { title: group.sourceTitle }));
        }
      }
      if (group.action === "new") {
        if (group.isUnknownMeta) {
          throw new Error(t("import.service.unknownNewBook"));
        }
        const nameError = newBookNameError(group, fullBooks, groups);
        if (nameError) {
          throw new Error(t("import.service.newBookNameInvalid", { error: nameError }));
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
    mergeEntries: ClassifiedImportItem[];
    mergePreflightErrors?: ReadonlyMap<string, string>;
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
    const fullBooks = this.books.listBooks().filter((book) => normalizeBookKey(book.bookKey).length > 0);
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
    const mergeTotal = input.mergeEntries.length;
    const total = mergeTotal + input.queue.length;
    // 同一批次内多条目可能合并到同一张目标卡片：记录本批次刚写入后的期望快照，
    // 避免自己刚完成的合并被后续条目误判为外部修改。
    const mergeCardBaselines = new Map<string, { quote: string; insight: string }>();
    let cursor = 0;
    let createdCount = input.baseResult?.createdCount ?? 0;
    let mergedCount = input.baseResult?.mergedCount ?? 0;
    const mergedItems: ImportMergedItemResult[] = [...(input.baseResult?.mergedItems ?? [])];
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

    // 第一阶段：执行跨源合并更新（非破坏性合并 insight / 可选扩展 quote，并将来源 ID 绑定到现有卡片）
    for (const entry of input.mergeEntries) {
      if (input.shouldCancel?.()) {
        wasCancelled = true;
        remainingOnCancel = total - cursor;
        break;
      }
      const item = entry.item;
      const overlap = entry.overlap!;
      const group = entry.group ?? groupByBookId.get(item.sourceBookId);
      const row = input.perBook.find((r) => r.sourceBookId === item.sourceBookId);
      const bookName = row?.title ?? group?.sourceTitle ?? item.sourceBookTitle;
      emit(t("import.service.log.merging", { name: bookName, path: overlap.cardPath }));
      try {
        const preflightError = input.mergePreflightErrors?.get(item.sourceId);
        if (preflightError) throw new Error(preflightError);
        const cardFile = this.app.vault.getAbstractFileByPath(overlap.cardPath);
        if (!(cardFile instanceof TFile)) {
          throw new Error(t("import.service.error.mergeCardMissing", { path: overlap.cardPath }));
        }
        const cardPath = normalizePath(cardFile.path);
        const resolvedDecision = resolveOverlapDecision(overlap, entry.mergeDecision);
        const mergeDecision: ImportMergeDecision = {
          action: "merge",
          updateQuote: Boolean(resolvedDecision.updateQuote),
          replaceQuote: Boolean(resolvedDecision.replaceQuote)
        };
        const liveSnapshot = await this.excerpts.readExcerptEditSnapshot(cardFile);
        // 首次执行与重试都必须核对目标卡片自预览以来仍存在且未被本地修改，
        // 防止并发编辑/删除后被静默覆盖；不符时保留失败项供用户处理。
        const liveQuote = cleanRawText(liveSnapshot.quote);
        const liveInsight = cleanRawText(liveSnapshot.insight);
        const expectedBaseline = mergeCardBaselines.get(cardPath) ?? {
          quote: overlap.existingQuote,
          insight: overlap.existingInsight
        };
        if (liveQuote !== expectedBaseline.quote || liveInsight !== expectedBaseline.insight) {
          throw new Error(
            t("import.service.error.mergeCardModified", { path: overlap.cardPath })
          );
        }
        const parsed = parseFrontmatterEntries(await this.app.vault.read(cardFile));
        const liveBookKey = parsed.ok
          ? String(parsed.entries.find((field) => field.key === "book_key")?.value ?? "").trim()
          : "";
        const expectedBookKey = (overlap.bookKey ?? "").trim();
        const targetBookKeyForCheck = normalizeBookKey(group?.targetBookKey);
        // 兼容 Item 59：无 key 旧卡可能已被同一批次/同书补齐为分组目标 book_key；
        // 只有归属变为其他书（或无法解析）时才视为冲突拦截。
        const bookKeyMatches = liveBookKey === expectedBookKey
          || (expectedBookKey === "" && targetBookKeyForCheck !== "" && liveBookKey === targetBookKeyForCheck);
        if (!parsed.ok || !bookKeyMatches) {
          throw new Error(
            t("import.service.error.mergeCardRebound", { path: overlap.cardPath })
          );
        }
        const nextInsight = mergeInsightText(liveSnapshot.insight, item.insight, item.source, item.createdText);
        const nextQuote = mergeQuoteText(
          liveSnapshot.quote,
          item.quote,
          Boolean(mergeDecision.updateQuote),
          { allowReplace: Boolean(mergeDecision.replaceQuote) }
        );
        const updates: { quote?: string; insight?: string } = {};
        const updatedInsight = nextInsight !== liveSnapshot.insight;
        const updatedQuote = nextQuote !== undefined && nextQuote !== liveSnapshot.quote;
        if (updatedInsight) updates.insight = nextInsight;
        if (updatedQuote) updates.quote = nextQuote;
        if (updatedInsight || updatedQuote) {
          await this.excerpts.updateExcerptFields(cardFile, updates, { baseline: liveSnapshot });
        }
        const nextBaseline = {
          quote: cleanRawText(updatedQuote ? nextQuote : liveSnapshot.quote),
          insight: cleanRawText(updatedInsight ? nextInsight : liveSnapshot.insight)
        };
        mergeCardBaselines.set(cardPath, nextBaseline);
        // 同批次中后续指向同一卡片的合并项，其预览基线同步为本次写入后的内容。
        for (const pending of input.mergeEntries) {
          if (!pending.overlap || normalizePath(pending.overlap.cardPath) !== cardPath) continue;
          pending.overlap.existingQuote = nextBaseline.quote;
          pending.overlap.existingInsight = nextBaseline.insight;
        }
        const targetBookKey = normalizeBookKey(overlap.bookKey) || normalizeBookKey(group?.targetBookKey);
        if (!targetBookKey) {
          throw new Error(t("import.service.error.mergeNoBookKey"));
        }
        let cardKeyBackfilled = false;
        try {
          await this.excerpts.ensureExcerptBookKey(cardFile, targetBookKey);
          cardKeyBackfilled = true;
        } catch {
          // 目标卡片 book_key 补齐失败不覆盖已有卡片内容；账本仍记录真实目标书籍 key
        }
        if (cardKeyBackfilled) {
          // 旧卡可能刚从空 book_key 补齐为真实 key；同批次后续指向同一卡片的合并项
          // 的冲突基线需同步，避免被误判为「书目归属已变更」。
          overlap.bookKey = targetBookKey;
          for (const pending of input.mergeEntries) {
            if (!pending.overlap || normalizePath(pending.overlap.cardPath) !== cardPath) continue;
            pending.overlap.bookKey = targetBookKey;
          }
        }
        draft = recordActiveItem(draft, {
          sourceId: item.sourceId,
          sourceHash: item.sourceHash,
          bookKey: targetBookKey,
          bookName,
          cardPath,
          importedAt: input.nowIso,
          status: "active",
          source: item.source,
          sourceBookId: item.sourceBookId,
          quotePreview: summarizeQuote(nextQuote ?? liveSnapshot.quote ?? item.quote),
          sourceDate: item.createdText,
          extra: item.extra,
          unstableId: item.unstableId,
          merged: true
        });
        mergedCount += 1;
        if (row) row.merged = (row.merged ?? 0) + 1;
        mergedItems.push({
          sourceId: item.sourceId,
          bookName,
          cardPath: normalizePath(cardFile.path),
          existingSources: overlap.existingSources,
          updatedQuote,
          updatedInsight
        });
        recentLogs.push({ ok: true, text: t("import.service.log.merged", { name: bookName, path: cardFile.path }) });
        if (recentLogs.length > 3) recentLogs.shift();
        cursor += 1;
        emit(t("import.service.log.merged", { name: bookName, path: cardFile.path }));
      } catch (error) {
        const message = errorMessage(error);
        if (group) {
          const failedDecision = resolveOverlapDecision(overlap, entry.mergeDecision);
          failedItems.push({
            item,
            group,
            fileHint: overlap.cardPath,
            error: message,
            merge: {
              overlap,
              decision: {
                action: "merge",
                updateQuote: Boolean(failedDecision.updateQuote),
                replaceQuote: Boolean(failedDecision.replaceQuote)
              }
            }
          });
        }
        if (row) row.failed += 1;
        recentLogs.push({ ok: false, text: t("import.service.log.mergeFailed", { name: bookName, error: message }) });
        if (recentLogs.length > 3) recentLogs.shift();
        cursor += 1;
        emit(t("import.service.log.mergeFailed", { name: bookName, error: message }));
      }
      if (input.onProgress) await delayTick();
    }

    // 第二阶段：创建新摘抄卡片
    let queueIndex = 0;
    while (!wasCancelled && queueIndex < input.queue.length) {
      if (input.shouldCancel?.()) {
        wasCancelled = true;
        remainingOnCancel = total - cursor;
        break;
      }
      const item = input.queue[queueIndex];
      queueIndex += 1;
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
          fileHint: `${excerptsFolder}/${DEFAULT_EXCERPT_FILE_PREFIX}_${item.filenameStamp}.md`,
          error: t("import.service.error.groupMissing")
        });
        cursor += 1;
        continue;
      }
      const row = input.perBook.find((entry) => entry.sourceBookId === item.sourceBookId);
      const pendingLabel = t("import.service.log.writing", {
        name: row?.title ?? group?.sourceTitle ?? item.sourceBookTitle,
        file: `${DEFAULT_EXCERPT_FILE_PREFIX}_${item.filenameStamp}.md`
      });
      emit(pendingLabel);

      let plannedPath = previewPaths[item.sourceId] ?? "";
      try {
        const target = await this.ensureTargetBook({
          group,
          draft,
          bookByKey,
          settings,
          nowIso: input.nowIso,
          groupsForValidation: input.groups,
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
        plannedPath = plannedPath || this.excerpts.previewImportedExcerptPath(item.sourceDate) || `${excerptsFolder}/${DEFAULT_EXCERPT_FILE_PREFIX}_${item.filenameStamp}.md`;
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
        recentLogs.push({ ok: true, text: t("import.service.log.written", { name: target.name, path: file.path }) });
        if (recentLogs.length > 3) recentLogs.shift();
        cursor += 1;
        emit(t("import.service.log.written", { name: target.name, path: file.path }));
      } catch (error) {
        const message = errorMessage(error);
        const fileHint = plannedPath || `${excerptsFolder}/${DEFAULT_EXCERPT_FILE_PREFIX}_${item.filenameStamp}.md`;
        failedItems.push({ item, group, fileHint, error: message });
        if (row) row.failed += 1;
        recentLogs.push({ ok: false, text: t("import.service.log.writeFailedShort", { error: message }) });
        if (recentLogs.length > 3) recentLogs.shift();
        cursor += 1;
        emit(t("import.service.log.writeFailed", {
          name: row?.title ?? group?.sourceTitle ?? item.sourceBookTitle,
          error: message
        }));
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
        mergedCount: mergedCount > 0 ? mergedCount : undefined,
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
        mergedCount: mergedCount > 0 ? mergedCount : undefined,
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
      mergedCount,
      mergedItems,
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
    groupsForValidation?: readonly ImportBookGroup[];
    updateDraft: (next: ImportState) => void;
    onBookCreated: () => void;
  }): Promise<ResolvedBook> {
    const { group, bookByKey, settings, nowIso } = input;
    if (group.action === "existing") {
      let book = bookByKey.get(group.targetBookKey);
      if (!book) {
        const targetKey = group.targetBookKey;
        const rawBook = this.books.listBooks().find(
          (entry) =>
            matchKeyForBook(entry) === targetKey
            || (normalizeBookKey(entry.bookKey) !== "" && normalizeBookKey(entry.bookKey) === targetKey)
        );
        if (rawBook?.file) {
          const ensured = await this.books.ensureBookKey(rawBook.file);
          book = {
            bookKey: ensured.bookKey,
            name: rawBook.name,
            basename: rawBook.file.basename ?? rawBook.name,
            path: rawBook.path
          };
          bookByKey.set(book.bookKey, book);
          group.targetBookKey = ensured.bookKey;
          group.candidates = group.candidates.map((candidate) =>
            candidate.bookKey === targetKey ? { ...candidate, bookKey: ensured.bookKey } : candidate
          );
        }
      }
      if (!book) throw new Error(t("import.service.error.targetBookMissing", { key: group.targetBookKey || t("import.service.emptyKey") }));
      return book;
    }
    if (group.action !== "new") {
      throw new Error(t("import.service.error.groupActionMissing", { title: group.sourceTitle }));
    }
    if (group.isUnknownMeta) {
      throw new Error(t("import.service.error.unknownBookForbidden"));
    }
    const draftName = group.newBookDraft.name.trim();
    const booksForValidation = this.books.listBooks().map((book) => ({
      bookKey: matchKeyForBook(book),
      name: book.name,
      author: book.author,
      path: book.path
    }));
    const nameError = newBookNameError(group, booksForValidation, input.groupsForValidation ?? [group]);
    if (nameError) {
      throw new Error(t("import.service.newBookNameInvalid", { error: nameError }));
    }

    // 1. 仅复用「本轮已成功创建且与当前决定一致」的 book key（改名/改选后旧记录失效）
    if (group.createdBookKey) {
      if (!canReuseCreatedBook(group)) {
        delete group.createdBookKey;
        delete group.createdBookName;
        delete group.createdBookBasename;
      } else {
        let existing = bookByKey.get(group.createdBookKey);
        if (!existing) {
          const refreshed = this.books.listBooks().find((book) => book.bookKey === group.createdBookKey);
          if (refreshed) {
            existing = {
              bookKey: refreshed.bookKey,
              name: refreshed.name,
              basename: refreshed.file?.basename ?? refreshed.name,
              path: refreshed.path
            };
            bookByKey.set(existing.bookKey, existing);
          }
        }
        if (existing && normalizeTitleBase(existing.name) === normalizeTitleBase(draftName)) {
          group.createdBookName = existing.name;
          group.createdBookBasename = existing.basename;
          return existing;
        }
        delete group.createdBookKey;
        delete group.createdBookName;
        delete group.createdBookBasename;
      }
    }

    // 2. 统一走 BookService 规则创建新书（显式新建首跑与建书前失败重试都继续新建，不退回旧映射/同名旧书）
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
    const bookFile: TFile | null = created;
    if (!bookFile) {
      throw new Error(t("import.service.error.createBookConflict", { name: draftName }));
    }

    const content = await this.app.vault.read(bookFile);
    const bookKey = extractBookKeyFromContent(content);
    if (!bookKey) {
      throw new Error(t("import.service.error.createBookNoKey", { name: draftName }));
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
