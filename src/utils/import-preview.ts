/**
 * 导入预览分类、基线匹配与文件名规划（纯逻辑）：
 * - 5 桶：预计新增 / 已导入跳过 / 已删除忽略 / 待确认书目（按书）/ 异常或非范围跳过
 * - 基线匹配已有卡片：映射后 book_key + 归一化 quote，必要时书名 wikilink 辅助；
 *   唯一命中 → 跳过并写入 active；不唯一 → 跳过且不静默合并/删除
 * - 预计文件名：来源本地时间戳 + 同秒冲突 -1/-2 后缀，不跳过、不覆盖
 */
import type {
  ClassifiedImportItem,
  ImportBookGroup,
  ImportParseResult,
  ImportParsedItem,
  ImportPerBookResult,
  ImportPreview,
  ImportPreviewSummary,
  ImportState,
  MatchBook
} from "./import-types";
import {
  countPendingBooks,
  importBookDisplayBucket,
  isBookGroupPending,
  sortImportBookGroupsForDisplay
} from "./book-match";
import { findBookMapping, ignoredReasonLabel } from "./import-ledger";
import {
  formatFilenameTimestampLocal,
  normalizeQuoteForMatch,
  normalizeTitleBase,
  stripBookBrackets
} from "./import-normalize";

export interface ExistingExcerptLike {
  path: string;
  bookKey?: string;
  quote?: string;
  insight?: string;
  book?: string;
}

export interface PreviewContext {
  parseResult: ImportParseResult;
  groups: readonly ImportBookGroup[];
  ledger: ImportState;
  books: readonly MatchBook[];
  existingExcerpts: readonly ExistingExcerptLike[];
  /** 当前 Vault 中所有文件路径（用于同秒文件名冲突规划）。 */
  existingPaths: readonly string[];
  excerptsFolder: string;
}

/** 从摘抄卡片的 book wikilink（如 `[[《书名》]]`）提取归一化书名。 */
export function extractWikilinkTitle(book: string | undefined): string {
  if (!book) return "";
  const trimmed = book.trim();
  const match = /^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/.exec(trimmed);
  const raw = match ? match[1] : trimmed;
  return normalizeTitleBase(stripBookBrackets(raw));
}

/** 基线匹配：映射后 book_key + 归一化 quote，必要时书名/链接辅助。 */
export function findBaselineMatches(
  item: Pick<ImportParsedItem, "quote" | "insight">,
  targetBookKey: string,
  targetBookName: string,
  excerpts: readonly ExistingExcerptLike[]
): ExistingExcerptLike[] {
  const quoteKey = normalizeQuoteForMatch(item.quote);
  const noteKey = normalizeQuoteForMatch(item.insight);
  if (!quoteKey && !noteKey) return [];
  const targetKey = targetBookKey.trim();
  const targetNameKey = normalizeTitleBase(targetBookName);
  return excerpts.filter((card) => {
    const cardQuoteKey = normalizeQuoteForMatch(card.quote);
    const cardInsightKey = normalizeQuoteForMatch(card.insight);
    const textMatches = quoteKey
      ? cardQuoteKey === quoteKey
      : cardQuoteKey === noteKey || cardInsightKey === noteKey;
    if (!textMatches) return false;
    if (targetKey && card.bookKey && card.bookKey === targetKey) return true;
    const linkKey = extractWikilinkTitle(card.book);
    return Boolean(linkKey && targetNameKey && linkKey === targetNameKey);
  });
}

