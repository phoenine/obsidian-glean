/**
 * 摘抄编辑（列表卡就地编辑 / 详情信息卡编辑）的纯逻辑辅助：
 * 草稿会话、章节/页码校验、标签解析、变更字段合并、旧值提示与编辑指针同步。
 * 与新建摘抄弹窗共用同一套解析规则，避免另造格式。
 */
import type { Excerpt, ExcerptEditSnapshot, ExcerptFieldUpdates } from "../types";
import { splitList } from "./form";
import { normalizeTagLabels } from "./tags";
import { collectMoodOptions } from "./view-logic";
import { t } from "../i18n";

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
  /** 最近一次提交保存时的草稿快照，用于检测保存期间的新输入。 */
  pendingDraft: ExcerptEditDraft | null;
}

export type ExcerptSaveCompletion = "cleared" | "kept-newer-draft" | "stale";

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
  const localizedLabel = label === "章节" ? t("common.chapterLabel") : t("common.pageLabel");
  const invalidMessage = (): string => t("excerpt.validation.numberInvalid", { label: localizedLabel });
  if (raw === null || raw === undefined) return { ok: true, value: undefined };
  if (typeof raw === "number") {
    if (Number.isSafeInteger(raw) && raw >= 0) return { ok: true, value: raw };
    return { ok: false, message: invalidMessage() };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (!/^\d+$/.test(trimmed)) return { ok: false, message: invalidMessage() };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return { ok: false, message: invalidMessage() };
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
    return { ok: false, field: "quote", message: t("excerpt.validation.quoteEmpty") };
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
    if (!quote) return { ok: false, field: "quote", message: t("excerpt.validation.quoteEmpty") };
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
    if (!parsed.ok) {
      warnings.push(t("excerpt.validation.chapterLegacy", { value: rawBaseline.chapter }));
    }
  }
  if (rawBaseline.page !== "" && draft.page === rawBaseline.page) {
    const parsed = parseExcerptNumberInput(rawBaseline.page, "页码");
    if (!parsed.ok) {
      warnings.push(t("excerpt.validation.pageLegacy", { value: rawBaseline.page }));
    }
  }
  const normalizedRawTags = normalizeTagLabels(rawBaseline.tags);
  const displayTags = draftFromSnapshot(rawBaseline).tags;
  if (draft.tags === displayTags) {
    const roundTrip = parseExcerptTagsInput(displayTags);
    if (roundTrip.join("\u0000") !== normalizedRawTags.join("\u0000")) {
      warnings.push(t("excerpt.validation.tagsLegacy", { value: rawBaseline.tags.join(", ") }));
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

/** 把成功保存的字段合并进草稿初始快照，供保存期间继续输入后的下一次保存使用。 */
export function applyExcerptUpdatesToSnapshot(
  snapshot: ExcerptEditSnapshot,
  updates: ExcerptFieldUpdates
): ExcerptEditSnapshot {
  const next: ExcerptEditSnapshot = { ...snapshot, tags: [...snapshot.tags] };
  if (Object.prototype.hasOwnProperty.call(updates, "quote")) next.quote = String(updates.quote ?? "");
  if (Object.prototype.hasOwnProperty.call(updates, "insight")) next.insight = String(updates.insight ?? "");
  if (Object.prototype.hasOwnProperty.call(updates, "chapter")) {
    next.chapter = updates.chapter === undefined || updates.chapter === null ? "" : String(updates.chapter);
  }
  if (Object.prototype.hasOwnProperty.call(updates, "page")) {
    next.page = updates.page === undefined || updates.page === null ? "" : String(updates.page);
  }
  if (Object.prototype.hasOwnProperty.call(updates, "tags")) {
    const raw = updates.tags;
    next.tags = typeof raw === "string" ? parseExcerptTagsInput(raw) : normalizeTagLabels(raw ?? []);
  }
  if (Object.prototype.hasOwnProperty.call(updates, "mood")) {
    next.mood = updates.mood === null || updates.mood === undefined ? "" : String(updates.mood);
  }
  return next;
}

function draftEquals(left: ExcerptEditDraft, right: ExcerptEditDraft): boolean {
  return left.quote === right.quote
    && left.insight === right.insight
    && left.chapter === right.chapter
    && left.page === right.page
    && left.tags === right.tags
    && left.mood === right.mood;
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
      error: null,
      pendingDraft: null
    };
    this.sessions.set(path, session);
    return session;
  }

  discard(path: string): void {
    this.sessions.delete(path);
  }

  /** 按会话对象查找它当前所在的路径（重命名后也能找到新路径）。 */
  currentPath(session: ExcerptEditSession): string | null {
    if (this.sessions.get(session.path) === session) return session.path;
    for (const [path, current] of this.sessions) {
      if (current === session) return path;
    }
    return null;
  }

  isCurrent(session: ExcerptEditSession): boolean {
    return this.currentPath(session) !== null;
  }

  discardIfCurrent(sessionOrPath: ExcerptEditSession | string, sessionArg?: ExcerptEditSession): boolean {
    const session = typeof sessionOrPath === "string" ? sessionArg : sessionOrPath;
    if (!session) return false;
    const path = this.currentPath(session);
    if (path === null) return false;
    this.sessions.delete(path);
    return true;
  }

  beginSave(sessionOrPath: ExcerptEditSession | string): ExcerptEditSession | null {
    const session = typeof sessionOrPath === "string"
      ? this.sessions.get(sessionOrPath)
      : this.currentPath(sessionOrPath) !== null
        ? sessionOrPath
        : undefined;
    if (!session || session.saving) return null;
    session.saving = true;
    session.error = null;
    session.pendingDraft = { ...session.draft };
    return session;
  }

  /**
   * 收尾保存：按会话对象定位当前路径（兼容保存中重命名）。
   * 若保存期间草稿有新输入，保留会话与最新草稿，并把基线前移到已保存快照；否则清理会话。
   */
  finishSave(session: ExcerptEditSession, updates: ExcerptFieldUpdates = {}): ExcerptSaveCompletion {
    const path = this.currentPath(session);
    if (path === null) return "stale";
    const pending = session.pendingDraft ?? { ...session.draft };
    const draftChanged = !draftEquals(session.draft, pending);
    if (Object.keys(updates).length > 0) {
      session.rawBaseline = applyExcerptUpdatesToSnapshot(session.rawBaseline, updates);
    }
    session.baselineDraft = { ...pending };
    session.pendingDraft = null;
    session.saving = false;
    session.error = null;
    if (draftChanged) return "kept-newer-draft";
    this.sessions.delete(path);
    return "cleared";
  }

  /** 兼容旧签名的收尾方法：返回是否成功清理会话。 */
  completeSave(
    pathOrSession: string | ExcerptEditSession,
    sessionArg?: ExcerptEditSession,
    updates: ExcerptFieldUpdates = {}
  ): boolean {
    const session = typeof pathOrSession === "string" ? sessionArg : pathOrSession;
    if (!session) return false;
    return this.finishSave(session, updates) === "cleared";
  }

  failSave(
    pathOrSession: ExcerptEditSession | string,
    errorOrSession: string | ExcerptEditSession,
    maybeError?: string
  ): boolean {
    let session: ExcerptEditSession | undefined;
    let error: string;
    if (typeof pathOrSession === "string") {
      session = typeof errorOrSession === "string" ? this.sessions.get(pathOrSession) : errorOrSession;
      error = typeof errorOrSession === "string" ? errorOrSession : maybeError ?? "";
    } else {
      session = pathOrSession;
      error = typeof errorOrSession === "string" ? errorOrSession : maybeError ?? "";
    }
    if (!session) return false;
    const path = this.currentPath(session);
    if (path === null) return false;
    session.saving = false;
    session.error = error;
    session.pendingDraft = null;
    return true;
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
