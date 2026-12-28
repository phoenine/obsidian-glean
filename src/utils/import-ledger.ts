/**
 * 导入账本（import-state.json）的纯数据操作：
 * 版本化状态、书目映射、items active 记录、ignored/墓碑、记住跳过、恢复/清除、
 * Vault 删除/重命名/对账（含 excerpts 目录缺失/为空时中止对账保护）。
 */
import type {
  ImportBookGroup,
  ImportBookMapping,
  ImportIgnoredReason,
  ImportIgnoredRecord,
  ImportItemRecord,
  ImportRunRecord,
  ImportSkippedBookRecord,
  ImportSource,
  ImportState
} from "./import-types";
import { canRememberSkipBook } from "./book-match";
import { t } from "../i18n";

export const IMPORT_STATE_VERSION = 1 as const;
export const IMPORT_STATE_FILE_NAME = "import-state.json";

export function emptyImportState(): ImportState {
  return {
    version: IMPORT_STATE_VERSION,
    updatedAt: "",
    bookMappings: [],
    items: {},
    ignored: [],
    skippedBooks: [],
    runs: []
  };
}

export function cloneImportState(state: ImportState): ImportState {
  return JSON.parse(JSON.stringify(state)) as ImportState;
}

export function ignoredReasonLabel(reason: ImportIgnoredReason | string): string {
  if (reason === "glean-delete") return t("import.ledger.reason.gleanDelete");
  if (reason === "vault-delete") return t("import.ledger.reason.vaultDelete");
  if (reason === "manual-skip") return t("import.ledger.reason.manualSkip");
  return t("import.ledger.reason.ignored");
}

function fail(message: string): never {
  throw new Error(t("import.ledger.invalidPrefix", { message }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") fail(t("import.ledger.field.string", { field }));
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail(t("import.ledger.field.string", { field }));
  return value;
}

function requireSource(value: unknown, field: string): ImportSource {
  if (value !== "kindle" && value !== "apple" && value !== "tauriview") {
    fail(t("import.ledger.field.source", { field }));
  }
  return value;
}

function sanitizeExtra(value: unknown, field: string): ImportItemRecord["extra"] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) fail(t("import.ledger.field.object", { field }));
  const extra: Record<string, string | number | boolean | undefined> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || item === null) continue;
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
      extra[key] = item;
    } else {
      fail(t("import.ledger.field.primitive", { field: `${field}.${key}` }));
    }
  }
  return extra;
}

