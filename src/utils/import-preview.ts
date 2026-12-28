/**
 * 导入预览分类、跨源重叠合并、基线匹配与文件名规划（纯逻辑）：
 * - 5+1 桶：预计新增 / 待确认合并（或已选合并） / 已导入跳过 / 已删除忽略 / 待确认书目（按书）/ 异常或非范围跳过
 * - 跨源同书去重与合并确认：
 *   1) 原文一致且无新批注增量 → 自动基线匹配跳过并写入 active（不打扰）
 *   2) 原文一致但有新批注增量/双端批注不同 → 进入待确认合并
 *   3) 同书原文高相似/包含重叠 → 进入待确认合并（默认保留现有原文，仅包含式扩展默认推荐；
 *      非包含整段替换必须显式确认）
 * - 预计文件名：来源本地时间戳 + 同秒冲突 -1/-2 后缀，不跳过、不覆盖
 */
import {
  importSourceLabel,
  type ClassifiedImportItem,
  type ImportBookGroup,
  type ImportMergeDecision,
  type ImportOverlapCandidate,
  type ImportParseResult,
  type ImportParsedItem,
  type ImportPerBookResult,
  type ImportPreview,
  type ImportPreviewSummary,
  type ImportSource,
  type ImportState,
  type MatchBook
} from "./import-types";
import { DEFAULT_EXCERPT_FILE_PREFIX } from "../constants";
import {
  canRememberSkipBook,
  countPendingBooks,
  importBookDisplayBucket,
  isBookGroupPending,
  sortImportBookGroupsForDisplay
} from "./book-match";
import { findBookMapping, findCardSourcesInLedger, ignoredReasonLabel } from "./import-ledger";
import {
  cleanRawText,
  formatFilenameTimestampLocal,
  normalizeQuoteForMatch,
  normalizeTitleBase,
  quoteContains,
  quoteSimilarity,
  stripBookBrackets
} from "./import-normalize";
import { t } from "../i18n";

export interface ExistingExcerptLike {
  path: string;
  bookKey?: string;
  quote?: string;
  insight?: string;
  book?: string;
  created?: string;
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
  /** 跨源重叠条目的用户确认决定（sourceId -> 合并 / 跳过 / 另建新卡 / 待定）。 */
  mergeDecisions?: Readonly<Record<string, ImportMergeDecision>>;
}

/** 从摘抄卡片的 book wikilink（如 `[[《书名》]]` 或历史 `[[Books/《书名》]]`）提取归一化书名。 */
export function extractWikilinkTitle(book: string | undefined): string {
  if (!book) return "";
  const trimmed = book.trim();
  const match = /^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/.exec(trimmed);
  const raw = match ? match[1] : trimmed;
  const basename = raw.split(/[\\/]/).pop()?.replace(/\.md$/i, "") ?? raw;
  return normalizeTitleBase(stripBookBrackets(basename));
}

function belongsToTargetBook(
  card: ExistingExcerptLike,
  targetBookKey: string,
  targetBookName: string
): boolean {
  const targetKey = targetBookKey.trim();
  if (targetKey && card.bookKey && card.bookKey === targetKey) return true;
  const targetNameKey = normalizeTitleBase(targetBookName);
  const linkKey = extractWikilinkTitle(card.book);
  return Boolean(linkKey && targetNameKey && linkKey === targetNameKey);
}

/** 判断新来源批注是否相对现有卡片存在未覆盖的内容增量。 */
export function hasInsightIncrement(existingInsight: string | undefined, incomingInsight: string | undefined): boolean {
  const incomingKey = normalizeQuoteForMatch(incomingInsight);
  if (!incomingKey) return false;
  const existingKey = normalizeQuoteForMatch(existingInsight);
  if (!existingKey) return true;
  if (existingKey === incomingKey || existingKey.includes(incomingKey)) return false;
  return true;
}

/**
 * 无损合并双端批注：始终保留现有批注原文；新来源包含旧内容时只追加增量，
 * 双端不同则用分隔线追加，绝不静默替换现有批注（包括本地标点/Markdown/排版）。
 */
