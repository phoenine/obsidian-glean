/**
 * TauriView 本地书库（library.json + *.annotations.json）纯解析与校验：
 * - 零 Obsidian / Node FS 依赖，纯函数可直接单测
 * - 默认导入全部高亮与批注：text → quote，note → insight
 * - 稳定 ID：tauriview:book:<bookId> / tauriview:highlight:<bookId>:<highlightId>
 * - 创建时间：createdAt（Unix 毫秒）转本地时区，非法/缺失回退导入日
 * - 书签（*.bookmarks.json）与空文本标注自动跳过并透明计数
 * - 孤儿 *.annotations.json（library.json 中无对应书）按 Apple 口径标记 isOrphan，不建 Unknown 书
 */
import type {
  ImportCheck,
  ImportItemExtra,
  ImportParsedItem,
  ImportParseResult,
  ImportParseSummary,
  ImportRawBook,
  ImportSkippedRecord
} from "./import-types";
import {
  cleanRawText,
  cleanText,
  formatFilenameTimestampLocal,
  formatSlashDateLocal,
  isValidDate,
  normalizeQuoteForKey,
  stableHash,
  summarizeQuote
} from "./import-normalize";

export interface TauriViewBookRecord {
  id?: unknown;
  title?: unknown;
  author?: unknown;
  kind?: unknown;
  addedAt?: unknown;
}