/** 校验并归一化已保存的账本 JSON；任何结构错误都抛出可读错误（不静默建半套状态）。 */
export function normalizeImportState(raw: unknown): ImportState {
  if (!isPlainObject(raw)) fail(t("import.ledger.topObject"));
  if (raw.version !== IMPORT_STATE_VERSION) {
    fail(t("import.ledger.unsupportedVersion", { version: String(raw.version), current: IMPORT_STATE_VERSION }));
  }
  const base = emptyImportState();
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : "";

  if (!Array.isArray(raw.bookMappings)) fail(t("import.ledger.field.array", { field: "bookMappings" }));
  const bookMappings: ImportBookMapping[] = raw.bookMappings.map((entry, index) => {
    if (!isPlainObject(entry)) fail(t("import.ledger.field.object", { field: `bookMappings[${index}]` }));
    return {
      source: requireSource(entry.source, `bookMappings[${index}].source`),
      sourceBookId: requireString(entry.sourceBookId, `bookMappings[${index}].sourceBookId`),
      sourceTitle: optionalString(entry.sourceTitle, `bookMappings[${index}].sourceTitle`) ?? "",
      sourceAuthor: optionalString(entry.sourceAuthor, `bookMappings[${index}].sourceAuthor`) ?? "",
      bookKey: requireString(entry.bookKey, `bookMappings[${index}].bookKey`),
      updatedAt: optionalString(entry.updatedAt, `bookMappings[${index}].updatedAt`) ?? "",
      createdAt: optionalString(entry.createdAt, `bookMappings[${index}].createdAt`)
    };
  });

  if (!isPlainObject(raw.items)) fail(t("import.ledger.itemsObject"));
  const items: Record<string, ImportItemRecord> = {};
  for (const [key, entry] of Object.entries(raw.items)) {
    if (!isPlainObject(entry)) fail(t("import.ledger.field.object", { field: `items[${key}]` }));
    const status = entry.status ?? "active";
    if (status !== "active") fail(t("import.ledger.itemStatus", { field: `items[${key}].status` }));
    const record: ImportItemRecord = {
      sourceId: requireString(entry.sourceId, `items[${key}].sourceId`),
      sourceHash: optionalString(entry.sourceHash, `items[${key}].sourceHash`) ?? "",
      bookKey: requireString(entry.bookKey, `items[${key}].bookKey`),
      bookName: optionalString(entry.bookName, `items[${key}].bookName`),
      cardPath: requireString(entry.cardPath, `items[${key}].cardPath`),
      importedAt: requireString(entry.importedAt, `items[${key}].importedAt`),
      status: "active",
      source: requireSource(entry.source, `items[${key}].source`),
      sourceBookId: requireString(entry.sourceBookId, `items[${key}].sourceBookId`),
      quotePreview: optionalString(entry.quotePreview, `items[${key}].quotePreview`),
      sourceDate: optionalString(entry.sourceDate, `items[${key}].sourceDate`),
      extra: sanitizeExtra(entry.extra, `items[${key}].extra`),
      unstableId: entry.unstableId === true ? true : undefined,
      baseline: entry.baseline === true ? true : undefined,
      merged: entry.merged === true ? true : undefined
    };
    items[key] = record;
  }

  if (!Array.isArray(raw.ignored)) fail(t("import.ledger.field.array", { field: "ignored" }));
  const allowedReasons: ImportIgnoredReason[] = ["glean-delete", "vault-delete", "manual-skip"];
  const ignored: ImportIgnoredRecord[] = raw.ignored.map((entry, index) => {
    if (!isPlainObject(entry)) fail(t("import.ledger.field.object", { field: `ignored[${index}]` }));
    const reason = requireString(entry.reason, `ignored[${index}].reason`);
    if (!allowedReasons.includes(reason as ImportIgnoredReason)) {
      fail(t("import.ledger.ignoredReasonUnsupported", { field: `ignored[${index}].reason`, reason }));
    }
    return {
      sourceId: requireString(entry.sourceId, `ignored[${index}].sourceId`),
      source: requireSource(entry.source, `ignored[${index}].source`),
      bookKey: optionalString(entry.bookKey, `ignored[${index}].bookKey`),
      bookName: optionalString(entry.bookName, `ignored[${index}].bookName`),
      quotePreview: optionalString(entry.quotePreview, `ignored[${index}].quotePreview`),
      sourceDate: optionalString(entry.sourceDate, `ignored[${index}].sourceDate`),
      cardPath: optionalString(entry.cardPath, `ignored[${index}].cardPath`),
      deletedAt: requireString(entry.deletedAt, `ignored[${index}].deletedAt`),
      reason: reason as ImportIgnoredReason,
      sourceBookId: optionalString(entry.sourceBookId, `ignored[${index}].sourceBookId`)
    };
  });

  if (!Array.isArray(raw.skippedBooks)) fail(t("import.ledger.field.array", { field: "skippedBooks" }));
  const skippedBooks: ImportSkippedBookRecord[] = raw.skippedBooks.map((entry, index) => {
    if (!isPlainObject(entry)) fail(t("import.ledger.field.object", { field: `skippedBooks[${index}]` }));
    return {
      source: requireSource(entry.source, `skippedBooks[${index}].source`),
      sourceBookId: requireString(entry.sourceBookId, `skippedBooks[${index}].sourceBookId`),
      sourceTitle: optionalString(entry.sourceTitle, `skippedBooks[${index}].sourceTitle`) ?? "",
      sourceAuthor: optionalString(entry.sourceAuthor, `skippedBooks[${index}].sourceAuthor`) ?? "",
      createdAt: requireString(entry.createdAt, `skippedBooks[${index}].createdAt`)
    };
  });

  if (!Array.isArray(raw.runs)) fail(t("import.ledger.field.array", { field: "runs" }));
  const runs: ImportRunRecord[] = raw.runs.map((entry, index) => {
    if (!isPlainObject(entry)) fail(t("import.ledger.field.object", { field: `runs[${index}]` }));
    const numeric = (field: string): number => {
      const value = entry[field];
      return typeof value === "number" && Number.isFinite(value) ? value : 0;
    };
    return {
      id: optionalString(entry.id, `runs[${index}].id`) ?? `run-${index}`,
      at: optionalString(entry.at, `runs[${index}].at`) ?? "",
      source: requireSource(entry.source, `runs[${index}].source`),
      fileLabel: optionalString(entry.fileLabel, `runs[${index}].fileLabel`) ?? "",
      createdCount: numeric("createdCount"),
      mergedCount: entry.mergedCount !== undefined ? numeric("mergedCount") : undefined,
      createdBooks: numeric("createdBooks"),
      skippedImported: numeric("skippedImported"),
      skippedIgnored: numeric("skippedIgnored"),
      skippedInvalid: numeric("skippedInvalid"),
      failedCount: numeric("failedCount")
    };
  });

  return {
    ...base,
    updatedAt,
    bookMappings,
    items,
    ignored,
    skippedBooks,
    runs
  };
}