export function mergeInsightText(
  existingInsight: string | undefined,
  incomingInsight: string | undefined,
  source: ImportSource,
  incomingDateText?: string
): string {
  const existing = cleanRawText(existingInsight);
  const incoming = cleanRawText(incomingInsight);
  if (!existing) return incoming;
  if (!incoming) return existing;
  const existingKey = normalizeQuoteForMatch(existing);
  const incomingKey = normalizeQuoteForMatch(incoming);
  if (existingKey === incomingKey || existingKey.includes(incomingKey)) return existing;
  if (incomingKey.includes(existingKey)) {
    const idx = incoming.indexOf(existing);
    if (idx >= 0) {
      const prefix = incoming.slice(0, idx).trim();
      const suffix = incoming.slice(idx + existing.length).trim();
      const additions = [prefix, suffix].filter(Boolean).join("\n");
      return additions ? `${existing}\n${additions}` : existing;
    }
    return appendInsightWithSeparator(existing, incoming, source, incomingDateText);
  }
  return appendInsightWithSeparator(existing, incoming, source, incomingDateText);
}

function appendInsightWithSeparator(
  existing: string,
  incoming: string,
  source: ImportSource,
  incomingDateText?: string
): string {
  const label = importSourceLabel(source);
  const header = incomingDateText ? `[来自 ${label} · ${incomingDateText}]` : `[来自 ${label}]`;
  return `${existing}\n\n---\n${header}\n${incoming}`;
}

/** 新原文是否在保留现有原文为完整子串的前提下更完整（安全的包含式扩展）。 */
export function quoteExtendsExisting(
  existingQuote: string | undefined,
  incomingQuote: string | undefined
): boolean {
  const existing = cleanRawText(existingQuote);
  const incoming = cleanRawText(incomingQuote);
  return Boolean(existing && incoming && incoming !== existing && incoming.includes(existing));
}

/**
 * 局部重叠时按需更新原文；未勾选或无差异时返回 undefined（不改动现有 quote）。
 * 默认只允许包含式扩展（现有原文作为子串保留）；非包含的整段替换必须由调用方
 * 传入 `allowReplace: true`（来自用户显式确认），否则保守保留现有原文。
 */
export function mergeQuoteText(
  existingQuote: string | undefined,
  incomingQuote: string | undefined,
  updateQuote: boolean,
  options: { allowReplace?: boolean } = {}
): string | undefined {
  if (!updateQuote) return undefined;
  const incoming = cleanRawText(incomingQuote);
  const existing = cleanRawText(existingQuote);
  if (!incoming || incoming === existing) return undefined;
  if (!existing) return incoming;
  if (!quoteExtendsExisting(existing, incoming) && !options.allowReplace) return undefined;
  return incoming;
}

/** 简易原文包含差分区段（用于 UI 高亮新增的前后缀范围）。 */
export function computeQuoteDiffParts(
  existingQuote: string,
  incomingQuote: string
): { prefix: string; shared: string; suffix: string } | null {
  const existing = cleanRawText(existingQuote);
  const incoming = cleanRawText(incomingQuote);
  if (!existing || !incoming || existing === incoming) return null;
  const idx = incoming.indexOf(existing);
  if (idx >= 0) {
    return {
      prefix: incoming.slice(0, idx),
      shared: incoming.slice(idx, idx + existing.length),
      suffix: incoming.slice(idx + existing.length)
    };
  }
  return null;
}

export interface QuoteReplaceDiffParts {
  commonPrefix: string;
  removed: string;
  added: string;
  commonSuffix: string;
}

/**
 * 非包含原文的整段替换差异：定位最长公共前缀/后缀，标出被移除与新增片段。
 * 包含式扩展由 `computeQuoteDiffParts` 处理，这里返回 null。
 */
