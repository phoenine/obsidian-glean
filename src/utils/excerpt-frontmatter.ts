/**
 * 摘抄 frontmatter 的实时合并逻辑（纯函数，便于测试）：
 * - 在实时正文中解析 frontmatter，不依赖可能缺失/滞后的 metadataCache；
 * - 仅替换 updates 中出现的已知字段，未编辑字段（含旧卡非数字章节/页码、含逗号单标签）与未知结构保持原始 YAML 行；
 * - 已知字段按 KnowledgeOS 顺序输出，未知字段保持在后面且原样不动；
 * - 提供基于草稿初始快照的并发冲突检测。
 */
import type { ExcerptEditSnapshot, ExcerptFieldUpdates } from "../types";
import {
  parseFrontmatterEntries,
  replaceFrontmatter,
  serializeFrontmatterField,
  type FrontmatterEntry,
  type ParsedFrontmatterEntries
} from "./frontmatter";
import { parseExcerptNumberInput, parseExcerptTagsInput } from "./excerpt-edit";
import { normalizeTagLabels } from "./tags";

export const EXCERPT_FIELD_ORDER = [
  "created",
  "book_key",
  "quote",
  "book",
  "insight",
  "chapter",
  "page",
  "tags",
  "mood"
] as const;

export type ExcerptEditableField = "quote" | "insight" | "chapter" | "page" | "tags" | "mood";
const EDITABLE_FIELDS: readonly ExcerptEditableField[] = ["quote", "insight", "chapter", "page", "tags", "mood"];
const FIELD_LABELS: Record<ExcerptEditableField, string> = {
  quote: "摘抄内容",
  insight: "个人感悟",
  chapter: "章节",
  page: "页码",
  tags: "标签",
  mood: "心情"
};

export class ExcerptSaveConflictError extends Error {
  field: ExcerptEditableField;

  constructor(field: ExcerptEditableField, message: string) {
    super(message);
    this.name = "ExcerptSaveConflictError";
    this.field = field;
  }
}

export interface ExcerptUpdateOptions {
  /** 草稿初始原始快照；提供时对本次实际更新的字段做并发修改冲突检测。 */
  baseline?: ExcerptEditSnapshot;
}

export interface ExcerptSnapshotParseResult {
  ok: boolean;
  snapshot?: ExcerptEditSnapshot;
  error?: string;
}

/** 从已解析的 frontmatter 条目提取可编辑字段原始快照；已知字段格式解析失败返回错误。 */
export function extractExcerptEditSnapshot(entries: FrontmatterEntry[]): ExcerptSnapshotParseResult {
  const byKey = new Map<string, FrontmatterEntry>();
  for (const entry of entries) {
    if (byKey.has(entry.key)) return { ok: false, error: `重复键 ${entry.key}` };
    byKey.set(entry.key, entry);
  }

  const readScalar = (key: "quote" | "insight" | "chapter" | "page" | "mood"): string | null => {
    const entry = byKey.get(key);
    if (!entry) return "";
    const value = entry.value;
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return null;
  };

  const quote = readScalar("quote");
  if (quote === null) return { ok: false, error: "quote 字段无法解析" };
  const insight = readScalar("insight");
  if (insight === null) return { ok: false, error: "insight 字段无法解析" };
  const chapter = readScalar("chapter");
  if (chapter === null) return { ok: false, error: "chapter 字段无法解析" };
  const page = readScalar("page");
  if (page === null) return { ok: false, error: "page 字段无法解析" };
  const mood = readScalar("mood");
  if (mood === null) return { ok: false, error: "mood 字段无法解析" };

  let tags: string[] = [];
  const tagsEntry = byKey.get("tags");
  if (tagsEntry) {
    const tagsValue = tagsEntry.value;
    if (tagsValue === null || tagsValue === undefined) {
      tags = [];
    } else if (Array.isArray(tagsValue)) {
      for (const item of tagsValue) {
        if (item === null || item === undefined) continue;
        if (typeof item === "object") return { ok: false, error: "tags 字段含复杂列表项" };
        const text = String(item).trim();
        if (text !== "") tags.push(text);
      }
    } else if (typeof tagsValue === "string" || typeof tagsValue === "number" || typeof tagsValue === "boolean") {
      const text = String(tagsValue).trim();
      tags = text === "" ? [] : [text];
    } else {
      return { ok: false, error: "tags 字段无法解析" };
    }
  }

  return {
    ok: true,
    snapshot: { quote, insight, chapter, page, tags, mood }
  };
}

/** 解析实时 Markdown 正文，返回可编辑字段原始快照；解析失败时拒绝写回。 */
export function parseExcerptEditSnapshot(content: string): ExcerptSnapshotParseResult {
  const parsed = parseFrontmatterEntries(content);
  if (!parsed.ok) return { ok: false, error: parsed.error ?? "frontmatter 解析失败" };
  return extractExcerptEditSnapshot(parsed.entries);
}

