/**
 * Kindle `My Clippings.txt` 本地解析（纯逻辑）：
 * - 编码容错（UTF-8 / BOM / UTF-16LE / UTF-16BE / CRLF）
 * - 书名+作者归一化指纹（书来源 ID）与正文归一化哈希合成稳定 item ID
 * - 多笔记按位置/区间关联并全部保留合并进 insight
 * - 同书位置重叠且正文互相包含/高相似的划线合并（保留最新/最完整来源记录）
 * - 书签 / 剪贴上限截断 / 异常条目跳过并计数；位置重叠合并；阿拉伯页码写入 page
 * - Location 仅存账本，chapter 留空
 */
import type {
  ImportCheck,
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
  normalizeAuthorNameBaseline,
  normalizeQuoteForKey,
  normalizeTitleBase,
  quoteContains,
  quoteSimilarity,
  splitAuthorRaw,
  stableHash,
  summarizeQuote
} from "./import-normalize";
import { t } from "../i18n";

export interface DecodedText {
  text: string;
  encoding: string;
  lossy?: boolean;
}

const KINDLE_DELIMITER = /^={5,}\s*$/;
const KINDLE_META_HINT = /标注|笔记|书签|Highlight|Note|Bookmark|添加于|Added on|位置|Location|第\s*\d+\s*页|\bpage\s+\d+/i;

/** 从字节流解码 Kindle 文本（BOM / UTF-16 容错）。 */
export function decodeTextBytes(input: Uint8Array | ArrayBuffer): DecodedText {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return { text: "", encoding: t("import.kindle.encoding.empty") };
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      text: new TextDecoder("utf-8").decode(bytes.subarray(3)),
      encoding: t("import.kindle.encoding.utf8Bom")
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder("utf-16le").decode(bytes.subarray(2)),
      encoding: t("import.kindle.encoding.utf16leBom")
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: new TextDecoder("utf-16be").decode(bytes.subarray(2)),
      encoding: t("import.kindle.encoding.utf16beBom")
    };
  }
  // 无 BOM 的 UTF-16 启发式：ASCII 字符在 UTF-16 中会出现大量 NUL 字节
  const sampleLength = Math.min(bytes.length - (bytes.length % 2), 4096);
  let zeroEven = 0;
  let zeroOdd = 0;
  for (let i = 0; i < sampleLength; i += 2) {
    if (bytes[i] === 0) zeroEven += 1;
    if (bytes[i + 1] === 0) zeroOdd += 1;
  }
  const pairs = Math.max(1, sampleLength / 2);
  if (zeroOdd / pairs > 0.25 && zeroEven / pairs < 0.1) {
    return { text: new TextDecoder("utf-16le").decode(bytes), encoding: t("import.kindle.encoding.utf16leNoBom") };
  }
  if (zeroEven / pairs > 0.25 && zeroOdd / pairs < 0.1) {
    return { text: new TextDecoder("utf-16be").decode(bytes), encoding: t("import.kindle.encoding.utf16beNoBom") };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text, encoding: "UTF-8" };
  } catch {
    return {
      text: new TextDecoder("utf-8").decode(bytes),
      encoding: t("import.kindle.encoding.utf8Lossy"),
      lossy: true
    };
  }
}

/* ============================ 日期 / 位置解析 ============================ */

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12
};

function buildLocalDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): Date | null {
  if (![year, month, day, hour, minute, second].every((n) => Number.isFinite(n))) return null;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, second);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
    || date.getHours() !== hour
    || date.getMinutes() !== minute
    || date.getSeconds() !== second
  ) {
    return null;
  }
  return date;
}

function applyMeridiem(hour: number, marker: string | undefined): number {
  if (!marker) return hour;
  const upper = marker.toUpperCase();
  if (upper === "PM" || marker === "下午" || marker === "晚上") {
    return hour < 12 ? hour + 12 : hour;
  }
  if (upper === "AM" || marker === "凌晨" || marker === "上午") {
    return hour === 12 ? 0 : hour;
  }
  if (marker === "中午") {
    return hour < 11 ? hour + 12 : hour;
  }
  return hour;
}