export function computeQuoteReplaceDiff(
  existingQuote: string,
  incomingQuote: string
): QuoteReplaceDiffParts | null {
  const existing = cleanRawText(existingQuote);
  const incoming = cleanRawText(incomingQuote);
  if (!existing || !incoming || existing === incoming) return null;
  if (incoming.includes(existing)) return null;
  let prefixLen = 0;
  const maxPrefix = Math.min(existing.length, incoming.length);
  while (prefixLen < maxPrefix && existing[prefixLen] === incoming[prefixLen]) prefixLen += 1;
  let suffixLen = 0;
  const maxSuffix = Math.min(existing.length - prefixLen, incoming.length - prefixLen);
  while (
    suffixLen < maxSuffix
    && existing[existing.length - 1 - suffixLen] === incoming[incoming.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }
  const removed = existing.slice(prefixLen, existing.length - suffixLen);
  const added = incoming.slice(prefixLen, incoming.length - suffixLen);
  if (!removed && !added) return null;
  return {
    commonPrefix: existing.slice(0, prefixLen),
    removed,
    added,
    commonSuffix: suffixLen > 0 ? existing.slice(existing.length - suffixLen) : ""
  };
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
  return excerpts.filter((card) => {
    if (!belongsToTargetBook(card, targetBookKey, targetBookName)) return false;
    const cardQuoteKey = normalizeQuoteForMatch(card.quote);
    const cardInsightKey = normalizeQuoteForMatch(card.insight);
    return quoteKey
      ? cardQuoteKey === quoteKey
      : cardQuoteKey === noteKey || cardInsightKey === noteKey;
  });
}

/**
 * 同书原文高相似/包含重叠匹配（排除精确相同，仅在精确基线未命中时调用）：
 * - 双方归一化去空白长度至少 8 字符，避免极短语录误判
 * - Dice 相似度 >= 0.75 或互相包含且长度比 >= 0.45
 */
export function findFuzzyOverlapMatches(
  item: Pick<ImportParsedItem, "quote">,
  targetBookKey: string,
  targetBookName: string,
  excerpts: readonly ExistingExcerptLike[]
): Array<{ card: ExistingExcerptLike; similarity: number }> {
  const quote = cleanRawText(item.quote);
  const compactIncoming = normalizeQuoteForMatch(quote).replace(/[\s\p{P}]+/gu, "");
  if (compactIncoming.length < 8) return [];
  const matches: Array<{ card: ExistingExcerptLike; similarity: number }> = [];
  for (const card of excerpts) {
    if (!belongsToTargetBook(card, targetBookKey, targetBookName)) continue;
    const cardQuote = cleanRawText(card.quote);
    const compactExisting = normalizeQuoteForMatch(cardQuote).replace(/[\s\p{P}]+/gu, "");
    if (compactExisting.length < 8 || compactExisting === compactIncoming) continue;
    const sim = quoteSimilarity(quote, cardQuote);
    const shorter = Math.min(compactIncoming.length, compactExisting.length);
    const longer = Math.max(compactIncoming.length, compactExisting.length);
    const ratio = shorter / longer;
    const containsMatch = quoteContains(quote, cardQuote) && ratio >= 0.45;
    if (sim >= 0.75 || containsMatch) {
      const displaySim = containsMatch ? Math.max(sim, ratio) : sim;
      matches.push({ card, similarity: Math.min(0.99, displaySim) });
    }
  }
  matches.sort((a, b) => b.similarity - a.similarity);
  return matches;
}

function classifyWithOverlap(
  item: ImportParsedItem,
  group: ImportBookGroup,
  overlap: ImportOverlapCandidate,
  context: PreviewContext
): ClassifiedImportItem {
  const decision = resolveOverlapDecision(overlap, context.mergeDecisions?.[item.sourceId]);

  if (decision.action === "skip") {
    return {
      item,
      group,
      bucket: "imported",
      label: t("import.preview.label.overlapSkip"),
      baselinePath: overlap.cardPath,
      baselineBookKey: overlap.bookKey,
      baselineNew: true,
      overlap,
      mergeDecision: decision
    };
  }
  if (decision.action === "new") {
    return {
      item,
      group,
      bucket: "new",
      label: t("import.preview.label.overlapNew"),
      overlap,
      mergeDecision: decision
    };
  }
  if (decision.action === "merge") {
    const label = overlap.kind === "fuzzy-quote" && decision.updateQuote
      ? decision.replaceQuote
        ? t("import.preview.label.mergeReplace")
        : t("import.preview.label.mergeExtend")
      : !overlap.existingInsight
        ? t("import.preview.label.mergeFill")
        : overlap.kind === "fuzzy-quote"
          ? t("import.preview.label.mergeFuzzyKeep")
          : t("import.preview.label.mergeAppend");
    return {
      item,
      group,
      bucket: "merge",
      label,
      overlap,
      mergeDecision: decision
    };
  }
  return {
    item,
    group,
    bucket: "merge",
    label: t("import.preview.label.overlapUndecided"),
    overlap,
    mergeDecision: decision
  };
}

/**
 * 归一化用户合并决定与安全默认：
 * - 默认 `updateQuote` 仅在包含式扩展时开启；
 * - 非包含 fuzzy 必须同时显式 `replaceQuote: true` 才允许整段替换；
 * - 兼容旧状态里单独 `updateQuote: true` 的非包含决定，按保守策略降级为保留现有原文。
 */
export function resolveOverlapDecision(
  overlap: Pick<ImportOverlapCandidate, "incomingQuoteMoreComplete" | "incomingQuoteReplacesExisting">,
  stored: ImportMergeDecision | undefined
): ImportMergeDecision {
  if (!stored) {
    return {
      action: "undecided",
      updateQuote: overlap.incomingQuoteMoreComplete,
      replaceQuote: false
    };
  }
  const replaceQuote = Boolean(stored.replaceQuote && overlap.incomingQuoteReplacesExisting);
  const updateQuote = Boolean(stored.updateQuote && (overlap.incomingQuoteMoreComplete || replaceQuote));
  return {
    action: stored.action,
    updateQuote,
    replaceQuote
  };
}

function buildOverlapCandidate(
  kind: ImportOverlapCandidate["kind"],
  similarity: number,
  card: ExistingExcerptLike,
  item: ImportParsedItem,
  ledger: ImportState
): ImportOverlapCandidate {
  const existingQuote = cleanRawText(card.quote);
  const existingInsight = cleanRawText(card.insight);
  const incomingQuote = cleanRawText(item.quote);
  const incomingMoreComplete = kind === "fuzzy-quote" && quoteExtendsExisting(existingQuote, incomingQuote);
  const incomingReplacesExisting = kind === "fuzzy-quote"
    && Boolean(existingQuote && incomingQuote && incomingQuote !== existingQuote && !incomingMoreComplete);
  const hasNewInsight = hasInsightIncrement(existingInsight, item.insight);
  return {
    kind,
    similarity: Math.round(similarity * 100),
    cardPath: card.path,
    bookKey: card.bookKey,
    existingQuote,
    existingInsight,
    existingDate: card.created,
    existingSources: findCardSourcesInLedger(ledger, card.path),
    incomingQuoteMoreComplete: incomingMoreComplete,
    incomingQuoteReplacesExisting: incomingReplacesExisting,
    recommended: hasNewInsight || incomingMoreComplete ? "merge" : "skip"
  };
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
      label: t("import.preview.label.importedKeep")
    };
  }
  const ignored = context.ledger.ignored.find((entry) => entry.sourceId === item.sourceId);
  if (ignored) {
    return {
      item,
      group,
      bucket: "ignored",
      label: t("import.preview.label.ignored", { reason: ignoredReasonLabel(ignored.reason) }),
      ignored
    };
  }
  if (!group) {
    return { item, bucket: "skipped", label: t("import.preview.label.groupUnknown") };
  }
  if (group.action === "skip") {
    let label = t("import.preview.label.groupSkip");
    if (group.isOrphan) label = t("import.preview.label.orphanSkip");
    else if (group.isUnknownMeta) label = t("import.preview.label.missingTitleSkip");
    else if (group.matchOrigin === "remembered-skip") label = t("import.preview.label.rememberedSkip");
    return { item, group, bucket: "skipped", label };
  }
  if (group.action === "existing" && group.targetBookKey) {
    const targetBook = bookByKey.get(group.targetBookKey);
    const targetName = targetBook?.name ?? group.sourceTitle;
    const matches = findBaselineMatches(item, group.targetBookKey, targetName, context.existingExcerpts);
    if (matches.length === 1) {
      const matchedCard = matches[0];
      if (hasInsightIncrement(matchedCard.insight, item.insight)) {
        const kind = cleanRawText(matchedCard.insight) ? "same-quote-both-notes" : "same-quote-new-note";
        const overlap = buildOverlapCandidate(kind, 1, matchedCard, item, context.ledger);
        return classifyWithOverlap(item, group, overlap, context);
      }
      return {
        item,
        group,
        bucket: "imported",
        label: t("import.preview.label.baselineSkip"),
        baselinePath: matchedCard.path,
        baselineBookKey: matchedCard.bookKey,
        baselineNew: true
      };
    }
    if (matches.length > 1) {
      return {
        item,
        group,
        bucket: "skipped",
        label: t("import.preview.label.baselineAmbiguous", { count: matches.length })
      };
    }
    const fuzzy = findFuzzyOverlapMatches(item, group.targetBookKey, targetName, context.existingExcerpts);
    if (fuzzy.length === 1) {
      const overlap = buildOverlapCandidate("fuzzy-quote", fuzzy[0].similarity, fuzzy[0].card, item, context.ledger);
      return classifyWithOverlap(item, group, overlap, context);
    }
    return { item, group, bucket: "new", label: t("import.preview.label.newCard") };
  }
  if (group.action === "new") {
    const draftName = group.newBookDraft.name.trim();
    if (draftName) {
      const matches = findBaselineMatches(item, "", draftName, context.existingExcerpts);
      if (matches.length === 1) {
        const matchedCard = matches[0];
        if (hasInsightIncrement(matchedCard.insight, item.insight)) {
          const kind = cleanRawText(matchedCard.insight) ? "same-quote-both-notes" : "same-quote-new-note";
          const overlap = buildOverlapCandidate(kind, 1, matchedCard, item, context.ledger);
          return classifyWithOverlap(item, group, overlap, context);
        }
        return {
          item,
          group,
          bucket: "imported",
          label: t("import.preview.label.baselineSkipTitle"),
          baselinePath: matchedCard.path,
          baselineBookKey: matchedCard.bookKey,
          baselineNew: true
        };
      }
      if (matches.length > 1) {
        return {
          item,
          group,
          bucket: "skipped",
          label: t("import.preview.label.baselineAmbiguous", { count: matches.length })
        };
      }
    }
    return { item, group, bucket: "new", label: t("import.preview.label.newCard") };
  }
  return { item, group, bucket: "new", label: t("import.preview.label.pendingConfirm") };
}