export interface TauriViewHighlightRecord {
  id?: unknown;
  cfi?: unknown;
  text?: unknown;
  color?: unknown;
  note?: unknown;
  chapter?: unknown;
  percent?: unknown;
  fav?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TauriViewDataset {
  fileName: string;
  fileMeta?: string;
  libraryJsonText?: string | null;
  /** bookId -> `<bookId>.annotations.json` 原始文本。 */
  annotationFiles: Record<string, string>;
  /** 可选：扫描到的书签总条数（透明计入跳过）。 */
  bookmarkCount?: number;
}

export function buildTauriViewErrorResult(input: {
  fileName: string;
  fileMeta?: string;
  checks: ImportCheck[];
  validationError: string;
}): ImportParseResult {
  const summary: ImportParseSummary = {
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
  return {
    source: "tauriview",
    fileName: input.fileName,
    fileMeta: input.fileMeta ?? "TauriView 本地书库",
    checks: input.checks,
    books: [],
    items: [],
    skippedRecords: [],
    summary,
    validationError: input.validationError
  };
}

function parseMillisDate(value: unknown, fallback: Date): { date: Date; fallbackUsed: boolean } {
  const numeric = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim()
      ? Number(value.trim())
      : Number.NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return { date: fallback, fallbackUsed: true };
  }
  const date = new Date(numeric);
  if (!isValidDate(date)) return { date: fallback, fallbackUsed: true };
  const year = date.getUTCFullYear();
  if (year < 1990 || year > 2200) return { date: fallback, fallbackUsed: true };
  return { date, fallbackUsed: false };
}

function isUnknownTitle(title: string): boolean {
  const normalized = title.trim().toLowerCase();
  return !normalized || normalized === "unknown" || normalized === "未知书籍" || normalized === "未命名书籍";
}

function createSkippedCollector() {
  const aggregated = new Map<string, ImportSkippedRecord>();
  const byCategory: Record<string, number> = {};
  let total = 0;
  return {
    add(category: string, label: string, count = 1, preview?: { quote?: string; bookTitle?: string; date?: string }) {
      if (count <= 0) return;
      total += count;
      byCategory[category] = (byCategory[category] ?? 0) + count;
      const existing = aggregated.get(category);
      if (existing) {
        existing.count += count;
        return;
      }
      aggregated.set(category, {
        key: `tauriview-skip-${category}`,
        source: "tauriview",
        category,
        label,
        count,
        quotePreview: preview?.quote ? summarizeQuote(preview.quote) : undefined,
        bookTitle: preview?.bookTitle,
        sourceDate: preview?.date
      });
    },
    records(): ImportSkippedRecord[] {
      return [...aggregated.values()];
    },
    byCategory(): Record<string, number> {
      return { ...byCategory };
    },
    total(): number {
      return total;
    }
  };
}

/** 解析 TauriView 书库数据集，生成统一 ImportParseResult。 */
export function parseTauriViewDataset(
  dataset: TauriViewDataset,
  options: { now?: Date } = {}
): ImportParseResult {
  const now = options.now ?? new Date();
  const checks: ImportCheck[] = [];
  const fileName = dataset.fileName || "TauriView 本地书库";

  if (!dataset.libraryJsonText || !dataset.libraryJsonText.trim()) {
    return buildTauriViewErrorResult({
      fileName,
      fileMeta: dataset.fileMeta,
      checks: [
        {
          status: "error",
          title: "未找到 library.json",
          desc: "请确认选择了 TauriView 的 books 目录（包含 library.json 与 *.annotations.json），或在选择文件时同时选中 library.json。"
        }
      ],
      validationError: "缺少 TauriView 书库索引文件 library.json"
    });
  }

  let parsedLibrary: unknown;
  try {
    parsedLibrary = JSON.parse(dataset.libraryJsonText.replace(/^\uFEFF/, ""));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return buildTauriViewErrorResult({
      fileName,
      fileMeta: dataset.fileMeta,
      checks: [
        {
          status: "error",
          title: "library.json 格式无效",
          desc: `无法解析 JSON：${msg}`
        }
      ],
      validationError: `library.json 不是有效 JSON：${msg}`
    });
  }

  if (!parsedLibrary || typeof parsedLibrary !== "object" || !Array.isArray((parsedLibrary as { books?: unknown }).books)) {
    return buildTauriViewErrorResult({
      fileName,
      fileMeta: dataset.fileMeta,
      checks: [
        {
          status: "error",
          title: "library.json 结构不兼容",
          desc: "library.json 顶层缺少 books 数组，请确认文件来自 TauriView 的 books 目录。"
        }
      ],
      validationError: "library.json 缺少有效的 books 数组"
    });
  }

  const rawBooksList = (parsedLibrary as { books: TauriViewBookRecord[] }).books;
  const bookById = new Map<string, { id: string; title: string; author: string; kind: string }>();
  let pdfCount = 0;

  for (const raw of rawBooksList) {
    if (!raw || typeof raw !== "object") continue;
    const id = cleanText(raw.id);
    if (!id) continue;
    const title = cleanRawText(raw.title);
    const author = cleanRawText(raw.author);
    const kind = cleanText(raw.kind).toLowerCase() || "epub";
    if (kind === "pdf") pdfCount += 1;
    bookById.set(id, { id, title, author, kind });
  }

  const annotationEntries = Object.entries(dataset.annotationFiles ?? {});
  const skipped = createSkippedCollector();
  if ((dataset.bookmarkCount ?? 0) > 0) {
    skipped.add("bookmark", "书签（*.bookmarks.json，不导入）", dataset.bookmarkCount ?? 0);
  }

  const rawBookMap = new Map<string, ImportRawBook>();
  const items: ImportParsedItem[] = [];
  const seenItemIds = new Set<string>();
  let rawCount = 0;
  let unstableIdCount = 0;
  let orphanCount = 0;
  let unknownMetaCount = 0;
  let dateFallbackCount = 0;
  let malformedFiles = 0;

  for (const [rawBookId, jsonText] of annotationEntries) {
    const bookId = cleanText(rawBookId);
    if (!bookId || !jsonText || !jsonText.trim()) continue;
    let parsedList: unknown;
    try {
      parsedList = JSON.parse(jsonText.replace(/^\uFEFF/, ""));
    } catch {
      malformedFiles += 1;
      skipped.add("corrupt-file", `标注文件 JSON 损坏（${bookId}.annotations.json）`, 1);
      continue;
    }
    if (!Array.isArray(parsedList)) {
      malformedFiles += 1;
      skipped.add("corrupt-file", `标注文件不是数组（${bookId}.annotations.json）`, 1);
      continue;
    }

    const meta = bookById.get(bookId);
    const isOrphan = !meta;
    const sourceTitle = meta ? meta.title : "";
    const sourceAuthor = meta ? meta.author : "";
    const isUnknownMeta = isOrphan || isUnknownTitle(sourceTitle);
    const sourceBookId = `tauriview:book:${bookId}`;
    const displayTitle = sourceTitle || (isOrphan ? `未匹配书目（${bookId.slice(0, 8)}）` : "未知书目");

    let validForBook = 0;

    for (let index = 0; index < parsedList.length; index += 1) {
      const entry = parsedList[index] as TauriViewHighlightRecord | null | undefined;
      rawCount += 1;
      if (!entry || typeof entry !== "object") {
        skipped.add("malformed-item", "格式异常的标注记录", 1, { bookTitle: displayTitle });
        continue;
      }

      const quote = cleanRawText(entry.text);
      const insight = cleanRawText(entry.note);
      if (!quote && !insight) {
        skipped.add("empty", "空文本标注（原文与批注均为空）", 1, { bookTitle: displayTitle });
        continue;
      }

      const { date: sourceDate, fallbackUsed: dateFallback } = parseMillisDate(entry.createdAt, now);
      if (dateFallback) dateFallbackCount += 1;

      const rawItemId = cleanText(entry.id);
      const quoteKey = normalizeQuoteForKey(quote || insight);
      const sourceHash = stableHash(`${sourceBookId}|${quoteKey}|${normalizeQuoteForKey(insight)}`);
      let unstableId = false;
      let sourceId: string;
      if (rawItemId) {
        sourceId = `tauriview:highlight:${bookId}:${rawItemId}`;
      } else {
        unstableId = true;
        unstableIdCount += 1;
        sourceId = `tauriview:fallback:${bookId}:${sourceHash}:${index}`;
      }

      if (seenItemIds.has(sourceId)) {
        skipped.add("duplicate-in-source", "同一标注文件内的重复 ID", 1, {
          quote: quote || insight,
          bookTitle: displayTitle
        });
        continue;
      }
      seenItemIds.add(sourceId);

      const extra: ImportItemExtra = {};
      const cfi = cleanText(entry.cfi);
      if (cfi) extra.cfi = cfi;
      const chapter = cleanRawText(entry.chapter);
      if (chapter) extra.chapter = chapter;
      if (typeof entry.percent === "number" && Number.isFinite(entry.percent)) {
        extra.percent = Math.round(entry.percent * 10000) / 10000;
      }
      const color = cleanText(entry.color);
      if (color) extra.color = color;
      if (entry.fav === true) extra.fav = true;
      if (typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) && entry.updatedAt > 0) {
        extra.updatedAt = entry.updatedAt;
      }

      const createdText = formatSlashDateLocal(sourceDate);
      const filenameStamp = formatFilenameTimestampLocal(sourceDate);
      const effectiveQuote = quote || insight;
      const effectiveInsight = quote ? insight : "";

      items.push({
        sourceId,
        source: "tauriview",
        sourceBookId,
        sourceBookTitle: displayTitle,
        quote: effectiveQuote,
        insight: effectiveInsight,
        sourceDate,
        createdText,
        filenameStamp,
        page: undefined,
        extra,
        sourceHash,
        matchText: effectiveQuote,
        unstableId: unstableId || undefined,
        dateFallback: dateFallback || undefined
      });
      validForBook += 1;
    }

    if (validForBook > 0) {
      if (isOrphan) orphanCount += validForBook;
      else if (isUnknownMeta) unknownMetaCount += validForBook;
      rawBookMap.set(sourceBookId, {
        sourceBookId,
        source: "tauriview",
        sourceTitle: displayTitle,
        sourceAuthor,
        isUnknownMeta,
        isOrphan: isOrphan || undefined,
        assetId: bookId
      });
    }
  }