/** 解析 Kindle 元数据行里的添加日期（中英文），非法/缺失回退 fallback。 */
export function parseKindleDate(meta: string, fallback: Date): { date: Date; fallbackUsed: boolean } {
  const text = cleanText(meta);

  const cnDate = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text);
  if (cnDate) {
    const tail = text.slice(cnDate.index + cnDate[0].length);
    const timeMatch = /(上午|下午|晚上|凌晨|中午)?\s*(\d{1,2})\s*[:：时]\s*(\d{1,2})(?:\s*[:：分]\s*(\d{1,2}))?/.exec(tail);
    const hour = timeMatch ? applyMeridiem(Number(timeMatch[2]), timeMatch[1]) : 0;
    const minute = timeMatch ? Number(timeMatch[3]) : 0;
    const second = timeMatch && timeMatch[4] ? Number(timeMatch[4]) : 0;
    const date = buildLocalDate(Number(cnDate[1]), Number(cnDate[2]), Number(cnDate[3]), hour, minute, second);
    if (date) return { date, fallbackUsed: false };
  }

  const enDate = /(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(\d{4})(?:[^\d]{0,16}?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i.exec(text);
  if (enDate) {
    const month = MONTHS[enDate[1].toLowerCase()];
    const hour = enDate[4] ? applyMeridiem(Number(enDate[4]), enDate[7]) : 0;
    const minute = enDate[5] ? Number(enDate[5]) : 0;
    const second = enDate[6] ? Number(enDate[6]) : 0;
    const date = buildLocalDate(Number(enDate[3]), month, Number(enDate[2]), hour, minute, second);
    if (date) return { date, fallbackUsed: false };
  }

  const enDayFirst = /(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{4})(?:[^\d]{0,16}?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i.exec(text);
  if (enDayFirst) {
    const month = MONTHS[enDayFirst[2].toLowerCase()];
    const hour = enDayFirst[4] ? applyMeridiem(Number(enDayFirst[4]), enDayFirst[7]) : 0;
    const minute = enDayFirst[5] ? Number(enDayFirst[5]) : 0;
    const second = enDayFirst[6] ? Number(enDayFirst[6]) : 0;
    const date = buildLocalDate(Number(enDayFirst[3]), month, Number(enDayFirst[1]), hour, minute, second);
    if (date) return { date, fallbackUsed: false };
  }

  return { date: fallback, fallbackUsed: true };
}

export interface KindleLocationRange {
  start: number;
  end: number;
}

export function parseKindleLocation(meta: string): KindleLocationRange | null {
  const match = /(?:位置|Location)\s*#?\s*(\d+)(?:\s*[-–—~到至]\s*(\d+))?/i.exec(cleanText(meta));
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/** 仅解析阿拉伯数字页码（Kindle 中文「第 142 页」或英文「page 142」）。 */
export function parseKindlePage(meta: string): number | undefined {
  const match = /(?:第\s*(\d+)\s*页|\bpage\s+(\d+)\b|\bp\.\s*(\d+)\b)/i.exec(cleanText(meta));
  if (!match) return undefined;
  const raw = match[1] ?? match[2] ?? match[3];
  const page = Number(raw);
  return Number.isFinite(page) && page > 0 ? page : undefined;
}

/** Kindle 书来源 ID：书名 + 冻结基线作者归一化指纹（持久化规则，不随宽松匹配规则变化）。 */
export function kindleBookId(sourceTitle: string, sourceAuthor: string): string {
  const titleKey = normalizeTitleBase(sourceTitle);
  if (!titleKey) return "kindle:unknown";
  const authors = splitAuthorRaw(sourceAuthor)
    .map((name) => normalizeAuthorNameBaseline(name))
    .filter(Boolean)
    .sort()
    .join(",");
  return `kindle:book:${stableHash(`${titleKey}::${authors}`)}`;
}

function rangesOverlap(a: KindleLocationRange | null, b: KindleLocationRange | null): boolean {
  if (!a || !b) return false;
  return a.start <= b.end && b.start <= a.end;
}

function isShortQuote(quote: string): boolean {
  return normalizeQuoteForKey(quote).replace(/\s+/g, "").length <= 8;
}

/* ============================ 解析主流程 ============================ */

interface ParsedHighlightEntry {
  bookId: string;
  sourceTitle: string;
  sourceAuthor: string;
  isUnknownMeta: boolean;
  quote: string;
  range: KindleLocationRange | null;
  page?: number;
  date: Date;
  dateFallback: boolean;
  index: number;
}

interface MergedHighlightEntry {
  primary: ParsedHighlightEntry;
  ranges: KindleLocationRange[];
  notes: { text: string; index: number }[];
  orderIndex: number;
  mergedOverlapCount: number;
}

interface ParsedNoteEntry {
  bookId: string;
  sourceTitle: string;
  sourceAuthor: string;
  range: KindleLocationRange | null;
  date: Date;
  dateFallback: boolean;
  text: string;
  index: number;
}

interface SkippedCollector {
  records: ImportSkippedRecord[];
  counts: Record<string, number>;
  add: (category: string, label: string, options?: { quotePreview?: string; bookTitle?: string; sourceDate?: string }) => void;
}

function createSkippedCollector(source: ImportParseResult["source"]): SkippedCollector {
  const records: ImportSkippedRecord[] = [];
  const counts: Record<string, number> = {};
  return {
    records,
    counts,
    add(category, label, options = {}) {
      counts[category] = (counts[category] ?? 0) + 1;
      records.push({
        key: `${source}:skip:${category}:${records.length + 1}`,
        source,
        category,
        label,
        count: 1,
        quotePreview: options.quotePreview,
        bookTitle: options.bookTitle,
        sourceDate: options.sourceDate
      });
    }
  };
}

export interface KindleParseOptions {
  fileName?: string;
  now?: Date;
}

/** 解析 Kindle My Clippings 文本或字节。 */
export function parseKindleClippings(
  input: string | Uint8Array | ArrayBuffer,
  options: KindleParseOptions = {}
): ImportParseResult {
  const now = options.now ?? new Date();
  const fileName = options.fileName?.trim() || "My Clippings.txt";
  let text: string;
  let encoding: string;
  let lossy = false;
  if (typeof input === "string") {
    text = input;
    encoding = t("import.kindle.encoding.text");
  } else {
    const decoded = decodeTextBytes(input);
    text = decoded.text;
    encoding = decoded.encoding;
    lossy = Boolean(decoded.lossy);
  }
  text = text.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "");

  const checks: ImportCheck[] = [];
  const skipped = createSkippedCollector("kindle");
  const lines = text.split("\n");
  const blocks: string[][] = [];
  let current: string[] = [];
  let sawDelimiter = false;
  for (const line of lines) {
    if (KINDLE_DELIMITER.test(line.trim())) {
      sawDelimiter = true;
      if (current.some((entry) => entry.trim() !== "")) blocks.push(trimBlankLines(current));
      current = [];
    } else {
      current.push(line);
    }
  }
  if (sawDelimiter && current.some((entry) => entry.trim() !== "")) blocks.push(trimBlankLines(current));

  const emptySummary: ImportParseSummary = {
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

  if (blocks.length === 0) {
    const looksLikeHtml = /<html|<body|<span|<\?xml/i.test(text);
    const desc = looksLikeHtml
      ? t("import.kindle.error.delimiterHtml")
      : t("import.kindle.error.delimiterPlain");
    checks.push({ status: "error", title: t("import.kindle.error.delimiterTitle"), desc });
    return {
      source: "kindle",
      fileName,
      fileMeta: t("import.kindle.fileMeta.failed", { size: formatBytes(byteLengthOf(input)) }),
      encoding,
      checks,
      books: [],
      items: [],
      skippedRecords: [],
      summary: emptySummary,
      validationError: t("import.kindle.error.invalidFile")
    };
  }

  const highlights: ParsedHighlightEntry[] = [];
  const notes: ParsedNoteEntry[] = [];
  let entryIndex = 0;

  for (const blockLines of blocks) {
    entryIndex += 1;
    if (blockLines.length < 2) {
      skipped.add("malformed", t("import.kindle.skip.malformedMissing"), {
        quotePreview: summarizeQuote(blockLines.join(" "))
      });
      continue;
    }

    let titleLine = blockLines[0].trim();
    let metaLine = blockLines[1].trim();
    let bodyLines = blockLines.slice(2);

    // 容忍缺失标题行：首行看起来像元数据时按「未知书名」处理
    let missingHeader = false;
    if (/^-\s/.test(titleLine) && KINDLE_META_HINT.test(titleLine)) {
      missingHeader = true;
      metaLine = titleLine;
      titleLine = "";
      bodyLines = blockLines.slice(1);
    } else if (blockLines.length >= 3 && !KINDLE_META_HINT.test(metaLine) && KINDLE_META_HINT.test(blockLines[2])) {
      // 极少数导出会有空行夹在书名与元数据间：跳过空行
      metaLine = blockLines[2].trim();
      bodyLines = blockLines.slice(3);
    }

    const body = bodyLines.join("\n").trim();
    if (!KINDLE_META_HINT.test(metaLine)) {
      skipped.add("malformed", t("import.kindle.skip.malformedMeta"), {
        quotePreview: summarizeQuote(body || titleLine),
        bookTitle: parseHeaderTitle(titleLine)
      });
      continue;
    }

    const { title, author } = missingHeader
      ? { title: "", author: "" }
      : parseKindleHeader(titleLine);
    const isUnknownMeta = !title.trim();
    const rawTitle = isUnknownMeta ? t("import.kindle.unknownTitle") : title.trim();
    const sourceBookId = isUnknownMeta ? "kindle:unknown" : kindleBookId(title, author);
    const dateInfo = parseKindleDate(metaLine, now);
    const range = parseKindleLocation(metaLine);
    const page = parseKindlePage(metaLine);
    const createdText = formatSlashDateLocal(dateInfo.date);

    if (/书签|\bBookmark\b/i.test(metaLine)) {
      skipped.add("bookmark", t("import.kindle.skip.bookmarkLabel"), {
        quotePreview: body ? summarizeQuote(body) : t("import.kindle.skip.bookmarkQuote"),
        bookTitle: rawTitle,
        sourceDate: createdText
      });
      continue;
    }
    if (/剪贴上限|clipping limit/i.test(body)) {
      skipped.add("clipped-limit", t("import.kindle.skip.clipped"), {
        quotePreview: summarizeQuote(body),
        bookTitle: rawTitle,
        sourceDate: createdText
      });
      continue;
    }
    if (!body) {
      skipped.add("empty", t("import.kindle.skip.empty"), { bookTitle: rawTitle, sourceDate: createdText });
      continue;
    }
    if (/笔记|\bNote\b/i.test(metaLine)) {
      notes.push({
        bookId: sourceBookId,
        sourceTitle: rawTitle,
        sourceAuthor: author,
        range,
        date: dateInfo.date,
        dateFallback: dateInfo.fallbackUsed,
        text: body,
        index: entryIndex
      });
      continue;
    }

    highlights.push({
      bookId: sourceBookId,
      sourceTitle: rawTitle,
      sourceAuthor: author,
      isUnknownMeta,
      quote: body,
      range,
      page,
      date: dateInfo.date,
      dateFallback: dateInfo.fallbackUsed,
      index: entryIndex
    });
  }

  // ---- 同书位置重叠高亮合并 ----
  const mergedByBook = new Map<string, MergedHighlightEntry[]>();
  let mergedOverlaps = 0;
  for (const highlight of highlights) {
    const list = mergedByBook.get(highlight.bookId) ?? [];
    const target = list.find((entry) => shouldMergeHighlight(entry, highlight));
    if (target) {
      const primary = choosePrimary(target.primary, highlight);
      const ranges = [...target.ranges];
      if (highlight.range && !ranges.some((r) => r.start === highlight.range!.start && r.end === highlight.range!.end)) {
        ranges.push(highlight.range);
      }
      target.primary = primary;
      target.ranges = ranges;
      target.orderIndex = Math.min(target.orderIndex, highlight.index);
      target.mergedOverlapCount += 1;
      mergedOverlaps += 1;
    } else {
      list.push({
        primary: highlight,
        ranges: highlight.range ? [highlight.range] : [],
        notes: [],
        orderIndex: highlight.index,
        mergedOverlapCount: 0
      });
    }
    mergedByBook.set(highlight.bookId, list);
  }

  // ---- 多笔记按位置/区间关联并全部保留 ----
  let mergedNotes = 0;
  const allMerged: MergedHighlightEntry[] = [];
  for (const list of mergedByBook.values()) allMerged.push(...list);
  for (const note of notes) {
    const candidates = allMerged.filter((entry) => entry.primary.bookId === note.bookId);
    let matched: MergedHighlightEntry | null = null;
    if (note.range) {
      // 优先选择包含该位置且区间最小的合并高亮
      const overlapping = candidates.filter((entry) => entry.ranges.some((range) => rangesOverlap(range, note.range)));
      overlapping.sort((a, b) => {
        const widthA = Math.min(...a.ranges.map((r) => r.end - r.start));
        const widthB = Math.min(...b.ranges.map((r) => r.end - r.start));
        return widthA - widthB || a.orderIndex - b.orderIndex;
      });
      matched = overlapping[0] ?? null;
    }
    if (!matched) {
      skipped.add("orphan-note", t("import.kindle.skip.orphanNote"), {
        quotePreview: summarizeQuote(note.text),
        bookTitle: note.sourceTitle,
        sourceDate: formatSlashDateLocal(note.date)
      });
      continue;
    }
    matched.notes.push({ text: note.text, index: note.index });
    mergedNotes += 1;
  }

  allMerged.sort((a, b) => a.orderIndex - b.orderIndex);

  // ---- 生成稳定 item ID、items 与书目 ----
  const baseIdCounts = new Map<string, number>();
  const rawItems: { entry: MergedHighlightEntry; baseId: string; quoteHash: string; shortQuote: boolean }[] = [];
  for (const entry of allMerged) {
    const quoteHash = stableHash(normalizeQuoteForKey(entry.primary.quote));
    const baseId = `${entry.primary.bookId}:${quoteHash}`;
    baseIdCounts.set(baseId, (baseIdCounts.get(baseId) ?? 0) + 1);
    rawItems.push({ entry, baseId, quoteHash, shortQuote: isShortQuote(entry.primary.quote) });
  }

  const usedIds = new Set<string>();
  const items: ImportParsedItem[] = [];
  const rawBooksMap = new Map<string, ImportRawBook>();
  let unknownMetaCount = 0;
  let dateFallbackCount = 0;

  for (const raw of rawItems) {
    const { entry, baseId, quoteHash, shortQuote } = raw;
    const primary = entry.primary;
    let sourceId = baseId;
    const needsPosition = shortQuote || (baseIdCounts.get(baseId) ?? 0) > 1;
    if (needsPosition) {
      const range = primary.range;
      const suffix = range
        ? `@loc${range.start}${range.end !== range.start ? `-${range.end}` : ""}`
        : `@idx${entry.orderIndex}`;
      sourceId = `${baseId}${suffix}`;
    }
    let dedupe = 2;
    const candidateId = sourceId;
    while (usedIds.has(sourceId)) {
      sourceId = `${candidateId}~${dedupe}`;
      dedupe += 1;
    }
    usedIds.add(sourceId);

    const sortedNotes = [...entry.notes].sort((a, b) => a.index - b.index);
    const insight = sortedNotes.map((note) => note.text.trim()).filter(Boolean).join("\n");
    const createdText = formatSlashDateLocal(primary.date);
    const filenameStamp = formatFilenameTimestampLocal(primary.date);
    const range = primary.range;
    const loc = range ? `${range.start}${range.end !== range.start ? `-${range.end}` : ""}` : "";
    const locationLabel = range
      ? `${primary.page !== undefined ? t("import.kindle.location.pagePrefix", { page: primary.page }) : ""}${t("import.kindle.location.range", { loc })}`
      : primary.page !== undefined
        ? t("import.kindle.location.pageOnly", { page: primary.page })
        : t("import.kindle.location.ledgerOnly");

    const extra: ImportParsedItem["extra"] = {
      kind: "kindle-highlight",
      locationLabel,
      mergedNoteCount: sortedNotes.length,
      mergedOverlapCount: entry.mergedOverlapCount
    };
    if (range) {
      extra.locationStart = range.start;
      extra.locationEnd = range.end;
      extra.location = range.end !== range.start ? `${range.start}-${range.end}` : String(range.start);
    }
    if (primary.page !== undefined) extra.page = primary.page;

    items.push({
      sourceId,
      source: "kindle",
      sourceBookId: primary.bookId,
      sourceBookTitle: primary.sourceTitle,
      quote: primary.quote.trim(),
      insight,
      sourceDate: primary.date,
      createdText,
      filenameStamp,
      page: primary.page,
      extra,
      sourceHash: quoteHash,
      matchText: primary.quote.trim(),
      dateFallback: primary.dateFallback
    });
    if (primary.isUnknownMeta) unknownMetaCount += 1;
    if (primary.dateFallback) dateFallbackCount += 1;
    if (!rawBooksMap.has(primary.bookId)) {
      rawBooksMap.set(primary.bookId, {
        sourceBookId: primary.bookId,
        source: "kindle",
        sourceTitle: primary.sourceTitle,
        sourceAuthor: primary.sourceAuthor,
        isUnknownMeta: primary.isUnknownMeta
      });
    }
  }

  const skippedCount = skipped.records.reduce((sum, record) => sum + record.count, 0);
  const summary: ImportParseSummary = {
    rawCount: blocks.length,
    validCount: items.length,
    skippedCount,
    skippedByCategory: { ...skipped.counts },
    mergedNotes,
    mergedOverlaps,
    mergedHighlights: mergedOverlaps,
    unstableIdCount: 0,
    orphanCount: 0,
    unknownMetaCount,
    cloudOnlyCount: 0,
    dateFallbackCount
  };

  const skippedParts: string[] = [];
  if (skipped.counts.bookmark) skippedParts.push(t("import.kindle.check.skippedPart.bookmark", { count: skipped.counts.bookmark }));
  if (skipped.counts["clipped-limit"]) skippedParts.push(t("import.kindle.check.skippedPart.clipped", { count: skipped.counts["clipped-limit"] }));
  if (skipped.counts["orphan-note"]) skippedParts.push(t("import.kindle.check.skippedPart.orphanNote", { count: skipped.counts["orphan-note"] }));
  const abnormal = (skipped.counts.malformed ?? 0) + (skipped.counts.empty ?? 0);
  if (abnormal > 0) skippedParts.push(t("import.kindle.check.skippedPart.abnormal", { count: abnormal }));

  checks.push({
    status: "ok",
    title: t("import.kindle.check.delimiterTitle"),
    desc: t("import.kindle.check.delimiterDesc", { encoding, blocks: blocks.length })
  });
  checks.push({
    status: "ok",
    title: t("import.kindle.check.mergeTitle"),
    desc: t("import.kindle.check.mergeDesc", { notes: mergedNotes, overlaps: mergedOverlaps })
  });
  if (skippedCount > 0) {
    checks.push({
      status: "warn",
      title: t("import.kindle.check.skippedTitle", { count: skippedCount }),
      desc: t("import.kindle.check.skippedDesc", { parts: skippedParts.join(t("common.listSeparator")) })
    });
  }
  if (unknownMetaCount > 0) {
    checks.push({
      status: "warn",
      title: t("import.kindle.check.unknownTitle", { count: unknownMetaCount }),
      desc: t("import.kindle.check.unknownDesc")
    });
  }
  if (lossy) {
    checks.push({
      status: "warn",
      title: t("import.kindle.check.lossyTitle"),
      desc: t("import.kindle.check.lossyDesc")
    });
  }

  const fileMeta = t("import.kindle.fileMeta", {
    size: formatBytes(byteLengthOf(input)),
    encoding,
    blocks: blocks.length,
    books: rawBooksMap.size
  });

  return {
    source: "kindle",
    fileName,
    fileMeta,
    encoding,
    checks,
    books: [...rawBooksMap.values()],
    items,
    skippedRecords: skipped.records,
    summary,
    validationError: null
  };
}

function shouldMergeHighlight(entry: MergedHighlightEntry, candidate: ParsedHighlightEntry): boolean {
  const primary = entry.primary;
  const sameQuote = normalizeQuoteForKey(primary.quote) === normalizeQuoteForKey(candidate.quote);
  if (!entry.ranges.length || !candidate.range) {
    return sameQuote;
  }
  if (!entry.ranges.some((range) => rangesOverlap(range, candidate.range))) return false;
  if (sameQuote) return true;
  return quoteContains(primary.quote, candidate.quote) || quoteSimilarity(primary.quote, candidate.quote) >= 0.82;
}

/** 保留最新 / 最完整来源记录：先比正文长度，再比时间新旧。 */
function choosePrimary(current: ParsedHighlightEntry, incoming: ParsedHighlightEntry): ParsedHighlightEntry {
  const currentLen = normalizeQuoteForKey(current.quote).replace(/\s+/g, "").length;
  const incomingLen = normalizeQuoteForKey(incoming.quote).replace(/\s+/g, "").length;
  if (incomingLen > currentLen) return incoming;
  if (currentLen > incomingLen) return current;
  if (incoming.date.getTime() >= current.date.getTime()) return incoming;
  return current;
}

function parseKindleHeader(headerLine: string): { title: string; author: string } {
  const header = cleanRawText(headerLine);
  const match = /^(.*?)[\(（]([^()（）]+)[\)）]\s*$/.exec(header);
  if (match) {
    return { title: match[1].trim(), author: match[2].trim() };
  }
  return { title: header, author: "" };
}

function parseHeaderTitle(headerLine: string): string {
  return parseKindleHeader(headerLine).title;
}

function trimBlankLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end);
}

function byteLengthOf(input: string | Uint8Array | ArrayBuffer): number {
  if (typeof input === "string") return new TextEncoder().encode(input).length;
  if (input instanceof Uint8Array) return input.byteLength;
  return input.byteLength;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}
