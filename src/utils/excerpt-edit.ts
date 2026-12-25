/**
 * 摘抄编辑（列表卡就地编辑 / 详情信息卡编辑）的纯逻辑辅助：
 * 草稿会话、章节/页码校验、标签解析、变更字段合并、旧值提示与编辑指针同步。
 * 与新建摘抄弹窗共用同一套解析规则，避免另造格式。
 */
import type { Excerpt, ExcerptEditSnapshot, ExcerptFieldUpdates } from "../types";
import { splitList } from "./form";
import { normalizeTagLabels } from "./tags";
import { collectMoodOptions } from "./view-logic";

export const EXCERPT_EDITABLE_FIELDS = ["quote", "insight", "chapter", "page", "tags", "mood"] as const;
export type ExcerptEditFieldName = (typeof EXCERPT_EDITABLE_FIELDS)[number];

export interface ExcerptEditDraft {
  quote: string;
  insight: string;
  chapter: string;
  page: string;
  tags: string;
  mood: string;
}

export type ExcerptEditField = "quote" | "chapter" | "page";

export interface ExcerptEditPayload {
  quote: string;
  insight: string;
  chapter: number | undefined;
  page: number | undefined;
  tags: string[];
  mood: string;
}

export type ExcerptEditValidation =
  | { ok: true; value: ExcerptEditPayload }
  | { ok: false; field: ExcerptEditField; message: string };

export type ExcerptNumberParseResult =
  | { ok: true; value: number | undefined }
  | { ok: false; message: string };

/** 按摘抄路径共享的编辑会话：草稿 + 初始草稿 + 原始快照 + 提交状态。 */
export interface ExcerptEditSession {
  path: string;
  id: number;
  draft: ExcerptEditDraft;
  baselineDraft: ExcerptEditDraft;
  rawBaseline: ExcerptEditSnapshot;
  saving: boolean;
  error: string | null;
}

export interface ExcerptEditChanges {
  changed: ExcerptEditFieldName[];
  updates: ExcerptFieldUpdates;
}

export type ExcerptEditSessionValidation =
  | { ok: true; changes: ExcerptEditChanges }
  | { ok: false; field: ExcerptEditField; message: string };

export interface ExcerptEditPointerState {
  inlineEditPath: string | null;
  detailEditPath: string | null;
}

export interface ExcerptEditReconcileContext {
  activeDetailPath: string | null;
  visiblePaths?: readonly string[] | null;
}

/** 从既有摘抄构造原始编辑快照（优先使用解析时保留的 frontmatter 原始值）。 */
export function createExcerptEditSnapshotFromExcerpt(
  excerpt: Pick<Excerpt, "quote" | "insight" | "chapter" | "page" | "tags" | "mood"> & {
    rawEditSnapshot?: ExcerptEditSnapshot;
  }
): ExcerptEditSnapshot {
  if (excerpt.rawEditSnapshot) {
    return { ...excerpt.rawEditSnapshot, tags: [...excerpt.rawEditSnapshot.tags] };
  }
  return {
    quote: excerpt.quote ?? "",
    insight: excerpt.insight ?? "",
    chapter: excerpt.chapter !== undefined && excerpt.chapter !== null ? String(excerpt.chapter) : "",
    page: excerpt.page !== undefined && excerpt.page !== null ? String(excerpt.page) : "",
    tags: normalizeTagLabels(excerpt.tags),
    mood: excerpt.mood ?? ""
  };
}

/** 从原始快照生成界面草稿（保留旧值；标签展示为归一化后的现有标签文本）。 */
export function draftFromSnapshot(snapshot: ExcerptEditSnapshot): ExcerptEditDraft {
  return {
    quote: snapshot.quote,
    insight: snapshot.insight,
    chapter: snapshot.chapter,
    page: snapshot.page,
    tags: normalizeTagLabels(snapshot.tags).join(", "),
    mood: snapshot.mood.trim()
  };
}

/** 从既有摘抄构造编辑草稿：草稿包含 quote/insight/chapter/page/tags/mood。 */
export function createExcerptEditDraft(
  excerpt: Pick<Excerpt, "quote" | "insight" | "chapter" | "page" | "tags" | "mood"> & {
    rawEditSnapshot?: ExcerptEditSnapshot;
  }
): ExcerptEditDraft {
  return draftFromSnapshot(createExcerptEditSnapshotFromExcerpt(excerpt));
}