function classifyCandidate(
  item: ImportParsedItem,
  group: ImportBookGroup | undefined,
  context: PreviewContext,
  bookByKey: ReadonlyMap<string, MatchBook>
): ClassifiedImportItem {
  const active = context.ledger.items[item.sourceId];
  if (active && active.status === "active") {
    return {
      item,
      group,
      bucket: "imported",
      label: "已导入 · 保留本地修改"
    };
  }
  const ignored = context.ledger.ignored.find((entry) => entry.sourceId === item.sourceId);
  if (ignored) {
    return {
      item,
      group,
      bucket: "ignored",
      label: `已删除忽略（${ignoredReasonLabel(ignored.reason)}）`,
      ignored
    };
  }
  if (!group) {
    return { item, bucket: "skipped", label: "书目未识别（已跳过）" };
  }
  if (group.action === "skip") {
    let label = "所属书目已设为跳过";
    if (group.isOrphan) label = "孤儿标注未匹配书目（不建 Unknown 书）";
    else if (group.isUnknownMeta) label = "缺失书名已跳过（不建 Unknown 书）";
    else if (group.matchOrigin === "remembered-skip") label = "已记住跳过此书";
    return { item, group, bucket: "skipped", label };
  }
  if (group.action === "existing" && group.targetBookKey) {
    const targetBook = bookByKey.get(group.targetBookKey);
    const targetName = targetBook?.name ?? group.sourceTitle;
    const matches = findBaselineMatches(item, group.targetBookKey, targetName, context.existingExcerpts);
    if (matches.length === 1) {
      return {
        item,
        group,
        bucket: "imported",
        label: "已有卡片 · 基线匹配跳过",
        baselinePath: matches[0].path,
        baselineBookKey: matches[0].bookKey,
        baselineNew: true
      };
    }
    if (matches.length > 1) {
      return {
        item,
        group,
        bucket: "skipped",
        label: `已有 ${matches.length} 张相似卡片，基线匹配不唯一（已跳过，未修改现有卡片）`
      };
    }
    return { item, group, bucket: "new", label: "将新建摘抄卡片" };
  }
  if (group.action === "new") {
    const draftName = group.newBookDraft.name.trim();
    if (draftName) {
      const matches = findBaselineMatches(item, "", draftName, context.existingExcerpts);
      if (matches.length === 1) {
        return {
          item,
          group,
          bucket: "imported",
          label: "已有卡片 · 基线匹配跳过（书名/链接辅助）",
          baselinePath: matches[0].path,
          baselineBookKey: matches[0].bookKey,
          baselineNew: true
        };
      }
      if (matches.length > 1) {
        return {
          item,
          group,
          bucket: "skipped",
          label: `已有 ${matches.length} 张相似卡片，基线匹配不唯一（已跳过，未修改现有卡片）`
        };
      }
    }
    return { item, group, bucket: "new", label: "将新建摘抄卡片" };
  }
  return { item, group, bucket: "new", label: "待确认书目归属后新增" };
}

/** 计算 5 桶统计；待确认书目按「书目」计数，其余桶按条目计数。 */
export function computeImportPreviewSummary(
  parseResult: ImportParseResult,
  classified: readonly ClassifiedImportItem[],
  groups: readonly ImportBookGroup[],
  books: readonly MatchBook[] = []
): ImportPreviewSummary {
  let newCount = 0;
  let importedCount = 0;
  let ignoredCount = 0;
  let skippedItems = 0;
  for (const entry of classified) {
    if (entry.bucket === "new") newCount += 1;
    else if (entry.bucket === "imported") importedCount += 1;
    else if (entry.bucket === "ignored") ignoredCount += 1;
    else skippedItems += 1;
  }
  const skippedRaw = parseResult.skippedRecords.reduce((sum, record) => sum + record.count, 0);
  const newBooksCount = groups.filter(
    (group) =>
      group.action === "new"
      && group.newBookDraft.name.trim().length > 0
      && classified.some((entry) => entry.group?.sourceBookId === group.sourceBookId && entry.bucket === "new")
  ).length;
  return {
    newCount,
    importedCount,
    ignoredCount,
    skippedCount: skippedRaw + skippedItems,
    pendingBooks: countPendingBooks(groups, books),
    newBooksCount
  };
}

