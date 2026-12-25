/**
 * Apple Books 本地 SQLite 副本的纯数据筛选/映射与 schema 兼容检测：
 * - 仅导入 EPUB 划线/笔记：ZANNOTATIONTYPE = 2 且 COALESCE(ZANNOTATIONDELETED,0) <> 1 且 quote/note 非空
 * - 跳过 PDF 高亮 / 书签(type=1) / 当前阅读位置(type=3) / 已删除 / 空内容
 * - quote 为空回退 REPRESENTATIVETEXT，note → insight
 * - 稳定 ID = apple:annotation:<ZANNOTATIONUUID>；UUID 缺失回退本机 PK 并标记不稳定
 * - 创建时间用 ZANNOTATIONCREATIONDATE（Cocoa 2001 epoch）转本地时区，非法/缺失回退导入日
 * - chapter/page 留空，CFI 等定位元数据仅存账本；孤儿标注列入未匹配不建 Unknown 书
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
  formatFilenameTimestampLocal,
  formatSlashDateLocal,
  normalizeQuoteForKey,
  parseCocoaDate,
  stableHash,
  summarizeQuote
} from "./import-normalize";

export interface AppleAnnotationRow {
  pk?: number | string | null;
  uuid?: string | null;
  type?: number | string | null;
  asset_id?: string | null;
  selected_text?: string | null;
  representative_text?: string | null;
  note?: string | null;
  creation_date?: number | string | null;
  deleted?: number | string | null;
  location?: string | null;
  modification_date?: number | string | null;
}

export interface AppleLibraryRow {
  asset_id?: string | null;
  title?: string | null;
  author?: string | null;
  content_type?: number | string | null;
  state?: number | string | null;
  path?: string | null;
  store_id?: string | null;
}

export const APPLE_REQUIRED_ANNOTATION_COLUMNS = [
  "Z_PK",
  "ZANNOTATIONTYPE",
  "ZANNOTATIONASSETID",
  "ZANNOTATIONSELECTEDTEXT",
  "ZANNOTATIONREPRESENTATIVETEXT",
  "ZANNOTATIONNOTE",
  "ZANNOTATIONCREATIONDATE"
] as const;

export const APPLE_OPTIONAL_ANNOTATION_COLUMNS = [
  "ZANNOTATIONDELETED",
  "ZANNOTATIONUUID",
  "ZANNOTATIONLOCATION",
  "ZANNOTATIONMODIFICATIONDATE"
] as const;

export const APPLE_REQUIRED_LIBRARY_COLUMNS = ["ZASSETID", "ZTITLE", "ZAUTHOR"] as const;

export const APPLE_OPTIONAL_LIBRARY_COLUMNS = ["ZCONTENTTYPE", "ZSTATE", "ZPATH", "ZSTOREID"] as const;

export interface AppleSchemaValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  hasAnnotationTable: boolean;
  hasLibraryTable: boolean;
  annotationColumns: string[];
  libraryColumns: string[];
  hasUuid: boolean;
  hasDeleted: boolean;
  hasLocation: boolean;
  hasContentType: boolean;
  hasState: boolean;
}

/** 校验必需表/列（不区分大小写，输出可读中文错误）。 */
export function validateAppleBooksSchema(input: {
  annotationColumns: readonly string[];
  libraryColumns: readonly string[];
  hasAnnotationTable: boolean;
  hasLibraryTable: boolean;
}): AppleSchemaValidation {
  const annotationSet = new Set(input.annotationColumns.map((column) => column.toUpperCase()));
  const librarySet = new Set(input.libraryColumns.map((column) => column.toUpperCase()));
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!input.hasAnnotationTable) {
    errors.push("标注库缺少数据表 ZAEANNOTATION（请确认选择的是 AEAnnotation*.sqlite 副本）");
  } else {
    const missing = APPLE_REQUIRED_ANNOTATION_COLUMNS.filter((column) => !annotationSet.has(column));
    if (missing.length > 0) {
      errors.push(`标注库结构不兼容：ZAEANNOTATION 缺少必需列 ${missing.join("、")}`);
    }
  }
  if (!input.hasLibraryTable) {
    errors.push("书目库缺少数据表 ZBKLIBRARYASSET（请确认选择的是 BKLibrary*.sqlite 副本）");
  } else {
    const missing = APPLE_REQUIRED_LIBRARY_COLUMNS.filter((column) => !librarySet.has(column));
    if (missing.length > 0) {
      errors.push(`书目库结构不兼容：ZBKLIBRARYASSET 缺少必需列 ${missing.join("、")}`);
    }
  }

  if (input.hasAnnotationTable && annotationSet.size > 0) {
    if (!annotationSet.has("ZANNOTATIONUUID")) {
      warnings.push("缺少 ZANNOTATIONUUID 列：将回退本机主键生成不稳定 ID 并在账本标记");
    }
    if (!annotationSet.has("ZANNOTATIONDELETED")) {
      warnings.push("缺少 ZANNOTATIONDELETED 列：按未删除处理（可能包含已删除标注）");
    }
    if (!annotationSet.has("ZANNOTATIONLOCATION")) {
      warnings.push("缺少 ZANNOTATIONLOCATION 列：CFI/定位元数据将无法写入账本");
    }
  }
  if (input.hasLibraryTable && librarySet.size > 0) {
    if (!librarySet.has("ZCONTENTTYPE")) {
      warnings.push("缺少 ZCONTENTTYPE 列：无法区分 PDF/有声书，将按 EPUB 兼容读取");
    }
    if (!librarySet.has("ZSTATE")) {
      warnings.push("缺少 ZSTATE 列：无法检测 iCloud 未下载书籍");
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    hasAnnotationTable: input.hasAnnotationTable,
    hasLibraryTable: input.hasLibraryTable,
    annotationColumns: [...annotationSet],
    libraryColumns: [...librarySet],
    hasUuid: annotationSet.has("ZANNOTATIONUUID"),
    hasDeleted: annotationSet.has("ZANNOTATIONDELETED"),
    hasLocation: annotationSet.has("ZANNOTATIONLOCATION"),
    hasContentType: librarySet.has("ZCONTENTTYPE"),
    hasState: librarySet.has("ZSTATE")
  };
}

