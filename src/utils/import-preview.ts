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
import { countPendingBooks } from "./book-match";
import { ignoredReasonLabel } from "./import-ledger";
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
  groups: readonly ImportBookGroup[]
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
    pendingBooks: countPendingBooks(groups),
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
  const summary = computeImportPreviewSummary(context.parseResult, classified, context.groups);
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
  return rows;
}
