/**
 * P3 高亮导入（Kindle / Apple Books / TauriView）共享类型：
 * 解析结果、书目匹配分组、跨源重叠合并、导入账本与预览/执行摘要。
 * 纯数据定义，不依赖 Obsidian。
 */

export type ImportSource = "kindle" | "apple" | "tauriview";

/** 来源的中文展示名（用于向导、徽章、账本与导入历史）。 */
export function importSourceLabel(source: ImportSource): string {
  if (source === "apple") return "Apple Books";
  if (source === "tauriview") return "TauriView";
  return "Kindle";
}

/** 写入书籍 frontmatter `source` 属性的来源标记。 */
export function importSourceBookTag(source: ImportSource): string {
  if (source === "apple") return "APPLE";
  if (source === "tauriview") return "TauriView";
  return "Kindle";
}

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
  source?: string[];
  excerptCount?: number;
  path?: string;
}

export interface ImportBookCandidate {
  bookKey: string;
  name: string;
  author: string[];
  source?: string[];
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
  /** 目标现有书已有的来源标记（书架 source 属性 + 账本已绑定来源，用于展示跨源同书映射）。 */
  existingSources?: string[];
  /** 匹配现有书时，是否将本次来源标记追加到书籍 frontmatter 的 source 列表（默认勾选，不覆盖旧来源）。 */
  appendSourceTag?: boolean;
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
  merged?: boolean;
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
  mergedCount?: number;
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

/* ============================ 预览/合并/执行 ============================ */

export type ImportMergeDecisionAction = "merge" | "skip" | "new" | "undecided";

export interface ImportMergeDecision {
  action: ImportMergeDecisionAction;
  /** 局部重叠时是否更新原文：包含式扩展默认允许；非包含替换必须同时显式确认 replaceQuote。 */
  updateQuote?: boolean;
  /** 非包含 fuzzy 合并时，用户是否已显式确认用新来源原文整段替换现有原文（默认 false）。 */
  replaceQuote?: boolean;
}

export type ImportOverlapKind =
  | "same-quote-new-note"
  | "same-quote-both-notes"
  | "fuzzy-quote";

export interface ImportOverlapCandidate {
  kind: ImportOverlapKind;
  /** 0-100 整数相似度。 */
  similarity: number;
  cardPath: string;
  bookKey?: string;
  existingQuote: string;
  existingInsight: string;
  existingDate?: string;
  /** 账本中已绑定到该卡片的来源列表（无账本记录时为空数组）。 */
  existingSources: ImportSource[];
  /** 新原文是否在保留现有原文为子串的前提下更完整（仅包含式安全扩展）。 */
  incomingQuoteMoreComplete: boolean;
  /** fuzzy 原文与现有互不包含：整段替换现有原文必须由用户显式确认（默认保留现有原文）。 */
  incomingQuoteReplacesExisting: boolean;
  recommended: "merge" | "skip";
}

export interface ClassifiedImportItem {
  item: ImportParsedItem;
  group?: ImportBookGroup;
  bucket: "new" | "merge" | "imported" | "ignored" | "skipped";
  label: string;
  ignored?: ImportIgnoredRecord;
  baselinePath?: string;
  baselineBookKey?: string;
  baselineNew?: boolean;
  overlap?: ImportOverlapCandidate;
  mergeDecision?: ImportMergeDecision;
}

export interface ImportPreviewSummary {
  newCount: number;
  mergeCount: number;
  undecidedMergeCount: number;
  conflictCount: number;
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
  /** 保留失败的合并目标与用户决定，重试时按原合并语义重放而不是退化为新建卡片。 */
  merge?: { overlap: ImportOverlapCandidate; decision: ImportMergeDecision };
}

export interface ImportMergedItemResult {
  sourceId: string;
  bookName: string;
  cardPath: string;
  existingSources: ImportSource[];
  updatedQuote: boolean;
  updatedInsight: boolean;
}

export interface ImportPerBookResult {
  sourceBookId: string;
  title: string;
  bookKey: string;
  bookPath?: string;
  isNewBook: boolean;
  isSkippedBook: boolean;
  created: number;
  merged?: number;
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
  mergedCount: number;
  mergedItems: ImportMergedItemResult[];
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
