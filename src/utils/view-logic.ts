/**
 * 拾墨主工作区视图的纯逻辑辅助：筛选、导航、容器宽度档位与展示派生。
 * 与 DOM / Obsidian 无关，便于在 Node 下直接测试。
 */
import type { Book, Excerpt, ZhaiZhaiViewMode } from "../types";
import type { CoachReview } from "./coach-review";
import type { ThinkingCard } from "./thinking-card";

/** 宽屏（双栏）最小容器宽度，对应 styles.css 的 @container (max-width: 939px)。 */
export const WIDE_LAYOUT_MIN_WIDTH = 940;
/** 窄屏边界：< 620px 为窄屏，620px–939px 为分屏。 */
export const NARROW_LAYOUT_MAX_WIDTH = 619;

export type LayoutTier = "wide" | "split" | "narrow";

/** 按拾墨主工作区容器宽度划分为宽屏 / 分屏 / 窄屏三档。 */
export function resolveLayoutTier(width: number): LayoutTier {
  if (width >= WIDE_LAYOUT_MIN_WIDTH) return "wide";
  if (width > NARROW_LAYOUT_MAX_WIDTH) return "split";
  return "narrow";
}

/** 摘抄详情的返回目标：从全部摘抄、某本书详情，或心情/标签聚合进入。 */
export type ExcerptReturnTo = "book-detail" | "excerpts" | "explore";

export type TopTab = "books" | "excerpts" | "explore" | "stats";

/** 顶部横向导航当前高亮的 Tab（导入视图不新增一级 Tab，四个主 Tab 均不高亮）。 */
export function activeTopTab(mode: ZhaiZhaiViewMode, excerptReturnTo: ExcerptReturnTo): TopTab | null {
  if (mode === "books" || mode === "book-detail") return "books";
  if (mode === "excerpts") return "excerpts";
  if (mode === "explore") return "explore";
  if (mode === "stats") return "stats";
  if (mode === "import") return null;
  if (excerptReturnTo === "excerpts") return "excerpts";
  if (excerptReturnTo === "explore") return "explore";
  return "books";
}

/**
 * 欢迎起步卡显示判定：仅全库既无书籍也无摘抄且未处于搜索/筛选状态时显示。
 * 有筛选条件时继续走既有「没有匹配的书籍 + 重置筛选」空态。
 */
export function shouldShowWelcomeCard(
  booksCount: number,
  excerptsCount: number,
  hasBookFilter: boolean
): boolean {
  return booksCount === 0 && excerptsCount === 0 && !hasBookFilter;
}

/** 书架搜索 + 阅读状态筛选。 */
export function filterBooks(books: Book[], query: string, statusFilter: string): Book[] {
  const q = query.trim().toLowerCase();
  return books.filter((book) => {
    if (statusFilter !== "all" && book.status !== statusFilter) return false;
    if (!q) return true;
    return book.name.toLowerCase().includes(q)
      || book.author.join(" ").toLowerCase().includes(q)
      || (book.category ?? "").toLowerCase().includes(q)
      || (extractReadingYear(book.start) ?? "").toLowerCase().includes(q);
  });
}

/** 从 book.start 提取 4 位阅读年份（兼容 YYYY/MM/DD 与 YYYY-MM-DD）。 */
export function extractReadingYear(start?: string | null): string | null {
  if (!start) return null;
  const match = /^(\d{4})/.exec(String(start).trim());
  return match ? match[1] : null;
}

export const STAR_COUNT = 5;

export interface BookStarRating {
  hasScore: boolean;
  /** 限制在 0–5 的原始分值。 */
  raw: number;
  /** 按 0.5 步进后的有效星数。 */
  effective: number;
  /** 5 颗星各自的填充百分比（0 / 50 / 100，半星只涂左半边）。 */
  fills: number[];
  /** 展示用分值文本（如 4、3.5、3.8、4.8）。 */
  displayScore: string;
}

/**
 * 五星可视化评分：按 0.5 步进显示（Math.round(raw * 2) / 2）。
 * 整数部分满星，.5 星左半边填充（50%），右半边保留空底色。
 */