function selectColumn(present: Set<string>, column: string, alias: string): string {
  return present.has(column) ? `"${column}" AS ${alias}` : `NULL AS ${alias}`;
}

/** 固定 SQL：列名仅来自白名单，不拼接用户输入。 */
export function buildAppleAnnotationQuery(columns: readonly string[]): string {
  const present = new Set(columns.map((column) => column.toUpperCase()));
  const parts = [
    selectColumn(present, "Z_PK", "pk"),
    selectColumn(present, "ZANNOTATIONUUID", "uuid"),
    selectColumn(present, "ZANNOTATIONTYPE", "type"),
    selectColumn(present, "ZANNOTATIONASSETID", "asset_id"),
    selectColumn(present, "ZANNOTATIONSELECTEDTEXT", "selected_text"),
    selectColumn(present, "ZANNOTATIONREPRESENTATIVETEXT", "representative_text"),
    selectColumn(present, "ZANNOTATIONNOTE", "note"),
    selectColumn(present, "ZANNOTATIONCREATIONDATE", "creation_date"),
    selectColumn(present, "ZANNOTATIONDELETED", "deleted"),
    selectColumn(present, "ZANNOTATIONLOCATION", "location"),
    selectColumn(present, "ZANNOTATIONMODIFICATIONDATE", "modification_date")
  ];
  return `SELECT ${parts.join(", ")} FROM "ZAEANNOTATION";`;
}

export function buildAppleLibraryQuery(columns: readonly string[]): string {
  const present = new Set(columns.map((column) => column.toUpperCase()));
  const parts = [
    selectColumn(present, "ZASSETID", "asset_id"),
    selectColumn(present, "ZTITLE", "title"),
    selectColumn(present, "ZAUTHOR", "author"),
    selectColumn(present, "ZCONTENTTYPE", "content_type"),
    selectColumn(present, "ZSTATE", "state"),
    selectColumn(present, "ZPATH", "path"),
    selectColumn(present, "ZSTOREID", "store_id")
  ];
  return `SELECT ${parts.join(", ")} FROM "ZBKLIBRARYASSET";`;
}

export interface AppleDbFileSelection {
  annotation?: string;
  library?: string;
  annotationCandidates: string[];
  libraryCandidates: string[];
}