function normalizeFolderPath(folder: string): string {
  return folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/**
 * 规划导入卡片落盘路径：`文章摘要_YYYY-MM-DD-HH-mm-ss.md`，
 * 同秒冲突（含已有文件与本次队列前序条目）追加 `-1`、`-2` 后缀，绝不跳过。
 */
export function planImportFileNames(
  items: readonly ImportParsedItem[],
  existingPaths: Iterable<string>,
  excerptsFolder: string
): Record<string, string> {
  const used = new Set<string>();
  for (const path of existingPaths) used.add(path.replace(/\\/g, "/"));
  const folder = normalizeFolderPath(excerptsFolder);
  const planned: Record<string, string> = {};
  for (const item of items) {
    const stamp = item.filenameStamp || formatFilenameTimestampLocal(item.sourceDate);
    const base = `文章摘要_${stamp}`;
    const prefix = folder ? `${folder}/` : "";
    let candidate = `${prefix}${base}.md`;
    let suffix = 1;
    while (used.has(candidate)) {
      candidate = `${prefix}${base}-${suffix}.md`;
      suffix += 1;
    }
    used.add(candidate);
    planned[item.sourceId] = candidate;
  }
  return planned;
}

/** 构建导入预览（纯函数，不写盘）。 */
export function buildImportPreview(context: PreviewContext): ImportPreview {
  const bookByKey = new Map(context.books.map((book) => [book.bookKey, book]));
  const groupByBookId = new Map(context.groups.map((group) => [group.sourceBookId, group]));
  const classified = context.parseResult.items.map((item) =>
    classifyCandidate(item, groupByBookId.get(item.sourceBookId), context, bookByKey)
  );
  const summary = computeImportPreviewSummary(context.parseResult, classified, context.groups, context.books);
  const newItems = classified.filter((entry) => entry.bucket === "new").map((entry) => entry.item);
  const plannedPaths = planImportFileNames(newItems, context.existingPaths, context.excerptsFolder);
  return {
    parseResult: context.parseResult,
    groups: [...context.groups],
    classified,
    summary,
    plannedPaths
  };
}

/** 执行开始时初始化分书目结果行。 */
export function buildInitialPerBookResults(
  groups: readonly ImportBookGroup[],
  books: readonly MatchBook[],
  classified: readonly ClassifiedImportItem[]
): ImportPerBookResult[] {
  const bookByKey = new Map(books.map((book) => [book.bookKey, book]));
  const rows: ImportPerBookResult[] = groups.map((group) => {
    let title = group.sourceTitle;
    let bookKey = "";
    let bookPath: string | undefined;
    if (group.action === "existing") {
      const target = group.targetBookKey ? bookByKey.get(group.targetBookKey) : undefined;
      if (target) {
        title = target.name;
        bookKey = target.bookKey;
        bookPath = target.path;
      }
    } else if (group.action === "new") {
      title = group.newBookDraft.name.trim() || group.sourceTitle;
      bookKey = group.createdBookKey ?? "";
    } else if (group.action === "skip") {
      title = group.sourceTitle;
    }
    return {
      sourceBookId: group.sourceBookId,
      title,
      bookKey,
      bookPath,
      isNewBook: group.action === "new",
      isSkippedBook: group.action === "skip",
      created: 0,
      skippedImported: 0,
      skippedIgnored: 0,
      skippedInvalid: 0,
      failed: 0
    };
  });
  const rowByBookId = new Map(rows.map((row) => [row.sourceBookId, row]));
  for (const entry of classified) {
    if (!entry.group) continue;
    const row = rowByBookId.get(entry.group.sourceBookId);
    if (!row) continue;
    if (entry.bucket === "imported") row.skippedImported += 1;
    else if (entry.bucket === "ignored") row.skippedIgnored += 1;
    else if (entry.bucket === "skipped") row.skippedInvalid += 1;
  }
  return sortPerBookResultsForDisplay(rows);
}

/* =====================================================================
   确认门闩（向导 UI 与 startImport 共用同一纯函数，避免门闩与执行逻辑分叉）
   ===================================================================== */

export type ImportConfirmAction = "blocked" | "import" | "ledger-only" | "noop";

export interface ImportConfirmationGateInput {
  summary: ImportPreviewSummary;
  classified: readonly ClassifiedImportItem[];
  groups: readonly ImportBookGroup[];
  ledger: ImportState;
  books?: readonly MatchBook[];
  previewError?: string | null;
  busy?: boolean;
}

/** Step 3 书目匹配 → Step 4 数据预览的门禁（书目确认完成前不展示数据预览）。 */
export interface MatchingNextGate {
  allowed: boolean;
  pendingBooks: number;
  label: string;
  reason?: string;
}

export function evaluateMatchingNextGate(input: {
  groups: readonly ImportBookGroup[];
  summaryPendingBooks: number;
  books?: readonly MatchBook[];
  previewError?: string | null;
  busy?: boolean;
}): MatchingNextGate {
  const liveBookKeys = input.books ? new Set(input.books.map((book) => book.bookKey)) : null;
  const missingTargets = liveBookKeys
    ? input.groups.filter((group) => group.action === "existing" && group.targetBookKey && !liveBookKeys.has(group.targetBookKey))
    : [];
  const pendingBooks = Math.max(
    input.summaryPendingBooks,
    countPendingBooks(input.groups, input.books),
    missingTargets.length
  );
  const label = "下一步：数据预览与确认";
  if (missingTargets.length > 0) {
    return { allowed: false, pendingBooks, label, reason: "目标书籍已不存在，请重新选择归属" };
  }
  if (pendingBooks > 0) {
    return { allowed: false, pendingBooks, label, reason: `还有 ${pendingBooks} 本书需要确认` };
  }
  if (input.previewError) {
    return { allowed: false, pendingBooks, label, reason: input.previewError };
  }
  if (input.busy) {
    return { allowed: false, pendingBooks, label, reason: "正在处理中" };
  }
  return { allowed: true, pendingBooks, label };
}

export interface PreviewBookSection {
  group: ImportBookGroup;
  bucket: "matched" | "new";
  label: string;
  items: ClassifiedImportItem[];
  nonNewCount: number;
}

function newItemCountsByGroup(classified: readonly ClassifiedImportItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of classified) {
    if (entry.bucket !== "new" || !entry.group) continue;
    counts[entry.group.sourceBookId] = (counts[entry.group.sourceBookId] ?? 0) + 1;
  }
  return counts;
}

