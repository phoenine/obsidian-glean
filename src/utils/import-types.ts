/**
 * P3 高亮导入（Kindle / Apple Books）共享类型：
 * 解析结果、书目匹配分组、导入账本与预览/执行摘要。
 * 纯数据定义，不依赖 Obsidian。
 */

export type ImportSource = "kindle" | "apple";

export type ImportCheckStatus = "ok" | "warn" | "error";

export interface ImportCheck {
  status: ImportCheckStatus;
  title: string;
  desc: string;
}

export type ImportItemExtra = Record<string, string | number | boolean | undefined>;

/** 从来源解析出的一条有效高亮/标注（一条 = 一张摘抄卡）。 */
export interface ImportParsedItem {
  sourceId: string;
  source: ImportSource;
  sourceBookId: string;
  sourceBookTitle: string;
  quote: string;
  insight: string;
  /** 来源本地时间；非法/缺失时为导入时刻。 */
  sourceDate: Date;
  createdText: string;
  filenameStamp: string;
  page?: number;
  extra: ImportItemExtra;
  sourceHash: string;
  /** 基线匹配使用的文本（quote 为空时回退 note）。 */
  matchText: string;
  unstableId?: boolean;
  dateFallback?: boolean;
}

/** 来源中不进入建卡范围的条目（聚合或逐条），用于透明计数与预览。 */
export interface ImportSkippedRecord {
  key: string;
  source: ImportSource;
  category: string;
  label: string;
  count: number;
  quotePreview?: string;
  bookTitle?: string;
  sourceDate?: string;
}

export interface ImportRawBook {
  sourceBookId: string;
  source: ImportSource;
  sourceTitle: string;
  sourceAuthor: string;
  isUnknownMeta: boolean;
  isOrphan?: boolean;
  assetId?: string;
}

export interface ImportParseSummary {
  rawCount: number;
  validCount: number;
  skippedCount: number;
  skippedByCategory: Record<string, number>;
  mergedNotes: number;
  mergedOverlaps: number;
  mergedHighlights: number;
  unstableIdCount: number;
  orphanCount: number;
  unknownMetaCount: number;
  cloudOnlyCount: number;
  dateFallbackCount: number;
}

export interface ImportParseResult {
  source: ImportSource;
  fileName: string;
  fileMeta: string;
  encoding?: string;
  checks: ImportCheck[];
  books: ImportRawBook[];
  items: ImportParsedItem[];
  skippedRecords: ImportSkippedRecord[];
  summary: ImportParseSummary;
  validationError: string | null;
  /** Apple Books 读取错误分类（权限未授予 / 缺失 / 损坏 / Books 运行中 / 其他）。 */
  appleAccessError?: "permission" | "missing" | "corrupt" | "books-running" | "other";
}

export interface MatchBook {
  bookKey: string;
  name: string;
  author: string[];
  excerptCount?: number;
  path?: string;
}

export interface ImportBookCandidate {
  bookKey: string;
  name: string;
  author: string[];
  excerptCount?: number;
  path?: string;
}

export type BookMatchOrigin =
  | "ledger"
  | "unique"
  | "conflict"
  | "unmatched"
  | "unknown"
  | "orphan"
  | "remembered-skip";

export type BookImportAction = "existing" | "new" | "skip" | "pending";

export interface ImportNewBookDraft {
  name: string;
  author: string;
  source: string;
  status: string;
}

export interface ImportBookGroup {
  source: ImportSource;
  sourceBookId: string;
  sourceTitle: string;
  sourceAuthor: string;
  isUnknownMeta: boolean;
  isOrphan?: boolean;
  matchOrigin: BookMatchOrigin;
  candidates: ImportBookCandidate[];
  action: BookImportAction;
  targetBookKey: string;
  rememberSkip: boolean;
  conflictReason?: string;
  /** 唯一书名自动匹配时对作者写法差异/缺失的轻量提示（不阻塞确认）。 */
  authorHint?: string;
  newBookDraft: ImportNewBookDraft;
  /** 批量执行/重试期间记录已创建或复用的新书，避免重复建书。 */
  createdBookKey?: string;
  createdBookName?: string;
  createdBookBasename?: string;
}