export function computeStarRatings(score: unknown): BookStarRating {
  if (score === undefined || score === null || score === "") {
    return { hasScore: false, raw: 0, effective: 0, fills: [0, 0, 0, 0, 0], displayScore: "" };
  }
  const numeric = Number(score);
  if (!Number.isFinite(numeric)) {
    return { hasScore: false, raw: 0, effective: 0, fills: [0, 0, 0, 0, 0], displayScore: "" };
  }
  const raw = Math.min(STAR_COUNT, Math.max(0, numeric));
  const effective = Math.round(raw * 2) / 2;
  const fills: number[] = [];
  for (let i = 0; i < STAR_COUNT; i += 1) {
    const diff = effective - i;
    const pct = diff >= 1 ? 100 : diff <= 0 ? 0 : Math.round(diff * 100);
    fills.push(pct);
  }
  const displayScore = Number.isInteger(raw) ? String(raw) : String(Number(raw.toFixed(1)));
  return { hasScore: true, raw, effective, fills, displayScore };
}

/** 在读书籍数量（书架统计卡）。 */
export function countReadingBooks(books: Book[]): number {
  return books.filter((book) => book.status === "在读").length;
}

export interface ExcerptFilterOptions {
  query: string;
  bookFilter: string;
  moodFilter: string;
}

/** 全部摘抄：搜索（原文 / 感悟 / 标签）+ 按书筛选 + 按心情筛选。 */
export function filterExcerpts(excerpts: Excerpt[], options: ExcerptFilterOptions): Excerpt[] {
  const q = options.query.trim().toLowerCase();
  return excerpts.filter((excerpt) => {
    if (options.bookFilter !== "all" && excerpt.bookKey !== options.bookFilter) return false;
    if (options.moodFilter !== "all" && (excerpt.mood ?? "") !== options.moodFilter) return false;
    if (!q) return true;
    return (excerpt.quote ?? "").toLowerCase().includes(q)
      || (excerpt.insight ?? "").toLowerCase().includes(q)
      || (excerpt.tags ?? []).join(" ").toLowerCase().includes(q);
  });
}

/** 书籍详情内搜索摘抄（原文 / 感悟）。 */
export function filterBookExcerpts(excerpts: Excerpt[], query: string): Excerpt[] {
  const q = query.trim().toLowerCase();
  if (!q) return excerpts.slice();
  return excerpts.filter((excerpt) =>
    (excerpt.quote ?? "").toLowerCase().includes(q)
    || (excerpt.insight ?? "").toLowerCase().includes(q)
  );
}

/** 章节为 0 视为未填，不显示「第0章」。 */
export function excerptPlaceLabel(excerpt: Pick<Excerpt, "chapter" | "page">): string {
  const chapter =
    excerpt.chapter !== undefined && excerpt.chapter !== null && excerpt.chapter !== 0
      ? `第${excerpt.chapter}章`
      : "";
  const page = excerpt.page !== undefined && excerpt.page !== null ? `第${excerpt.page}页` : "";
  return [chapter, page].filter(Boolean).join("，");
}

/** 全部摘抄宽屏 Master-Detail：保留当前选中项，缺失时回落到第一张。 */
export function resolveActiveExcerpt<T extends { path: string }>(
  excerpts: T[],
  selectedPath: string | null
): T | null {
  if (excerpts.length === 0) return null;
  return excerpts.find((excerpt) => excerpt.path === selectedPath) ?? excerpts[0];
}

export interface ExcerptNavigation<T> {
  index: number;
  total: number;
  prev: T | null;
  next: T | null;
}

/** 摘抄详情「上一张 / 下一张」导航（在同书或全部摘抄范围内）。 */
export function buildExcerptNavigation<T extends { path: string }>(
  siblings: T[],
  currentPath: string | null
): ExcerptNavigation<T> {
  const index = currentPath === null ? -1 : siblings.findIndex((item) => item.path === currentPath);
  return {
    index,
    total: siblings.length,
    prev: index > 0 ? siblings[index - 1] : null,
    next: index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : null
  };
}