/** 章节 / 页码：空值表示清空，其余必须为非负整数（拒绝小数、负数、科学计数法与非法字符）。 */
export function parseExcerptNumberInput(
  raw: string | number | null | undefined,
  label: "章节" | "页码"
): ExcerptNumberParseResult {
  if (raw === null || raw === undefined) return { ok: true, value: undefined };
  if (typeof raw === "number") {
    if (Number.isSafeInteger(raw) && raw >= 0) return { ok: true, value: raw };
    return { ok: false, message: `${label}需为非负整数` };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (!/^\d+$/.test(trimmed)) return { ok: false, message: `${label}需为非负整数` };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return { ok: false, message: `${label}需为非负整数` };
  return { ok: true, value: parsed };
}

/** 标签输入：逗号（半角 / 中文逗号）分隔，与 ExcerptFormModal 的 splitList 一致；去 #、trim、去重、忽略空项。 */
export function parseExcerptTagsInput(value: string): string[] {
  return normalizeTagLabels(splitList(value));
}

/** 校验完整草稿并生成可写回的归一化载荷（用于新建摘抄弹窗）。 */
export function validateExcerptEditDraft(draft: ExcerptEditDraft): ExcerptEditValidation {
  const quote = draft.quote.trim();
  if (!quote) {
    return { ok: false, field: "quote", message: "摘抄内容不能为空" };
  }
  const chapter = parseExcerptNumberInput(draft.chapter, "章节");
  if (!chapter.ok) {
    return { ok: false, field: "chapter", message: chapter.message };
  }
  const page = parseExcerptNumberInput(draft.page, "页码");
  if (!page.ok) {
    return { ok: false, field: "page", message: page.message };
  }
  return {
    ok: true,
    value: {
      quote,
      insight: draft.insight.trim(),
      chapter: chapter.value,
      page: page.value,
      tags: parseExcerptTagsInput(draft.tags),
      mood: draft.mood.trim()
    }
  };
}

/**
 * 编辑会话保存前校验：只提交相对初始草稿实际改动的字段，
 * 且只对实际改动的字段做校验/归一化（旧卡未编辑的非数字/含逗号旧值不会被改写）。
 */
export function validateExcerptEditSession(session: ExcerptEditSession): ExcerptEditSessionValidation {
  const { draft, baselineDraft } = session;
  const updates: ExcerptFieldUpdates = {};
  const changed: ExcerptEditFieldName[] = [];

  if (draft.quote !== baselineDraft.quote) {
    const quote = draft.quote.trim();
    if (!quote) return { ok: false, field: "quote", message: "摘抄内容不能为空" };
    updates.quote = quote;
    changed.push("quote");
  }
  if (draft.insight !== baselineDraft.insight) {
    updates.insight = draft.insight.trim();
    changed.push("insight");
  }
  if (draft.chapter !== baselineDraft.chapter) {
    const chapter = parseExcerptNumberInput(draft.chapter, "章节");
    if (!chapter.ok) return { ok: false, field: "chapter", message: chapter.message };
    updates.chapter = chapter.value;
    changed.push("chapter");
  }
  if (draft.page !== baselineDraft.page) {
    const page = parseExcerptNumberInput(draft.page, "页码");
    if (!page.ok) return { ok: false, field: "page", message: page.message };
    updates.page = page.value;
    changed.push("page");
  }
  if (draft.tags !== baselineDraft.tags) {
    updates.tags = parseExcerptTagsInput(draft.tags);
    changed.push("tags");
  }
  if (draft.mood !== baselineDraft.mood) {
    updates.mood = draft.mood.trim();
    changed.push("mood");
  }
  return { ok: true, changes: { changed, updates } };
}

/** 旧卡无法用新控件表示的值提示（未修改时保留原 YAML，不静默清空）。 */
export function getExcerptEditLegacyWarnings(rawBaseline: ExcerptEditSnapshot, draft: ExcerptEditDraft): string[] {
  const warnings: string[] = [];
  if (rawBaseline.chapter !== "" && draft.chapter === rawBaseline.chapter) {
    const parsed = parseExcerptNumberInput(rawBaseline.chapter, "章节");
    if (!parsed.ok) warnings.push(`章节旧值「${rawBaseline.chapter}」不是非负整数，不修改将原样保留`);
  }
  if (rawBaseline.page !== "" && draft.page === rawBaseline.page) {
    const parsed = parseExcerptNumberInput(rawBaseline.page, "页码");
    if (!parsed.ok) warnings.push(`页码旧值「${rawBaseline.page}」不是非负整数，不修改将原样保留`);
  }
  const normalizedRawTags = normalizeTagLabels(rawBaseline.tags);
  const displayTags = draftFromSnapshot(rawBaseline).tags;
  if (draft.tags === displayTags) {
    const roundTrip = parseExcerptTagsInput(displayTags);
    if (roundTrip.join("\u0000") !== normalizedRawTags.join("\u0000")) {
      warnings.push(`标签旧值「${rawBaseline.tags.join(", ")}」含分隔符，不修改将原样保留`);
    }
  }
  return warnings;
}

/** 同步列表卡就地编辑与详情编辑指针：失效路径对应的编辑态/草稿需要清理。 */
export function reconcileExcerptEditPointers(
  state: ExcerptEditPointerState,
  context: ExcerptEditReconcileContext
): { state: ExcerptEditPointerState; discardedPaths: string[] } {
  const visible = context.visiblePaths ? new Set(context.visiblePaths) : null;
  const discarded = new Set<string>();
  let inlineEditPath = state.inlineEditPath;
  let detailEditPath = state.detailEditPath;
  if (inlineEditPath && visible && !visible.has(inlineEditPath)) {
    discarded.add(inlineEditPath);
    inlineEditPath = null;
  }
  if (detailEditPath && detailEditPath !== context.activeDetailPath) {
    discarded.add(detailEditPath);
    detailEditPath = null;
  }
  return { state: { inlineEditPath, detailEditPath }, discardedPaths: [...discarded] };
}

/** 按路径维护编辑会话：支持共享草稿、延迟保存身份校验与重复提交保护。 */
export class ExcerptEditSessionStore {
  private sessions = new Map<string, ExcerptEditSession>();
  private nextId = 0;

  get(path: string): ExcerptEditSession | undefined {
    return this.sessions.get(path);
  }

  has(path: string): boolean {
    return this.sessions.has(path);
  }

  open(path: string, snapshot: ExcerptEditSnapshot): ExcerptEditSession {
    const existing = this.sessions.get(path);
    if (existing) return existing;
    const draft = draftFromSnapshot(snapshot);
    const session: ExcerptEditSession = {
      path,
      id: ++this.nextId,
      draft,
      baselineDraft: { ...draft },
      rawBaseline: { ...snapshot, tags: [...snapshot.tags] },
      saving: false,
      error: null
    };
    this.sessions.set(path, session);
    return session;
  }

  discard(path: string): void {
    this.sessions.delete(path);
  }

  discardIfCurrent(path: string, session: ExcerptEditSession): boolean {
    if (this.sessions.get(path) !== session) return false;
    this.sessions.delete(path);
    return true;
  }

  beginSave(path: string): ExcerptEditSession | null {
    const session = this.sessions.get(path);
    if (!session || session.saving) return null;
    session.saving = true;
    session.error = null;
    return session;
  }

  completeSave(path: string, session: ExcerptEditSession): boolean {
    if (this.sessions.get(path) !== session) return false;
    this.sessions.delete(path);
    return true;
  }

  failSave(path: string, session: ExcerptEditSession, error: string): void {
    if (this.sessions.get(path) !== session) return;
    session.saving = false;
    session.error = error;
  }

  rename(oldPath: string, newPath: string): void {
    if (oldPath === newPath) return;
    const session = this.sessions.get(oldPath);
    if (!session) return;
    this.sessions.delete(oldPath);
    session.path = newPath;
    this.sessions.set(newPath, session);
  }

  clear(): void {
    this.sessions.clear();
  }

  paths(): string[] {
    return [...this.sessions.keys()];
  }
}

/** 心情下拉选项：settings.moods + 现有摘抄中的自定义心情，并补齐当前值（去重）。 */
export function collectExcerptEditMoodOptions(
  configured: readonly string[],
  excerpts: readonly Pick<Excerpt, "mood">[],
  currentMood?: string | null
): string[] {
  const options = collectMoodOptions(configured, excerpts);
  const current = (currentMood ?? "").trim();
  if (current && !options.includes(current)) options.push(current);
  return options;
}