/** 从选择/复制的文件名中识别 AEAnnotation*.sqlite 与 BKLibrary*.sqlite。 */
export function selectAppleDbFiles(fileNames: readonly string[]): AppleDbFileSelection {
  const annotationCandidates = fileNames
    .filter((name) => /^AEAnnotation.*\.sqlite$/i.test(name))
    .sort((a, b) => scoreDbName(b) - scoreDbName(a) || a.localeCompare(b));
  const libraryCandidates = fileNames
    .filter((name) => /^BKLibrary.*\.sqlite$/i.test(name))
    .sort((a, b) => scoreDbName(b) - scoreDbName(a) || a.localeCompare(b));
  return {
    annotation: annotationCandidates[0],
    library: libraryCandidates[0],
    annotationCandidates,
    libraryCandidates
  };
}

function scoreDbName(name: string): number {
  let score = 0;
  if (/_local/i.test(name)) score += 2;
  if (/-1-/i.test(name)) score += 1;
  return score;
}

/** 防止用户直接选中 Apple Books 系统原库（只允许副本）。 */
export function isAppleOriginalLibraryPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  return normalized.includes("/library/containers/com.apple.ibooksx/");
}

export interface MapAppleBooksParams {
  annotationRows: readonly AppleAnnotationRow[];
  libraryRows: readonly AppleLibraryRow[];
  now?: Date;
  annotationFileName?: string;
  libraryFileName?: string;
  extraChecks?: ImportCheck[];
}

interface SkippedCounter {
  records: ImportSkippedRecord[];
  counts: Record<string, number>;
  add: (category: string, label: string, count?: number, meta?: { quotePreview?: string; bookTitle?: string }) => void;
}