export interface MatchingBookBuckets {
  pending: ImportBookGroup[];
  newBooks: ImportBookGroup[];
  matched: ImportBookGroup[];
  skipped: ImportBookGroup[];
}

/**
 * Step 3 书目匹配分区：需要确认 → 将新建 → 已匹配现有书 → 已跳过；
 * 同组内按新增条数降序、来源书名、原始索引稳定排序。
 */
export function buildMatchingBookBuckets(
  groups: readonly ImportBookGroup[],
  classified: readonly ClassifiedImportItem[],
  books: readonly MatchBook[] = []
): MatchingBookBuckets {
  const ordered = sortImportBookGroupsForDisplay(groups, newItemCountsByGroup(classified));
  const buckets: MatchingBookBuckets = { pending: [], newBooks: [], matched: [], skipped: [] };
  for (const group of ordered) {
    // action=new 始终留在「将新建书籍」原地编辑（即使空书名/同名冲突也保持输入与焦点）；
    // 其校验失败通过 countPendingBooks(groups, books) 计入待确认并禁用下一步/导入。
    if (group.action === "new" && !group.isUnknownMeta) buckets.newBooks.push(group);
    else if (isBookGroupPending(group, books)) buckets.pending.push(group);
    else if (group.action === "existing" && group.targetBookKey) buckets.matched.push(group);
    else buckets.skipped.push(group);
  }
  return buckets;
}

/**
 * Step 4 数据预览按书分组：匹配现有书在前 → 将新建书籍在后，同组内保持稳定顺序；
 * 只返回有预计新增条目的书目，跳过/忽略/异常项由调用方折叠展示。
 */
export function buildPreviewBookSections(
  groups: readonly ImportBookGroup[],
  classified: readonly ClassifiedImportItem[]
): PreviewBookSection[] {
  const sections: PreviewBookSection[] = [];
  for (const group of sortImportBookGroupsForDisplay(groups, newItemCountsByGroup(classified))) {
    const bucket = importBookDisplayBucket(group);
    if (bucket === "skipped") continue;
    const groupEntries = classified.filter((entry) => entry.group?.sourceBookId === group.sourceBookId);
    const items = groupEntries.filter((entry) => entry.bucket === "new");
    if (items.length === 0) continue;
    sections.push({
      group,
      bucket,
      label: bucket === "matched" ? "匹配现有书" : "将新建书籍",
      items,
      nonNewCount: groupEntries.filter((entry) => entry.bucket !== "new").length
    });
  }
  return sections;
}

/** Step 4 默认仅展开第 1 本匹配现有书 + 第 1 本新建书籍。 */
export function defaultExpandedPreviewBookIds(sections: readonly PreviewBookSection[]): string[] {
  const ids: string[] = [];
  const firstMatched = sections.find((section) => section.bucket === "matched");
  const firstNew = sections.find((section) => section.bucket === "new");
  if (firstMatched) ids.push(firstMatched.group.sourceBookId);
  if (firstNew) ids.push(firstNew.group.sourceBookId);
  return ids;
}

/** Step 5 分书目结果按「匹配现有书 → 新建书籍 → 跳过」稳定排序。 */
export function sortPerBookResultsForDisplay(
  rows: readonly ImportPerBookResult[]
): ImportPerBookResult[] {
  const rank = (row: ImportPerBookResult) => (row.isSkippedBook ? 2 : row.isNewBook ? 1 : 0);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map((entry) => entry.row);
}

export interface ImportConfirmationGate {
  allowed: boolean;
  action: ImportConfirmAction;
  label: string;
  reason?: string;
  /** 预计新建的摘抄卡片数（queue 长度）。 */
  newItemCount: number;
  /** 需要写入账本 active 的基线匹配条目数。 */
  baselineCount: number;
  /** 需要写入/更新账本书目映射的组数。 */
  mappingChangeCount: number;
  /** 需要写入/移除记住跳过记录的组数。 */
  skipChangeCount: number;
  /** 无新卡时仍需落账的确认结果总数。 */
  ledgerWorkCount: number;
}