export function serializeImportState(state: ImportState): string {
  const normalized = normalizeImportState(state);
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

/* ============================ 映射 / 跳过记忆 ============================ */

export function findBookMapping(
  state: ImportState,
  source: ImportSource,
  sourceBookId: string
): ImportBookMapping | undefined {
  return state.bookMappings.find((mapping) => mapping.source === source && mapping.sourceBookId === sourceBookId);
}

export function linkBookMapping(
  state: ImportState,
  input: {
    source: ImportSource;
    sourceBookId: string;
    sourceTitle: string;
    sourceAuthor: string;
    bookKey: string;
    updatedAt: string;
  }
): ImportState {
  const next = cloneImportState(state);
  const existing = next.bookMappings.find(
    (mapping) => mapping.source === input.source && mapping.sourceBookId === input.sourceBookId
  );
  if (existing) {
    existing.sourceTitle = input.sourceTitle;
    existing.sourceAuthor = input.sourceAuthor;
    existing.bookKey = input.bookKey;
    existing.updatedAt = input.updatedAt;
  } else {
    next.bookMappings.unshift({
      source: input.source,
      sourceBookId: input.sourceBookId,
      sourceTitle: input.sourceTitle,
      sourceAuthor: input.sourceAuthor,
      bookKey: input.bookKey,
      updatedAt: input.updatedAt,
      createdAt: input.updatedAt
    });
  }
  next.skippedBooks = next.skippedBooks.filter(
    (entry) => !(entry.source === input.source && entry.sourceBookId === input.sourceBookId)
  );
  next.updatedAt = input.updatedAt;
  return next;
}

export function unlinkBookMapping(state: ImportState, source: ImportSource, sourceBookId: string): ImportState {
  const next = cloneImportState(state);
  next.bookMappings = next.bookMappings.filter(
    (mapping) => !(mapping.source === source && mapping.sourceBookId === sourceBookId)
  );
  return next;
}

export function rememberSkippedBook(
  state: ImportState,
  input: {
    source: ImportSource;
    sourceBookId: string;
    sourceTitle: string;
    sourceAuthor: string;
    createdAt: string;
  }
): ImportState {
  const next = cloneImportState(state);
  const existing = next.skippedBooks.find(
    (entry) => entry.source === input.source && entry.sourceBookId === input.sourceBookId
  );
  if (existing) {
    existing.sourceTitle = input.sourceTitle;
    existing.sourceAuthor = input.sourceAuthor;
  } else {
    next.skippedBooks.unshift({
      source: input.source,
      sourceBookId: input.sourceBookId,
      sourceTitle: input.sourceTitle,
      sourceAuthor: input.sourceAuthor,
      createdAt: input.createdAt
    });
  }
  // 记住跳过与书目映射互斥：显式跳过时移除旧关联，避免下次导入被映射覆盖
  next.bookMappings = next.bookMappings.filter(
    (mapping) => !(mapping.source === input.source && mapping.sourceBookId === input.sourceBookId)
  );
  return next;
}

export function forgetSkippedBook(state: ImportState, source: ImportSource, sourceBookId: string): ImportState {
  const next = cloneImportState(state);
  next.skippedBooks = next.skippedBooks.filter(
    (entry) => !(entry.source === source && entry.sourceBookId === sourceBookId)
  );
  return next;
}

/** 执行开始时把用户确认的书目动作写入账本（映射 / 记住跳过）。 */
export function applyGroupPersistence(
  state: ImportState,
  groups: readonly ImportBookGroup[],
  nowIso: string
): ImportState {
  let next = cloneImportState(state);
  for (const group of groups) {
    const canRemember = canRememberSkipBook(group);
    if (!canRemember && !group.targetBookKey && group.action !== "existing") {
      // 无独立书目 ID 的未知元数据默认跳过且不记忆跳过
      continue;
    }
    if (group.action === "existing" && group.targetBookKey) {
      next = linkBookMapping(next, {
        source: group.source,
        sourceBookId: group.sourceBookId,
        sourceTitle: group.sourceTitle,
        sourceAuthor: group.sourceAuthor,
        bookKey: group.targetBookKey,
        updatedAt: nowIso
      });
    } else if (group.action === "new" && group.createdBookKey) {
      next = linkBookMapping(next, {
        source: group.source,
        sourceBookId: group.sourceBookId,
        sourceTitle: group.sourceTitle,
        sourceAuthor: group.sourceAuthor,
        bookKey: group.createdBookKey,
        updatedAt: nowIso
      });
    } else if (group.action === "skip") {
      if (group.rememberSkip && canRemember) {
        next = rememberSkippedBook(next, {
          source: group.source,
          sourceBookId: group.sourceBookId,
          sourceTitle: group.sourceTitle,
          sourceAuthor: group.sourceAuthor,
          createdAt: nowIso
        });
      } else {
        next = forgetSkippedBook(next, group.source, group.sourceBookId);
      }
    }
  }
  return next;
}

/* ============================ items / 墓碑 ============================ */

export function recordActiveItem(state: ImportState, record: ImportItemRecord): ImportState {
  const next = cloneImportState(state);
  next.items[record.sourceId] = record;
  next.ignored = next.ignored.filter((entry) => entry.sourceId !== record.sourceId);
  return next;
}

export function findActiveItemByCardPath(state: ImportState, cardPath: string): ImportItemRecord | undefined {
  const target = cardPath.replace(/\\/g, "/");
  return Object.values(state.items).find((item) => item.cardPath.replace(/\\/g, "/") === target);
}

/** 查找指向同一摘抄卡片路径的所有 active 来源记录（跨源合并后可能存在多条）。 */
export function findActiveItemsByCardPath(state: ImportState, cardPath: string): ImportItemRecord[] {
  const target = cardPath.replace(/\\/g, "/");
  return Object.values(state.items).filter((item) => item.cardPath.replace(/\\/g, "/") === target);
}

/** 查询某 bookKey 在账本中已绑定的所有导入来源（去重）。 */
export function findBookSourcesInLedger(state: ImportState, bookKey: string): ImportSource[] {
  const key = bookKey.trim();
  if (!key) return [];
  const seen = new Set<ImportSource>();
  const sources: ImportSource[] = [];
  for (const mapping of state.bookMappings) {
    if (mapping.bookKey !== key || seen.has(mapping.source)) continue;
    seen.add(mapping.source);
    sources.push(mapping.source);
  }
  return sources;
}

/** 查询某摘抄卡片在账本中已绑定的所有导入来源（去重）。 */
export function findCardSourcesInLedger(state: ImportState, cardPath: string): ImportSource[] {
  const items = findActiveItemsByCardPath(state, cardPath);
  const seen = new Set<ImportSource>();
  const sources: ImportSource[] = [];
  for (const item of items) {
    if (seen.has(item.source)) continue;
    seen.add(item.source);
    sources.push(item.source);
  }
  return sources;
}

export interface CardDeleteResult {
  state: ImportState;
  changed: boolean;
  ignored?: ImportIgnoredRecord;
  ignoredList?: ImportIgnoredRecord[];
}

/** 拾墨内删除或 Vault 外部删除已导入卡片：将指向该路径的所有来源 active → ignored 墓碑（幂等，跨源均不复活）。 */
export function applyCardDeleted(
  state: ImportState,
  cardPath: string,
  reason: ImportIgnoredReason,
  deletedAt: string
): CardDeleteResult {
  const actives = findActiveItemsByCardPath(state, cardPath);
  if (actives.length === 0) return { state, changed: false };
  const next = cloneImportState(state);
  const createdRecords: ImportIgnoredRecord[] = [];
  for (const active of actives) {
    delete next.items[active.sourceId];
    const record: ImportIgnoredRecord = {
      sourceId: active.sourceId,
      source: active.source,
      bookKey: active.bookKey || undefined,
      bookName: active.bookName,
      quotePreview: active.quotePreview,
      sourceDate: active.sourceDate,
      cardPath: active.cardPath,
      deletedAt,
      reason,
      sourceBookId: active.sourceBookId
    };
    next.ignored = next.ignored.filter((entry) => entry.sourceId !== active.sourceId);
    next.ignored.unshift(record);
    createdRecords.push(record);
  }
  next.updatedAt = deletedAt;
  return { state: next, changed: true, ignored: createdRecords[0], ignoredList: createdRecords };
}

export function applyVaultRename(state: ImportState, oldPath: string, newPath: string): { state: ImportState; changed: boolean } {
  const oldNormalized = oldPath.replace(/\\/g, "/");
  const newNormalized = newPath.replace(/\\/g, "/");
  if (oldNormalized === newNormalized) return { state, changed: false };
  let changed = false;
  const next = cloneImportState(state);
  for (const item of Object.values(next.items)) {
    if (item.cardPath.replace(/\\/g, "/") === oldNormalized) {
      item.cardPath = newPath;
      changed = true;
    }
  }
  for (const ignored of next.ignored) {
    if (ignored.cardPath && ignored.cardPath.replace(/\\/g, "/") === oldNormalized) {
      ignored.cardPath = newPath;
      changed = true;
    }
  }
  return { state: changed ? next : state, changed };
}

export interface ReconcileResult {
  state: ImportState;
  changed: boolean;
  moved: number;
  aborted: boolean;
}

/**
 * 显式导入时对账：active 但文件路径已不存在的条目移入 ignored（Vault 外部删除）。
 * 当 excerpts 目录缺失/为空（没有任何摘抄文件）时中止对账，避免误判把全部 active 标成已删。
 */
export function reconcileMissingCards(
  state: ImportState,
  existingPaths: ReadonlySet<string>,
  guard: { excerptsFolderHasFiles: boolean },
  nowIso: string
): ReconcileResult {
  if (!guard.excerptsFolderHasFiles) {
    return { state, changed: false, moved: 0, aborted: true };
  }
  const existing = new Set([...existingPaths].map((path) => path.replace(/\\/g, "/")));
  const missing = Object.values(state.items).filter((item) => !existing.has(item.cardPath.replace(/\\/g, "/")));
  if (missing.length === 0) return { state, changed: false, moved: 0, aborted: false };
  let next = cloneImportState(state);
  let moved = 0;
  for (const item of missing) {
    delete next.items[item.sourceId];
    next.ignored = next.ignored.filter((entry) => entry.sourceId !== item.sourceId);
    next.ignored.unshift({
      sourceId: item.sourceId,
      source: item.source,
      bookKey: item.bookKey || undefined,
      bookName: item.bookName,
      quotePreview: item.quotePreview,
      sourceDate: item.sourceDate,
      cardPath: item.cardPath,
      deletedAt: nowIso,
      reason: "vault-delete",
      sourceBookId: item.sourceBookId
    });
    moved += 1;
  }
  next.updatedAt = nowIso;
  return { state: next, changed: moved > 0, moved, aborted: false };
}

export function restoreIgnored(state: ImportState, sourceIds: readonly string[]): { state: ImportState; removed: number } {
  const ids = new Set(sourceIds);
  if (ids.size === 0) return { state, removed: 0 };
  const next = cloneImportState(state);
  const before = next.ignored.length;
  next.ignored = next.ignored.filter((entry) => !ids.has(entry.sourceId));
  return { state: next, removed: before - next.ignored.length };
}

/** 清除忽略记录（语义与恢复导入一致：仅移除忽略记录，下次导入按正常流程重建）。 */
export function clearIgnored(state: ImportState, sourceIds: readonly string[]): { state: ImportState; removed: number } {
  return restoreIgnored(state, sourceIds);
}

/* ============================ 运行历史 ============================ */

export function prependRunRecord(state: ImportState, run: ImportRunRecord, maxRuns = 50): ImportState {
  const next = cloneImportState(state);
  next.runs = [run, ...next.runs.filter((entry) => entry.id !== run.id)].slice(0, maxRuns);
  return next;
}

export function updateRunRecord(state: ImportState, runId: string, patch: Partial<ImportRunRecord>): ImportState {
  const next = cloneImportState(state);
  const existing = next.runs.find((entry) => entry.id === runId);
  if (existing) Object.assign(existing, patch);
  return next;
}

/* ============================ 查询辅助 ============================ */

export interface IgnoredFilter {
  source: "all" | ImportSource;
  bookName: string;
  query: string;
}

export function filterIgnoredRecords(
  records: readonly ImportIgnoredRecord[],
  filter: IgnoredFilter
): ImportIgnoredRecord[] {
  const query = filter.query.trim().toLowerCase();
  return records.filter((record) => {
    if (filter.source !== "all" && record.source !== filter.source) return false;
    if (filter.bookName !== "all" && (record.bookName ?? "") !== filter.bookName) return false;
    if (!query) return true;
    const haystack = `${record.bookName ?? ""} ${record.quotePreview ?? ""} ${ignoredReasonLabel(record.reason)}`.toLowerCase();
    return haystack.includes(query);
  });
}

export function collectIgnoredBookNames(records: readonly ImportIgnoredRecord[]): string[] {
  const names = new Set<string>();
  for (const record of records) {
    if (record.bookName) names.add(record.bookName);
  }
  return [...names].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

export function countActiveItems(state: ImportState): number {
  return Object.keys(state.items).length;
}