/**
 * 在实时正文上应用字段更新并返回新的完整文件内容：
 * - 解析失败 / 校验失败 / 冲突检测失败均抛出错误（不产生写入）；
 * - 未修改字段保留原始 YAML 行，只有 updates 中出现的字段会被重新序列化。
 */
export function updateExcerptContent(
  content: string,
  updates: ExcerptFieldUpdates,
  options: ExcerptUpdateOptions = {}
): string {
  const parsed: ParsedFrontmatterEntries = parseFrontmatterEntries(content);
  if (!parsed.ok) {
    throw new Error(`无法解析摘抄 frontmatter：${parsed.error ?? "格式错误"}`);
  }
  const snapshotResult = extractExcerptEditSnapshot(parsed.entries);
  if (!snapshotResult.ok || !snapshotResult.snapshot) {
    throw new Error(`无法解析摘抄 frontmatter：${snapshotResult.error ?? "格式错误"}`);
  }
  const normalized = normalizeFieldUpdates(updates);
  const updateKeys = EDITABLE_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(normalized, field));
  if (options.baseline) {
    for (const field of updateKeys) {
      if (!snapshotFieldEquals(field, snapshotResult.snapshot, options.baseline)) {
        throw new ExcerptSaveConflictError(
          field,
          `字段「${FIELD_LABELS[field]}」已被其他操作修改，保存已取消，草稿已保留`
        );
      }
    }
  }
  const frontmatter = buildUpdatedFrontmatterBlock(parsed, normalized);
  return replaceFrontmatter(content, frontmatter);
}

function normalizeFieldUpdates(updates: ExcerptFieldUpdates): Partial<Record<ExcerptEditableField, unknown>> {
  const normalized: Partial<Record<ExcerptEditableField, unknown>> = {};
  if (Object.prototype.hasOwnProperty.call(updates, "quote")) {
    const quote = String(updates.quote ?? "").trim();
    if (!quote) throw new Error("摘抄内容不能为空");
    normalized.quote = quote;
  }
  if (Object.prototype.hasOwnProperty.call(updates, "insight")) {
    normalized.insight = String(updates.insight ?? "").trim();
  }
  if (Object.prototype.hasOwnProperty.call(updates, "chapter")) {
    const chapter = parseExcerptNumberInput(updates.chapter, "章节");
    if (!chapter.ok) throw new Error(chapter.message);
    normalized.chapter = chapter.value;
  }
  if (Object.prototype.hasOwnProperty.call(updates, "page")) {
    const page = parseExcerptNumberInput(updates.page, "页码");
    if (!page.ok) throw new Error(page.message);
    normalized.page = page.value;
  }
  if (Object.prototype.hasOwnProperty.call(updates, "tags")) {
    const raw = updates.tags;
    normalized.tags = typeof raw === "string" ? parseExcerptTagsInput(raw) : normalizeTagLabels(raw ?? []);
  }
  if (Object.prototype.hasOwnProperty.call(updates, "mood")) {
    normalized.mood = updates.mood === null || updates.mood === undefined ? "" : String(updates.mood).trim();
  }
  return normalized;
}

function snapshotFieldEquals(
  field: ExcerptEditableField,
  current: ExcerptEditSnapshot,
  baseline: ExcerptEditSnapshot
): boolean {
  if (field === "tags") {
    if (current.tags.length !== baseline.tags.length) return false;
    return current.tags.every((tag, index) => tag === baseline.tags[index]);
  }
  return current[field] === baseline[field];
}

function buildUpdatedFrontmatterBlock(
  parsed: ParsedFrontmatterEntries,
  normalized: Partial<Record<ExcerptEditableField, unknown>>
): string {
  const existing = new Map<string, FrontmatterEntry>();
  for (const entry of parsed.entries) existing.set(entry.key, entry);
  const known = new Set<string>(EXCERPT_FIELD_ORDER);
  const lines: string[] = [...parsed.leadingTrivia];

  for (const key of EXCERPT_FIELD_ORDER) {
    const entry = existing.get(key);
    if (Object.prototype.hasOwnProperty.call(normalized, key)) {
      lines.push(...serializeFrontmatterField(key, normalized[key as ExcerptEditableField]));
      if (entry && entry.trailingLines.length > 0) lines.push(...entry.trailingLines);
    } else if (entry) {
      lines.push(...entry.rawLines, ...entry.trailingLines);
    }
  }
  for (const entry of parsed.entries) {
    if (known.has(entry.key)) continue;
    lines.push(...entry.rawLines, ...entry.trailingLines);
  }
  return ["---", ...lines, "---"].join("\n");
}