function createAppleSkippedCounter(): SkippedCounter {
  const records: ImportSkippedRecord[] = [];
  const counts: Record<string, number> = {};
  return {
    records,
    counts,
    add(category, label, count = 1, meta = {}) {
      if (count <= 0) return;
      counts[category] = (counts[category] ?? 0) + count;
      const existing = records.find((record) => record.category === category);
      if (existing) {
        existing.count += count;
        existing.label = `${label}（共 ${existing.count} 条已跳过）`;
        return;
      }
      records.push({
        key: `apple:skip:${category}`,
        source: "apple",
        category,
        label: `${label}（共 ${count} 条已跳过）`,
        count,
        quotePreview: meta.quotePreview,
        bookTitle: meta.bookTitle
      });
    }
  };
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function isDeletedRow(row: AppleAnnotationRow): boolean {
  const value = row.deleted;
  if (value === 1 || value === "1") return true;
  const num = toNumber(value);
  return num !== undefined && num === 1;
}

function shortAsset(assetId: string): string {
  const trimmed = assetId.trim();
  if (!trimmed) return "";
  return trimmed.length <= 8 ? trimmed : `${trimmed.slice(0, 8)}…`;
}

/** 把 SQLite 查询结果映射为统一导入解析结果（纯函数，可注入行数据测试）。 */
export function mapAppleBooksSqlite(params: MapAppleBooksParams): ImportParseResult {
  const now = params.now ?? new Date();
  const skipped = createAppleSkippedCounter();
  const libraryByAsset = new Map<string, AppleLibraryRow>();
  for (const row of params.libraryRows) {
    const assetId = cleanRawText(row.asset_id);
    if (!assetId) continue;
    if (!libraryByAsset.has(assetId)) libraryByAsset.set(assetId, row);
  }

  // 稳定排序：创建时间升序（缺失排最后），再按主键
  const sortedRows = params.annotationRows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const dateA = toNumber(a.row.creation_date);
      const dateB = toNumber(b.row.creation_date);
      const safeA = dateA !== undefined && dateA > 0 ? dateA : Number.POSITIVE_INFINITY;
      const safeB = dateB !== undefined && dateB > 0 ? dateB : Number.POSITIVE_INFINITY;
      if (safeA !== safeB) return safeA - safeB;
      const pkA = toNumber(a.row.pk) ?? Number.POSITIVE_INFINITY;
      const pkB = toNumber(b.row.pk) ?? Number.POSITIVE_INFINITY;
      if (pkA !== pkB) return pkA - pkB;
      return a.index - b.index;
    });

  const seenIds = new Set<string>();
  const items: ImportParsedItem[] = [];
  const rawBooks = new Map<string, ImportRawBook>();
  const cloudOnlyAssets = new Set<string>();
  let unstableIdCount = 0;
  let orphanCount = 0;
  let unknownMetaCount = 0;
  let dateFallbackCount = 0;

  for (const { row } of sortedRows) {
    // 1. 已删除标注
    if (isDeletedRow(row)) {
      skipped.add("deleted", "Apple Books 内已删除标注不在导入范围", 1, {
        quotePreview: summarizeQuote(row.selected_text || row.representative_text || row.note || "")
      });
      continue;
    }

    // 2. 仅保留 type = 2（高亮/笔记）；type=1 书签、type=3 当前阅读位置
    const type = toNumber(row.type);
    if (type !== 2) {
      if (type === 1) {
        skipped.add("bookmark", "书签不在导入范围", 1);
      } else if (type === 3) {
        skipped.add("reading-position", "当前阅读位置不读取", 1);
      } else {
        skipped.add("other-type", "非划线/笔记类型标注不在导入范围", 1);
      }
      continue;
    }

    // 3. quote / note
    const selectedText = cleanRawText(row.selected_text);
    const representativeText = cleanRawText(row.representative_text);
    const note = cleanRawText(row.note);
    const quote = selectedText || representativeText;
    if (!quote && !note) {
      skipped.add("empty", "无划线正文与笔记内容", 1);
      continue;
    }
    const representativeFallback = !selectedText && representativeText.length > 0;

    const assetId = cleanRawText(row.asset_id);
    const assetRow = assetId ? libraryByAsset.get(assetId) : undefined;

    // 4. PDF / 非 EPUB（仅当书目元数据存在时判断）
    if (assetRow) {
      const contentType = toNumber(assetRow.content_type);
      const assetPath = cleanRawText(assetRow.path);
      const isPdf = contentType === 3 || /\.pdf$/i.test(assetPath);
      if (isPdf) {
        skipped.add("pdf", "PDF 高亮不在导入范围", 1);
        continue;
      }
      if (contentType !== undefined && contentType !== 1) {
        skipped.add("non-epub", "非 EPUB 书籍标注（如有声书）不在导入范围", 1);
        continue;
      }
    }

    // 5. 稳定 ID：UUID 优先，缺失回退本机 PK 并标记不稳定
    const uuid = cleanRawText(row.uuid);
    const pk = cleanRawText(row.pk);
    let sourceId: string;
    let unstableId = false;
    if (uuid) {
      sourceId = `apple:annotation:${uuid}`;
    } else if (pk) {
      sourceId = `apple:annotation:pk:${pk}`;
      unstableId = true;
    } else {
      skipped.add("malformed-id", "缺少稳定标识（UUID 与主键均缺失）", 1);
      continue;
    }
    if (seenIds.has(sourceId)) {
      skipped.add("duplicate", "重复注解 ID（已跳过）", 1);
      continue;
    }
    seenIds.add(sourceId);
    if (unstableId) unstableIdCount += 1;

    // 6. 书目归属：孤儿/元数据缺失不建 Unknown 书
    const title = assetRow ? cleanRawText(assetRow.title) : "";
    const author = assetRow ? cleanRawText(assetRow.author) : "";
    const isOrphan = !assetRow;
    const isUnknownMeta = isOrphan || !title;
    let sourceBookId: string;
    let sourceTitle: string;
    if (isOrphan) {
      const short = shortAsset(assetId);
      sourceBookId = `apple:asset:${assetId || "missing"}`;
      sourceTitle = short ? `（未匹配书目 · ${short}）` : "（未匹配书目）";
      orphanCount += 1;
    } else {
      sourceBookId = `apple:asset:${assetId || `unknown-${pk}`}`;
      sourceTitle = isUnknownMeta ? `（元数据缺失${assetId ? ` · ${shortAsset(assetId)}` : ""}）` : title;
    }
    if (isUnknownMeta) unknownMetaCount += 1;
    if (assetRow && toNumber(assetRow.state) === 5) cloudOnlyAssets.add(assetId);

    if (!rawBooks.has(sourceBookId)) {
      rawBooks.set(sourceBookId, {
        sourceBookId,
        source: "apple",
        sourceTitle,
        sourceAuthor: isOrphan ? "" : author,
        isUnknownMeta,
        isOrphan: isOrphan || undefined,
        assetId: assetId || undefined
      });
    }

    // 7. 时间：Cocoa 2001 epoch → 本地时区；非法/缺失回退导入日
    const dateInfo = parseCocoaDate(row.creation_date, now);
    if (dateInfo.fallbackUsed) dateFallbackCount += 1;
    const createdText = formatSlashDateLocal(dateInfo.date);
    const filenameStamp = formatFilenameTimestampLocal(dateInfo.date);
    const location = cleanRawText(row.location);
    const sourceHash = stableHash(normalizeQuoteForKey(quote || note));

    const extra: ImportParsedItem["extra"] = {
      kind: "apple-annotation",
      locationLabel: "EPUB · 页码/章节留空（CFI 仅存账本）",
      representativeFallback,
      uuidPresent: Boolean(uuid),
      sourceDate: createdText
    };
    if (location) {
      extra.cfi = location;
      extra.location = location;
    }
    if (assetId) extra.assetId = assetId;
    if (uuid) extra.uuid = uuid;

    items.push({
      sourceId,
      source: "apple",
      sourceBookId,
      sourceBookTitle: sourceTitle,
      quote,
      insight: note,
      sourceDate: dateInfo.date,
      createdText,
      filenameStamp,
      extra,
      sourceHash,
      matchText: quote || note,
      unstableId: unstableId || undefined,
      dateFallback: dateInfo.fallbackUsed || undefined
    });
  }

  const skippedCount = skipped.records.reduce((sum, record) => sum + record.count, 0);
  const summary: ImportParseSummary = {
    rawCount: params.annotationRows.length,
    validCount: items.length,
    skippedCount,
    skippedByCategory: { ...skipped.counts },
    mergedNotes: 0,
    mergedOverlaps: 0,
    mergedHighlights: 0,
    unstableIdCount,
    orphanCount,
    unknownMetaCount,
    cloudOnlyCount: cloudOnlyAssets.size,
    dateFallbackCount
  };

  const checks: ImportCheck[] = [...(params.extraChecks ?? [])];
  const skippedParts: string[] = [];
  if (skipped.counts.pdf) skippedParts.push(`${skipped.counts.pdf} 条 PDF 高亮`);
  if (skipped.counts.bookmark) skippedParts.push(`${skipped.counts.bookmark} 条书签`);
  if (skipped.counts["reading-position"]) skippedParts.push(`${skipped.counts["reading-position"]} 条阅读位置`);
  if (skipped.counts.deleted) skippedParts.push(`${skipped.counts.deleted} 条已删除标注`);
  if (skipped.counts["non-epub"]) skippedParts.push(`${skipped.counts["non-epub"]} 条非 EPUB 标注`);
  if (skipped.counts.empty) skippedParts.push(`${skipped.counts.empty} 条空内容标注`);
  if (skipped.counts.duplicate) skippedParts.push(`${skipped.counts.duplicate} 条重复 ID`);
  if (skipped.counts["malformed-id"]) skippedParts.push(`${skipped.counts["malformed-id"]} 条缺少标识`);

  checks.push({
    status: "ok",
    title: "EPUB 范围筛选完成（只读校验通过；原库不会被修改）",
    desc: `筛选出 ${items.length} 条有效 EPUB 划线/笔记${skippedCount > 0 ? `；已自动跳过 ${skippedParts.join("、")}` : ""}；未读取当前阅读位置。`
  });
  if (orphanCount > 0) {
    checks.push({
      status: "warn",
      title: `发现 ${orphanCount} 条孤儿标注（BKLibrary 无对应书目）`,
      desc: "已列入未匹配书目并默认跳过；绝不创建 Unknown 书，也不会静默合并或删除。"
    });
  }
  if (unstableIdCount > 0) {
    checks.push({
      status: "warn",
      title: `发现 ${unstableIdCount} 条缺少 ZANNOTATIONUUID 的标注`,
      desc: "已回退本机主键生成不稳定 ID 并在账本标记，跨设备/重建副本后可能影响去重。"
    });
  }
  if (cloudOnlyAssets.size > 0) {
    checks.push({
      status: "warn",
      title: `检测到 ${cloudOnlyAssets.size} 本 iCloud 未下载书籍的标注`,
      desc: "本插件只读本地副本、不触发 iCloud 下载；云端未下载书籍的标注可能不完整，请以 Apple Books 内实际内容为准。"
    });
  }
  checks.push({
    status: "warn",
    title: "范围与完整性说明",
    desc: "仅支持 EPUB 划线与笔记：PDF 高亮、书签、当前阅读位置与已删除标注不导入；DRM 保护内容无法解析，且不读取 iCloud 未下载内容，因此不保证与 Apple Books 云端数据完全一致。"
  });

  const fileNameParts = [params.annotationFileName, params.libraryFileName].filter(Boolean);
  return {
    source: "apple",
    fileName: fileNameParts.length > 0 ? fileNameParts.join(" + ") : "Apple Books 副本（AEAnnotation + BKLibrary）",
    fileMeta: `2 个 SQLite 副本 · ${items.length} 条有效标注 · ${rawBooks.size} 本书目`,
    checks,
    books: [...rawBooks.values()],
    items,
    skippedRecords: skipped.records,
    summary,
    validationError: params.annotationRows.length === 0
      ? "副本中未读取到任何标注记录（AEAnnotation 为空）；请确认复制的是包含划线的本地副本。"
      : null
  };
}