  // 按时间倒序排列，同时间稳定排序
  items.sort((a, b) => b.sourceDate.getTime() - a.sourceDate.getTime() || a.sourceId.localeCompare(b.sourceId));

  const books = [...rawBookMap.values()].sort((a, b) => a.sourceTitle.localeCompare(b.sourceTitle, "zh-Hans-CN"));
  const booksWithNotesCount = books.length;

  checks.push({
    status: "ok",
    title: `library.json 校验通过（共 ${bookById.size} 本书目）`,
    desc: `扫描到 ${annotationEntries.length} 个标注文件，其中 ${booksWithNotesCount} 本书有有效高亮/批注，共 ${items.length} 条。${pdfCount > 0 ? `（含 ${pdfCount} 本 PDF，无标注时自动忽略）` : ""}`
  });

  if (items.length === 0) {
    checks.push({
      status: "warn",
      title: "未发现可导入的高亮或批注",
      desc: "当前目录的 *.annotations.json 中没有有效划线或批注；若刚在 TauriView 中划线，请确认选择了正确的 books 目录。"
    });
  }
  if (skipped.total() > 0) {
    const parts = Object.entries(skipped.byCategory()).map(([cat, count]) => {
      const rec = skipped.records().find((entry) => entry.category === cat);
      return `${rec?.label ?? cat} ${count} 条`;
    });
    checks.push({
      status: malformedFiles > 0 ? "warn" : "ok",
      title: `已透明跳过非范围条目 ${skipped.total()} 条`,
      desc: parts.join(" · ")
    });
  }
  if (orphanCount > 0) {
    checks.push({
      status: "warn",
      title: `检测到 ${orphanCount} 条孤儿标注（library.json 无对应书目）`,
      desc: "默认归入未匹配跳过，不创建 Unknown 书；如需导入，可在下一步手动关联到书架已有书籍。"
    });
  }
  if (dateFallbackCount > 0) {
    checks.push({
      status: "warn",
      title: `${dateFallbackCount} 条标注缺少有效创建时间`,
      desc: "已按导入当天时间回退生成 created 与文件名时间戳。"
    });
  }

  const summary: ImportParseSummary = {
    rawCount,
    validCount: items.length,
    skippedCount: skipped.total(),
    skippedByCategory: skipped.byCategory(),
    mergedNotes: 0,
    mergedOverlaps: 0,
    mergedHighlights: 0,
    unstableIdCount,
    orphanCount,
    unknownMetaCount,
    cloudOnlyCount: 0,
    dateFallbackCount
  };

  return {
    source: "tauriview",
    fileName,
    fileMeta: dataset.fileMeta ?? `${booksWithNotesCount} 本书 · ${items.length} 条高亮/批注`,
    encoding: "UTF-8 JSON",
    checks,
    books,
    items,
    skippedRecords: skipped.records(),
    summary,
    validationError: items.length === 0 && malformedFiles > 0 ? "所有标注文件均无法解析，请检查文件完整性" : null
  };
}