/** 删除确认弹窗中的摘抄摘要：压缩空白后最多保留 maxLength 个字符。 */
export function summarizeExcerptQuote(quote: string | null | undefined, maxLength = 78): string {
  const clean = String(quote ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "（无摘抄正文）";
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength)}…`;
}

/** 删除确认弹窗里「同时包含」的关联内容提示（按实际内容显示）。 */
export function collectExcerptAttachments(
  excerpt: Pick<Excerpt, "insight">,
  thinking: ThinkingCard | null | undefined,
  review: CoachReview | null | undefined
): string[] {
  const attachments: string[] = [];
  if ((excerpt.insight ?? "").trim()) attachments.push("个人感悟");
  if (hasThinkingContent(thinking)) attachments.push("思考卡片");
  if (review) attachments.push("教练点评");
  return attachments;
}

export interface ExcerptDeletionPlan {
  selectedPath: string | null;
  mode: ZhaiZhaiViewMode;
}

export interface ExcerptDeletionInput {
  mode: ZhaiZhaiViewMode;
  selectedPath: string | null;
  deletedPath: string;
  returnTo: ExcerptReturnTo;
  hasSourceBook: boolean;
  /** 全部摘抄按展示顺序的路径（删除前）。 */
  allPaths: string[];
  /** 全部摘抄当前筛选结果路径（删除前，Master-Detail 使用）。 */
  filteredPaths: string[];
  /** 同书摘抄路径（删除前，从书籍详情进入摘抄详情时使用）。 */
  bookPaths: string[];
}

/**
 * 删除摘抄后的视图状态：若当前正在查看被删卡片，切到相邻卡片；没有相邻卡片时
 * 独立详情退回全部摘抄或书籍详情，Master-Detail 回到空态。
 * 若被删的不是当前选中卡片，保持当前选中项与模式不变。
 */
export function planExcerptDeletion(input: ExcerptDeletionInput): ExcerptDeletionPlan {
  const { mode, selectedPath, deletedPath } = input;
  if (mode === "excerpt-detail" && selectedPath === deletedPath) {
    const withinExplore = input.returnTo === "explore";
    const withinBook = input.returnTo === "book-detail" && input.hasSourceBook;
    const siblings = withinExplore
      ? input.filteredPaths
      : withinBook
        ? input.bookPaths
        : input.allPaths;
    const adjacent = adjacentAfterDelete(siblings, deletedPath);
    if (adjacent !== null) return { selectedPath: adjacent, mode };
    return {
      selectedPath: null,
      mode: withinExplore ? "explore" : withinBook ? "book-detail" : "excerpts"
    };
  }
  if ((mode === "excerpts" || mode === "explore") && selectedPath === deletedPath) {
    return { selectedPath: adjacentAfterDelete(input.filteredPaths, deletedPath), mode };
  }
  if (selectedPath === deletedPath) {
    return { selectedPath: null, mode };
  }
  return { selectedPath, mode };
}

function adjacentAfterDelete(paths: string[], deletedPath: string): string | null {
  const index = paths.indexOf(deletedPath);
  if (index === -1) return null;
  return paths[index + 1] ?? paths[index - 1] ?? null;
}

/** 全部摘抄的心情筛选选项：设置项优先，再补上数据中出现过的自定义心情。 */
export function collectMoodOptions(configured: readonly string[], excerpts: readonly Pick<Excerpt, "mood">[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const mood of configured) {
    const value = mood.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  for (const excerpt of excerpts) {
    const value = (excerpt.mood ?? "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * 校正全部摘抄页的心情筛选：当所选自定义心情已无任何摘抄（例如刚被清空）时回退为全部，
 * 必须在计算筛选结果与渲染前调用，避免下拉显示「全部心情」但本轮仍按旧条件显示 0 条。
 */
export function resolveExcerptMoodFilter(
  currentFilter: string,
  configuredMoods: readonly string[],
  excerpts: readonly Pick<Excerpt, "mood">[]
): string {
  if (!currentFilter || currentFilter === "all") return "all";
  return collectMoodOptions(configuredMoods, excerpts).includes(currentFilter) ? currentFilter : "all";
}

/** 思考卡片是否填写过任意字段（用于卡片指示与空态判断）。 */
export function hasThinkingContent(card: Pick<ThinkingCard, "topic" | "initial" | "kid" | "gap" | "analogy" | "final"> | null | undefined): boolean {
  if (!card) return false;
  return Boolean(
    card.topic.trim()
    || card.initial.trim()
    || card.kid.trim()
    || card.gap.trim()
    || card.analogy.trim()
    || card.final.trim()
  );
}

/** 思考卡片是否实质为空（六步去首尾空白后的总字符数 < 10，用于空白卡起点问题兜底）。 */
export function isThinkingCardEffectivelyBlank(
  card: Pick<ThinkingCard, "topic" | "initial" | "kid" | "gap" | "analogy" | "final"> | null | undefined
): boolean {
  if (!card) return true;
  const total = card.topic.trim().length
    + card.initial.trim().length
    + card.kid.trim().length
    + card.gap.trim().length
    + card.analogy.trim().length
    + card.final.trim().length;
  return total < 10;
}

/** 无封面时按书名 / bookKey 稳定选取一张绿系书封渐变。 */
export function coverPaletteIndex(seed: string, paletteCount: number): number {
  if (paletteCount <= 0) return 0;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash % paletteCount;
}

/* =====================================================================
   主工作区 leaf 迁移（升级自旧侧栏版本时清理遗留 leaf）
   ===================================================================== */

export interface WorkspaceLeafLike {
  getRoot(): unknown;
}

/** 仅主工作区（rootSplit）中的 leaf 视为可复用；左右侧栏、弹出窗口等均不是。 */
export function isMainAreaLeaf(leaf: WorkspaceLeafLike, rootSplit: unknown): boolean {
  if (rootSplit === null || rootSplit === undefined) return false;
  try {
    return leaf.getRoot() === rootSplit;
  } catch {
    return false;
  }
}

export interface ZhaiZhaiLeafClassification<T> {
  /** 第一枚挂在中间主工作区的 leaf（单例复用目标）。 */
  reusable: T | null;
  /** 左右侧栏 / 非 rootSplit 的旧 leaf，以及多余的主区重复 leaf，需要 detach。 */
  stale: T[];
}

/**
 * 将 ZHAIZHAI_VIEW_TYPE 的 leaf 分为「可复用主区 leaf」与「待清理 leaf」。
 * 升级用户恢复旧布局后，旧侧栏 leaf 会被归入 stale，避免 activateView 误复用。
 */
export function classifyZhaiZhaiLeaves<T extends WorkspaceLeafLike>(
  leaves: T[],
  rootSplit: unknown
): ZhaiZhaiLeafClassification<T> {
  const main: T[] = [];
  const stale: T[] = [];
  for (const leaf of leaves) {
    if (isMainAreaLeaf(leaf, rootSplit)) {
      main.push(leaf);
    } else {
      stale.push(leaf);
    }
  }
  const reusable = main.length > 0 ? main[0] : null;
  return { reusable, stale: [...stale, ...main.slice(1)] };
}

/* =====================================================================
   摘抄正文（思考卡 + 教练点评）加载状态与 mtime 缓存
   ===================================================================== */

export type NotesLoadStatus = "loading" | "loaded" | "error";

export interface ExcerptNotesLoadStateLike {
  status: NotesLoadStatus;
  mtime: number | null;
}

/** 从 TFile.stat 读取 mtime（毫秒 / 秒统一按数字原样比较）。 */
export function readFileMtime(file: { stat?: { mtime?: number } } | null | undefined): number | null {
  const mtime = file?.stat?.mtime;
  return typeof mtime === "number" && Number.isFinite(mtime) ? mtime : null;
}

/** 缓存是否与磁盘当前 mtime 一致（任一方未知都视为不可复用）。 */
export function isExcerptNotesCacheFresh(cachedMtime: number | null, currentMtime: number | null): boolean {
  return cachedMtime !== null && currentMtime !== null && cachedMtime === currentMtime;
}

/**
 * 是否存在未保存本地草稿与磁盘更新冲突：
 * 有草稿且无法证明磁盘未变（mtime 未知或不一致）时视为冲突。
 */
export function hasExcerptDraftConflict(
  hasUnsavedDraft: boolean,
  cachedMtime: number | null,
  currentMtime: number | null
): boolean {
  if (!hasUnsavedDraft) return false;
  return !isExcerptNotesCacheFresh(cachedMtime, currentMtime);
}

/** 缓存存在、mtime 一致且无未保存草稿冲突时才允许直接复用。 */
export function canReuseExcerptNotesCache(
  cachedMtime: number | null,
  currentMtime: number | null,
  hasUnsavedDraft = false
): boolean {
  return isExcerptNotesCacheFresh(cachedMtime, currentMtime)
    && !hasExcerptDraftConflict(hasUnsavedDraft, cachedMtime, currentMtime);
}

export type ExcerptNotesDecision = "reuse" | "load" | "wait" | "error";

/**
 * 根据当前缓存状态与磁盘 mtime 决定是否重新读取摘抄正文：
 * - 无缓存 / 已加载但 mtime 不一致（或存在草稿冲突）→ load
 * - 正在加载 → wait（避免并发重复读取）
 * - 读取失败 → error（只有显式 retry 才重新读取）
 * - 已加载、mtime 一致且无冲突 → reuse
 */
export function decideExcerptNotesLoad(
  state: ExcerptNotesLoadStateLike | undefined,
  currentMtime: number | null,
  options: { retry?: boolean; hasUnsavedDraft?: boolean } = {}
): ExcerptNotesDecision {
  if (!state) return "load";
  if (state.status === "loading") return "wait";
  if (state.status === "error") return options.retry ? "load" : "error";
  if (canReuseExcerptNotesCache(state.mtime, currentMtime, options.hasUnsavedDraft ?? false)) {
    return "reuse";
  }
  return "load";
}

/** 只有 loaded 状态才允许编辑保存思考卡或发起 AI 教练点评。 */
export function isExcerptNotesReady(status: NotesLoadStatus | undefined): boolean {
  return status === "loaded";
}

export interface ViewedExcerptContext {
  mode: ZhaiZhaiViewMode;
  selectedExcerptPath: string | null;
  pendingExcerptPath?: string | null;
  /** 聚合视图是否停留在总览（总览不展示摘抄正文细节）。 */
  exploreOverview?: boolean;
}

/** 当前界面正在展示正文（思考卡 / 教练点评）的摘抄路径：独立详情、Master-Detail 选中项或聚合钻取选中项。 */
export function resolveViewedExcerptPath(context: ViewedExcerptContext): string | null {
  if (context.mode === "excerpt-detail") {
    return context.selectedExcerptPath ?? context.pendingExcerptPath ?? null;
  }
  if (context.mode === "excerpts") return context.selectedExcerptPath;
  if (context.mode === "explore" && !context.exploreOverview) return context.selectedExcerptPath;
  return null;
}

export type NotesScanRefreshTarget = "stats" | "current" | "none";

export interface NotesScanRefreshInput {
  mode: ZhaiZhaiViewMode;
  /** 当前正在查看正文的摘抄路径（由 resolveViewedExcerptPath 计算；未查看摘抄时为 null）。 */
  viewingPath: string | null;
  /** 本次落地（成功写入缓存或进入 error）的正文路径。 */
  landedPath: string;
  /** 该路径的正文是否真正落地（被更新请求取代的过期任务不算落地）。 */
  landed: boolean;
  /** 是否全部扫描任务均已结束（队列与在途任务均为空）。 */
  scanFinished: boolean;
}

/**
 * 统计页异步正文扫描每次任务落地后的刷新判定：
 * - stats 模式：仅扫描全部结束时刷新统计页（加载中只更新进度占位）；
 * - 摘抄相关视图（独立详情 / 全部摘抄 Master-Detail / 聚合钻取）：当前正在查看的摘抄一落地立即刷新；
 * - 扫描全部结束时，即使最后完成的是其他摘抄，也刷新一次当前视图，避免界面卡在 loading；
 * - 其他视图不刷新，避免无关渲染。
 */
export function decideNotesScanRefresh(input: NotesScanRefreshInput): NotesScanRefreshTarget {
  if (input.mode === "stats") return input.scanFinished ? "stats" : "none";
  const viewsExcerptMode =
    input.mode === "excerpt-detail" || input.mode === "excerpts" || input.mode === "explore";
  if (!viewsExcerptMode) return "none";
  if (input.landed && input.viewingPath !== null && input.viewingPath === input.landedPath) {
    return "current";
  }
  if (input.scanFinished) return "current";
  return "none";
}

/** 同一目标路径正在点评中或正文尚未加载完成时，禁止重复/提前发起 AI 点评。 */
export function canStartCoachReview(
  targetPath: string,
  inFlightPaths: ReadonlySet<string>,
  notesStatus: NotesLoadStatus | undefined
): boolean {
  if (!targetPath.trim()) return false;
  if (!isExcerptNotesReady(notesStatus)) return false;
  return !inFlightPaths.has(targetPath);
}

const THINKING_KEYS = ["topic", "initial", "kid", "gap", "analogy", "final"] as const;

/** 区分「未保存草稿」与「已保存」：编辑草稿与已加载的持久化思考卡是否有差异。 */
export function isThinkingDraftDirty(draft: ThinkingCard, saved: ThinkingCard): boolean {
  return THINKING_KEYS.some((key) => (draft[key] ?? "") !== (saved[key] ?? ""));
}