/** 生成校验检查项：quick_check / 必需列 / WAL 提示。 */
export function buildAppleValidationChecks(input: {
  annotationFileName: string;
  libraryFileName: string;
  annotationQuickCheck: string;
  libraryQuickCheck: string;
  schema: AppleSchemaValidation;
  hasAnnotationWal: boolean;
  libraryWal: boolean;
}): ImportCheck[] {
  const checks: ImportCheck[] = [];
  const okQuick = /^ok$/i.test(input.annotationQuickCheck.trim());
  checks.push({
    status: okQuick ? "ok" : "error",
    title: `标注库副本校验：${input.annotationFileName}`,
    desc: okQuick
      ? `PRAGMA quick_check: ok${input.hasAnnotationWal ? "；已检测到伴随 -wal 文件" : "；未检测到同名 -wal 文件，若复制前未退出 Apple Books 可能遗漏最近新增划线"}.`
      : `PRAGMA quick_check 返回异常：${input.annotationQuickCheck || "未知错误"}。常见原因：复制时 Apple Books 未完全退出（⌘Q），或漏拷了同名 -wal/-shm 文件。`
  });
  const okLibrary = /^ok$/i.test(input.libraryQuickCheck.trim());
  checks.push({
    status: okLibrary ? "ok" : "error",
    title: `书目库副本校验：${input.libraryFileName}`,
    desc: okLibrary
      ? "PRAGMA quick_check: ok，只读打开成功。"
      : `PRAGMA quick_check 返回异常：${input.libraryQuickCheck || "未知错误"}。`
  });
  for (const error of input.schema.errors) {
    checks.push({ status: "error", title: "必需数据表与列结构校验失败", desc: error });
  }
  if (input.schema.ok) {
    checks.push({
      status: "ok",
      title: "必需数据表与列结构兼容",
      desc: "ZAEANNOTATION（稳定 ID / 类型 / 选中与上下文正文 / 笔记 / 创建时间）与 ZBKLIBRARYASSET（资产 ID / 书名 / 作者 / 内容类型）核心列均存在且可读。"
    });
  }
  for (const warning of input.schema.warnings) {
    checks.push({ status: "warn", title: "Schema 兼容提示", desc: warning });
  }
  if (!input.hasAnnotationWal || !input.libraryWal) {
    checks.push({
      status: "warn",
      title: "未检测到完整的 -wal 伴随文件",
      desc: "若复制前未退出 Apple Books，最近几分钟的新划线可能只存在于 -wal 中。副本仍可只读校验；请按指引 ⏎ ⌘Q 退出后重新复制 .sqlite 与 -wal/-shm。"
    });
  }
  checks.push({
    status: "ok",
    title: "只读保护生效",
    desc: "插件只读取授权范围内的数据库或手动副本，不修改原库或副本内容、不触发下载或 DRM。"
  });
  return checks;
}

/** 将错误态 Apple 校验结果包装为统一解析结果（供 UI 阻断下一步）。 */
export function buildAppleErrorResult(input: {
  fileName: string;
  checks: ImportCheck[];
  validationError: string;
}): ImportParseResult {
  return {
    source: "apple",
    fileName: input.fileName,
    fileMeta: "校验未通过",
    checks: input.checks,
    books: [],
    items: [],
    skippedRecords: [],
    summary: {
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
    },
    validationError: input.validationError
  };
}