/**
 * 评估「确认」按钮是否可用及动作：
 * - 有待确认书目 / 预览错误 / 处理中 → 禁用
 * - 有预计新增卡片 → 允许导入（即使同时有基线/映射/跳过落账）
 * - 无新增卡片，但存在基线匹配 active、书目映射、记住跳过等需要落账的确认结果
 *   → 允许执行「确认并写入账本」（不被 newCount === 0 阻断）
 * - 确实没有任何可写内容 → 禁用并提示没有可导入的变更
 */
export function evaluateImportConfirmation(input: ImportConfirmationGateInput): ImportConfirmationGate {
  const newItemCount = input.classified.filter((entry) => entry.bucket === "new").length;
  const baselineCount = input.classified.filter(
    (entry) =>
      entry.bucket === "imported"
      && entry.baselineNew === true
      && Boolean(entry.baselinePath)
      && !input.ledger.items[entry.item.sourceId]
  ).length;

  let mappingChangeCount = 0;
  let skipChangeCount = 0;
  for (const group of input.groups) {
    const mapping = findBookMapping(input.ledger, group.source, group.sourceBookId);
    if (group.action === "existing" && group.targetBookKey.trim()) {
      if (!mapping || mapping.bookKey !== group.targetBookKey.trim()) mappingChangeCount += 1;
    } else if (
      group.action === "new"
      && group.createdBookKey
      && group.newBookDraft.name.trim()
      && (!mapping || mapping.bookKey !== group.createdBookKey)
    ) {
      mappingChangeCount += 1;
    }
    const desiredSkip = group.action === "skip" && group.rememberSkip && !group.isUnknownMeta;
    const hasSkipMemo = input.ledger.skippedBooks.some(
      (entry) => entry.source === group.source && entry.sourceBookId === group.sourceBookId
    );
    if (desiredSkip !== hasSkipMemo) skipChangeCount += 1;
  }

  const ledgerWorkCount = baselineCount + mappingChangeCount + skipChangeCount;
  const pendingBooks = Math.max(input.summary.pendingBooks, countPendingBooks(input.groups, input.books));
  const baseLabel = newItemCount > 0 ? `确认并开始导入（${newItemCount} 条）` : "确认并写入账本";
  const liveBookKeys = input.books ? new Set(input.books.map((book) => book.bookKey)) : null;
  const missingTargets = liveBookKeys
    ? input.groups.filter((group) => group.action === "existing" && group.targetBookKey && !liveBookKeys.has(group.targetBookKey))
    : [];

  if (pendingBooks > 0) {
    return {
      allowed: false,
      action: "blocked",
      label: baseLabel,
      reason: `还有 ${pendingBooks} 本书目待确认匹配`,
      newItemCount,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  if (missingTargets.length > 0) {
    return {
      allowed: false,
      action: "blocked",
      label: baseLabel,
      reason: `目标书籍已不存在（${missingTargets.length} 本），请返回上一步重新选择`,
      newItemCount,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  if (input.previewError) {
    return {
      allowed: false,
      action: "blocked",
      label: baseLabel,
      reason: input.previewError,
      newItemCount,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  if (input.busy) {
    return {
      allowed: false,
      action: "blocked",
      label: baseLabel,
      reason: "正在处理中",
      newItemCount,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  if (newItemCount > 0) {
    return {
      allowed: true,
      action: "import",
      label: `确认并开始导入（${newItemCount} 条）`,
      newItemCount,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  if (ledgerWorkCount > 0) {
    return {
      allowed: true,
      action: "ledger-only",
      label: "确认并写入账本",
      newItemCount: 0,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  return {
    allowed: false,
    action: "noop",
    label: "没有可导入的变更",
    reason: "当前没有需要新建的摘抄或需要写入账本的确认结果",
    newItemCount: 0,
    baselineCount,
    mappingChangeCount,
    skipChangeCount,
    ledgerWorkCount: 0
  };
}

/** 无新增卡片时用于界面说明的账本待写入内容摘要。 */
export function describeImportLedgerWork(
  gate: Pick<ImportConfirmationGate, "baselineCount" | "mappingChangeCount" | "skipChangeCount">
): string {
  const parts: string[] = [];
  if (gate.baselineCount > 0) parts.push(`基线匹配 ${gate.baselineCount} 条`);
  if (gate.mappingChangeCount > 0) parts.push(`书目映射 ${gate.mappingChangeCount} 本`);
  if (gate.skipChangeCount > 0) parts.push(`跳过设置 ${gate.skipChangeCount} 本`);
  return parts.join("、");
}