/** 计算统计摘要；待确认书目按「书目」计数，其余桶按条目计数。 */
export function computeImportPreviewSummary(
  parseResult: ImportParseResult,
  classified: readonly ClassifiedImportItem[],
  groups: readonly ImportBookGroup[],
  books: readonly MatchBook[] = []
): ImportPreviewSummary {
  let newCount = 0;
  let mergeCount = 0;
  let undecidedMergeCount = 0;
  let conflictCount = 0;
  let importedCount = 0;
  let ignoredCount = 0;
  let skippedItems = 0;
  for (const entry of classified) {
    if (entry.overlap) conflictCount += 1;
    if (entry.bucket === "new") newCount += 1;
    else if (entry.bucket === "merge") {
      if (entry.mergeDecision?.action === "merge") mergeCount += 1;
      else undecidedMergeCount += 1;
    } else if (entry.bucket === "imported") importedCount += 1;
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
    mergeCount,
    undecidedMergeCount,
    conflictCount,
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
 * 规划导入卡片落盘路径：`摘抄_YYYY-MM-DD-HH-mm-ss.md`，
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
    const base = `${DEFAULT_EXCERPT_FILE_PREFIX}_${stamp}`;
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
      merged: 0,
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
  const label = t("import.preview.gate.nextLabel");
  if (missingTargets.length > 0) {
    return { allowed: false, pendingBooks, label, reason: t("import.preview.gate.targetMissing") };
  }
  if (pendingBooks > 0) {
    return { allowed: false, pendingBooks, label, reason: t("import.preview.gate.pending", { count: pendingBooks }) };
  }
  if (input.previewError) {
    return { allowed: false, pendingBooks, label, reason: input.previewError };
  }
  if (input.busy) {
    return { allowed: false, pendingBooks, label, reason: t("import.preview.gate.busy") };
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
      label: bucket === "matched" ? t("import.preview.section.matched") : t("import.preview.section.new"),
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
  /** 预计合并更新的现有卡片数。 */
  mergeItemCount: number;
  /** 尚未确认处理方式的跨源重叠条数。 */
  undecidedMergeCount: number;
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
 * - 有待确认书目 / 未决断的跨源重叠 / 预览错误 / 处理中 → 禁用
 * - 有预计新增卡片或合并更新卡片 → 允许导入
 * - 无新增与合并卡片，但存在基线匹配 active、书目映射、记住跳过等需要落账的确认结果
 *   → 允许执行「确认并写入账本」
 * - 确实没有任何可写内容 → 禁用并提示没有可导入的变更
 */
export function evaluateImportConfirmation(input: ImportConfirmationGateInput): ImportConfirmationGate {
  const newItemCount = input.classified.filter((entry) => entry.bucket === "new").length;
  const mergeItemCount = input.classified.filter(
    (entry) => entry.bucket === "merge" && entry.mergeDecision?.action === "merge"
  ).length;
  const undecidedMergeCount = input.classified.filter(
    (entry) => entry.bucket === "merge" && entry.mergeDecision?.action !== "merge"
  ).length;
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
    const desiredSkip = group.action === "skip" && group.rememberSkip && canRememberSkipBook(group);
    const hasSkipMemo = input.ledger.skippedBooks.some(
      (entry) => entry.source === group.source && entry.sourceBookId === group.sourceBookId
    );
    if (desiredSkip !== hasSkipMemo) skipChangeCount += 1;
  }

  const ledgerWorkCount = baselineCount + mappingChangeCount + skipChangeCount;
  const pendingBooks = Math.max(input.summary.pendingBooks, countPendingBooks(input.groups, input.books));
  const actionLabel = mergeItemCount > 0 && newItemCount > 0
    ? t("import.preview.confirm.importMerge", { newItems: newItemCount, mergeItems: mergeItemCount })
    : mergeItemCount > 0
      ? t("import.preview.confirm.mergeOnly", { mergeItems: mergeItemCount })
      : newItemCount > 0
        ? t("import.preview.confirm.importOnly", { newItems: newItemCount })
        : t("import.preview.confirm.ledgerOnly");
  const liveBookKeys = input.books ? new Set(input.books.map((book) => book.bookKey)) : null;
  const missingTargets = liveBookKeys
    ? input.groups.filter((group) => group.action === "existing" && group.targetBookKey && !liveBookKeys.has(group.targetBookKey))
    : [];

  if (pendingBooks > 0) {
    return {
      allowed: false,
      action: "blocked",
      label: actionLabel,
      reason: t("import.preview.confirm.pending", { count: pendingBooks }),
      newItemCount,
      mergeItemCount,
      undecidedMergeCount,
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
      label: actionLabel,
      reason: t("import.preview.confirm.targetGone", { count: missingTargets.length }),
      newItemCount,
      mergeItemCount,
      undecidedMergeCount,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  if (undecidedMergeCount > 0) {
    return {
      allowed: false,
      action: "blocked",
      label: actionLabel,
      reason: t("import.preview.confirm.undecided", { count: undecidedMergeCount }),
      newItemCount,
      mergeItemCount,
      undecidedMergeCount,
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
      label: actionLabel,
      reason: input.previewError,
      newItemCount,
      mergeItemCount,
      undecidedMergeCount,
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
      label: actionLabel,
      reason: t("import.preview.gate.busy"),
      newItemCount,
      mergeItemCount,
      undecidedMergeCount,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  if (newItemCount > 0 || mergeItemCount > 0) {
    return {
      allowed: true,
      action: "import",
      label: actionLabel,
      newItemCount,
      mergeItemCount,
      undecidedMergeCount: 0,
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
      label: t("import.preview.confirm.ledgerOnly"),
      newItemCount: 0,
      mergeItemCount: 0,
      undecidedMergeCount: 0,
      baselineCount,
      mappingChangeCount,
      skipChangeCount,
      ledgerWorkCount
    };
  }
  return {
    allowed: false,
    action: "noop",
    label: t("import.preview.confirm.noop"),
    reason: t("import.preview.confirm.noopReason"),
    newItemCount: 0,
    mergeItemCount: 0,
    undecidedMergeCount: 0,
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
  if (gate.baselineCount > 0) parts.push(t("import.preview.ledgerWork.baseline", { count: gate.baselineCount }));
  if (gate.mappingChangeCount > 0) parts.push(t("import.preview.ledgerWork.mappings", { count: gate.mappingChangeCount }));
  if (gate.skipChangeCount > 0) parts.push(t("import.preview.ledgerWork.skips", { count: gate.skipChangeCount }));
  return parts.join(t("common.listSeparator"));
}