/* ============================ 账本 ============================ */

export interface ImportBookMapping {
  source: ImportSource;
  sourceBookId: string;
  sourceTitle: string;
  sourceAuthor: string;
  bookKey: string;
  updatedAt: string;
  createdAt?: string;
}

export type ImportItemStatus = "active";

export interface ImportItemRecord {
  sourceId: string;
  sourceHash: string;
  bookKey: string;
  bookName?: string;
  cardPath: string;
  importedAt: string;
  status: ImportItemStatus;
  source: ImportSource;
  sourceBookId: string;
  quotePreview?: string;
  sourceDate?: string;
  extra?: ImportItemExtra;
  unstableId?: boolean;
  baseline?: boolean;
}

export type ImportIgnoredReason = "glean-delete" | "vault-delete" | "manual-skip";

export interface ImportIgnoredRecord {
  sourceId: string;
  source: ImportSource;
  bookKey?: string;
  bookName?: string;
  quotePreview?: string;
  sourceDate?: string;
  cardPath?: string;
  deletedAt: string;
  reason: ImportIgnoredReason;
  sourceBookId?: string;
}

export interface ImportSkippedBookRecord {
  source: ImportSource;
  sourceBookId: string;
  sourceTitle: string;
  sourceAuthor: string;
  createdAt: string;
}

export interface ImportRunRecord {
  id: string;
  at: string;
  source: ImportSource;
  fileLabel: string;
  createdCount: number;
  createdBooks: number;
  skippedImported: number;
  skippedIgnored: number;
  skippedInvalid: number;
  failedCount: number;
}

export interface ImportState {
  version: 1;
  updatedAt: string;
  bookMappings: ImportBookMapping[];
  items: Record<string, ImportItemRecord>;
  ignored: ImportIgnoredRecord[];
  skippedBooks: ImportSkippedBookRecord[];
  runs: ImportRunRecord[];
}

/* ============================ 预览/执行 ============================ */

export interface ClassifiedImportItem {
  item: ImportParsedItem;
  group?: ImportBookGroup;
  bucket: "new" | "imported" | "ignored" | "skipped";
  label: string;
  ignored?: ImportIgnoredRecord;
  baselinePath?: string;
  baselineBookKey?: string;
  baselineNew?: boolean;
}

export interface ImportPreviewSummary {
  newCount: number;
  importedCount: number;
  ignoredCount: number;
  skippedCount: number;
  pendingBooks: number;
  newBooksCount: number;
}

export interface ImportPreview {
  parseResult: ImportParseResult;
  groups: ImportBookGroup[];
  classified: ClassifiedImportItem[];
  summary: ImportPreviewSummary;
  /** sourceId -> 预计落盘路径（同秒冲突已含 -1 后缀）。 */
  plannedPaths: Record<string, string>;
}

export interface ImportFailedItem {
  item: ImportParsedItem;
  group: ImportBookGroup;
  fileHint: string;
  error: string;
}

export interface ImportPerBookResult {
  sourceBookId: string;
  title: string;
  bookKey: string;
  bookPath?: string;
  isNewBook: boolean;
  isSkippedBook: boolean;
  created: number;
  skippedImported: number;
  skippedIgnored: number;
  skippedInvalid: number;
  failed: number;
}

export interface ImportExecutionResult {
  source: ImportSource;
  fileName: string;
  wasCancelled: boolean;
  createdCount: number;
  createdBooksCount: number;
  skippedImported: number;
  skippedIgnored: number;
  skippedInvalid: number;
  remainingOnCancel: number;
  failedItems: ImportFailedItem[];
  perBook: ImportPerBookResult[];
  runId: string;
}

export interface ImportExecutionProgress {
  done: number;
  total: number;
  currentLabel: string;
  recentLogs: { ok: boolean; text: string }[];
}

export interface ImportLedgerSummary {
  totalActive: number;
  mappingCount: number;
  ignoredCount: number;
  skippedBookCount: number;
  lastRun?: ImportRunRecord;
  filePath: string;
  loadError: string | null;
}
