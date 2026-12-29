import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import { BOOK_STATUS_OPTIONS } from "../constants";
import { ZHAIZHAI_VIEW_TYPE, type Book, type Excerpt, type ZhaiZhaiViewMode } from "../types";
import { iconButton, iconTextButton, inlineIconSpan, section, text } from "../utils/dom";
import { applyClassTokens } from "../utils/class-names";
import { renderInsightCompact, renderInsightRich } from "../utils/insight-markdown";
import { hasActiveTextSelection } from "../utils/text-selection";
import { getCurrentLocale, t, type TranslationKey, type TranslationVars } from "../i18n";
import { statusLabel, thinkingFieldActionLabel, thinkingFieldHint, thinkingFieldLabel } from "../i18n/labels";
import {
  collectExcerptEditMoodOptions,
  ExcerptEditSessionStore,
  getExcerptEditLegacyWarnings,
  reconcileExcerptEditPointers,
  validateExcerptEditSession,
  type ExcerptEditDraft,
  type ExcerptEditSession
} from "../utils/excerpt-edit";
import { EMPTY_THINKING_CARD, THINKING_FIELDS, type ThinkingCard } from "../utils/thinking-card";
import type { CoachReview } from "../utils/coach-review";
import { isAiConfigEnabled } from "../utils/ai-config";
import { redactSensitiveText } from "../services/ai/ai-transport";
import type { GuidanceItem, GuidanceStep, ThinkingGuidanceInput } from "../services/ai/thinking-ai";
import {
  activeTopTab,
  buildExcerptNavigation,
  canStartCoachReview,
  collectMoodOptions,
  computeStarRatings,
  countReadingBooks,
  coverPaletteIndex,
  decideExcerptNotesLoad,
  decideNotesScanRefresh,
  extractReadingYear,
  filterBookExcerpts,
  filterBooks,
  filterExcerpts,
  hasExcerptDraftConflict,
  hasThinkingContent,
  isExcerptNotesReady,
  isThinkingCardEffectivelyBlank,
  isThinkingDraftDirty,
  planExcerptDeletion,
  readFileMtime,
  resolveActiveExcerpt,
  resolveExcerptMoodFilter,
  resolveLayoutTier,
  resolveViewedExcerptPath,
  shouldShowWelcomeCard,
  WIDE_LAYOUT_MIN_WIDTH,
  type ExcerptDeletionPlan,
  type ExcerptReturnTo,
  type LayoutTier,
  type NotesLoadStatus,
  type TopTab
} from "../utils/view-logic";
import { normalizeTagLabels } from "../utils/tags";
import {
  lookupMoodPalette,
  moodPaletteStyleVars,
  type MoodPalettePair
} from "../utils/mood-colors";
import {
  addIntersectTag,
  aggregateMoods,
  aggregateTags,
  canAddIntersectTag,
  collectCoOccurringTags,
  collectExploreBookOptions,
  collectExploreMoodFilterOptions,
  collectExploreTagFilterOptions,
  computeTagOverview,
  exploreBaseExcerpts,
  exploreBreadcrumbLabel,
  exploreGroupName,
  exploreHighlightTags,
  exploreOverviewSelection,
  explorePrefill,
  exploreSelectionForMood,
  exploreSelectionForTag,
  exploreSelectionForUntagged,
  exploreSiblingExcerpts,
  filterExploreExcerpts,
  hasExploreSubFilters,
  moodBarPercent,
  removeIntersectTag,
  resolveMoodPaletteMap,
  sortTagStats,
  tagTier,
  MAX_INTERSECT_TAGS,
  MOOD_UNSET_KEY,
  TAG_COLLAPSE_LIMIT,
  TAG_UNSET_KEY,
  type ExploreDetailFilters,
  type ExploreDetailSort,
  type ExploreSelection,
  type ExploreTagSort,
  type ExploreView,
  type MoodStatItem,
  type TagStatItem
} from "../utils/explore-logic";
import {
  CATEGORY_TOP_LIMIT,
  collectHeatmapYearOptions,
  computeReadingStats,
  DEFAULT_STATS_HEATMAP_RANGE,
  DEFAULT_STATS_WEEKLY_RANGE,
  resolveToday,
  statsMonthLabel,
  STATUS_UNSET_KEY,
  type ReadingStatsResult,
  type StatsHeatmapRange,
  type StatsWeeklyRange,
  type WeeklyBucket
} from "../utils/stats-logic";
import { BookFormModal } from "./book-form-modal";
import { DeleteExcerptModal } from "./delete-excerpt-modal";
import { ExcerptFormModal } from "./excerpt-form-modal";
import { ImportWorkspace, type ImportReturnMode, type ImportWorkspaceTab } from "./import-view";
import { renderWelcomeCard } from "./welcome-card";

/** 把心情浅/深色配色写入 CSS 自定义属性（值均为已校验 hex，不含任意用户输入拼接）。 */
function applyMoodPalettePair(element: HTMLElement, palette: MoodPalettePair): void {
  const vars = moodPaletteStyleVars(palette);
  for (const [key, value] of Object.entries(vars)) {
    element.style.setProperty(key, value);
  }
}

function applyMoodPaletteFor(
  element: HTMLElement,
  mood: string | null | undefined,
  paletteMap: Readonly<Record<string, MoodPalettePair>> | null
): boolean {
  const palette = lookupMoodPalette(paletteMap, mood);
  if (!palette) return false;
  applyMoodPalettePair(element, palette);
  return true;
}

function applyMoodDotColors(element: HTMLElement, lightDot: string, darkDot: string): void {
  element.style.setProperty("--zz-mood-light-dot", lightDot);
  element.style.setProperty("--zz-mood-dark-dot", darkDot);
}

/** 章节 / 页码展示（本地化；章节 0 视为未填）。 */
function localizedPlaceLabel(excerpt: Pick<Excerpt, "chapter" | "page">): string {
  const chapter = excerpt.chapter !== undefined && excerpt.chapter !== null && excerpt.chapter !== 0
    ? t("common.placeChapter", { chapter: excerpt.chapter })
    : "";
  const page = excerpt.page !== undefined && excerpt.page !== null
    ? t("common.placePage", { page: excerpt.page })
    : "";
  return [chapter, page].filter(Boolean).join(t("common.inlineSeparator"));
}

/** 按数量选择单复数文案 key（zh 两侧相同，en 区分单复数）。 */
function countText(
  count: number,
  oneKey: TranslationKey,
  manyKey: TranslationKey,
  vars: TranslationVars = {}
): string {
  return t(count === 1 ? oneKey : manyKey, { count, ...vars });
}

function excerptCountText(count: number): string {
  return countText(count, "center.unit.excerptOne", "center.unit.excerptMany");
}

function cardCountText(count: number): string {
  return countText(count, "center.unit.cardOne", "center.unit.cardMany");
}

function acrossBooksText(count: number): string {
  return countText(count, "center.unit.acrossBooksOne", "center.unit.acrossBooksMany");
}

function bookCountText(count: number): string {
  return countText(count, "center.unit.bookOne", "center.unit.bookMany");
}

function bookShortCountText(count: number): string {
  return countText(count, "center.unit.bookShortOne", "center.unit.bookShortMany");
}

/** 书名列表：zh 直接连排《书名》，en 用逗号分隔“书名”。 */
function bookTitlesText(names: readonly string[]): string {
  const separator = getCurrentLocale() === "zh" ? "" : ", ";
  return names.map((name) => t("common.bookTitle", { name })).join(separator);
}

/** tooltip 中「 · 《书名》… 等 N 本」片段。 */
function booksHintText(names: readonly string[]): string {
  if (names.length === 0) return "";
  const shown = bookTitlesText(names.slice(0, 2));
  const more = names.length > 2 ? t("center.stats.moreBooks", { count: names.length }) : "";
  return ` · ${shown}${more}`;
}

/** 无封面 URL 时的书封渐变（绿系为主，与原型一致）。 */
const COVER_PALETTES = [
  "linear-gradient(155deg, #c79a2e, #8d6817)",
  "linear-gradient(155deg, #3f7c46, #26512c)",
  "linear-gradient(155deg, #4b7496, #2d4c66)",
  "linear-gradient(155deg, #b04646, #722727)",
  "linear-gradient(155deg, #4f7e75, #2c524b)",
  "linear-gradient(155deg, #77608a, #493857)",
  "linear-gradient(155deg, #9a6c48, #634127)",
  "linear-gradient(155deg, #5c7548, #374a29)"
];

/** 五星评分的星形路径（与原型 v4 一致）。 */
const STAR_PATH = "M12 2.2l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.1l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.2z";

type ThinkingFieldKey = keyof ThinkingCard;

const THINKING_FIELD_ICONS: Readonly<Record<ThinkingFieldKey, { field: string; panel: string }>> = {
  topic: { field: "bookmark", panel: "tag" },
  initial: { field: "book-open", panel: "lightbulb" },
  kid: { field: "smile", panel: "compass" },
  gap: { field: "help-circle", panel: "message-circle" },
  analogy: { field: "git-compare", panel: "sparkles" },
  final: { field: "circle-check", panel: "list-checks" }
};

interface FocusState {
  key: string;
  start: number | null;
  end: number | null;
}

interface StickyNoteState {
  angle: string;
  angleIcon: string;
  question: string;
  start?: string;
}

interface FieldGuidanceState {
  open: boolean;
  busy: boolean;
  requestId: number;
  error: string | null;
  topics: string[] | null;
  items: GuidanceItem[] | null;
  analogies: string[] | null;
  checks: string[] | null;
  checked: Record<number, boolean>;
}

interface StarterGuidanceState {
  open: boolean;
  busy: boolean;
  requestId: number;
  error: string | null;
  items: GuidanceItem[];
  index: number;
}

interface ThinkingGuidanceState {
  excerptPath: string | null;
  fields: Record<ThinkingFieldKey, FieldGuidanceState>;
  stickies: Partial<Record<ThinkingFieldKey, StickyNoteState>>;
  starter: StarterGuidanceState;
}

interface ThinkingFieldUi {
  key: ThinkingFieldKey;
  trigger: HTMLButtonElement | null;
  slot: HTMLElement;
  stickySlot: HTMLElement;
  textarea: HTMLTextAreaElement;
}

interface ThinkingCardUi {
  path: string;
  statusBadge: HTMLElement | null;
  starterSlot: HTMLElement | null;
  fields: Partial<Record<ThinkingFieldKey, ThinkingFieldUi>>;
}

function createEmptyFieldGuidanceState(): FieldGuidanceState {
  return {
    open: false,
    busy: false,
    requestId: 0,
    error: null,
    topics: null,
    items: null,
    analogies: null,
    checks: null,
    checked: {}
  };
}

function createEmptyThinkingGuidanceState(): ThinkingGuidanceState {
  return {
    excerptPath: null,
    fields: {
      topic: createEmptyFieldGuidanceState(),
      initial: createEmptyFieldGuidanceState(),
      kid: createEmptyFieldGuidanceState(),
      gap: createEmptyFieldGuidanceState(),
      analogy: createEmptyFieldGuidanceState(),
      final: createEmptyFieldGuidanceState()
    },
    stickies: {},
    starter: {
      open: false,
      busy: false,
      requestId: 0,
      error: null,
      items: [],
      index: 0
    }
  };
}

interface ExcerptNotesLoadEntry {
  status: NotesLoadStatus;
  mtime: number | null;
  requestId: number;
  error?: string;
}

interface ExcerptNotesData {
  thinking: ThinkingCard;
  review: CoachReview | null;
}

interface StatsNotesTask {
  path: string;
  file: Excerpt["file"];
  mtime: number | null;
  requestId: number;
}

interface StatsNotesReadiness {
  notesByPath: Map<string, ExcerptNotesData>;
  pendingCount: number;
  errorCount: number;
  loadedCount: number;
}

/** 统计页异步读取摘抄正文的受控并发数（不阻塞首屏图表）。 */
const STATS_NOTES_CONCURRENCY = 4;

/**
 * 拾墨中间主工作区视图（单标签页，无内部左侧栏）：
 * 顶部横向导航 + 书架 / 书籍详情 / 全部摘抄（宽屏 Master-Detail）/ 摘抄详情。
 * 所有浏览、编辑与导航都在拾墨工作台内完成，不跳转原 Markdown 笔记。
 */
export class ZhaiZhaiView extends ItemView {
  private static nextViewInstanceId = 0;
  private readonly viewInstanceId = ++ZhaiZhaiView.nextViewInstanceId;
  private mode: ZhaiZhaiViewMode = "books";
  private selectedBookKey: string | null = null;
  private selectedBookPath: string | null = null;
  private pendingBookPath: string | null = null;
  private selectedExcerptPath: string | null = null;
  private pendingExcerptPath: string | null = null;
  private excerptReturnTo: ExcerptReturnTo = "excerpts";

  private bookSearch = "";
  private bookStatusFilter = "all";
  private bookDetailExcerptSearch = "";
  private excerptSearch = "";
  private excerptBookFilter = "all";
  private excerptMoodFilter = "all";
  /** 本次渲染共用的统一心情配色映射（设置 moods + 数据遗留 moods 一次性解析）。 */
  private moodPaletteMap: Record<string, MoodPalettePair> | null = null;

  // P1 聚合浏览（心情与标签）状态
  private exploreView: ExploreView = "overview";
  private exploreMood: string | null = null;
  private exploreTags: string[] = [];
  private exploreUntagged = false;
  private exploreTagSearch = "";
  private exploreTagSort: ExploreTagSort = "count";
  private exploreTagsExpanded = false;
  private exploreIntersectOpen = false;
  private exploreDetailSearch = "";
  private exploreDetailBookFilter = "all";
  private exploreDetailCrossFilter = "all";
  private exploreDetailSort: ExploreDetailSort = "newest";
  private docClickHandler: ((event: MouseEvent) => void) | null = null;
  private docKeydownHandler: ((event: KeyboardEvent) => void) | null = null;

  // P2 读书统计状态
  private statsWeeklyRange: StatsWeeklyRange = DEFAULT_STATS_WEEKLY_RANGE;
  private statsHeatmapRange: StatsHeatmapRange = DEFAULT_STATS_HEATMAP_RANGE;
  private statsSelectedWeekKey: string | null = null;
  private statsCategoriesExpanded = false;
  /** 统计页摘抄正文扫描队列（复用 notesStates / notesData 的 mtime 缓存）。 */
  private statsNotesQueue: StatsNotesTask[] = [];
  private statsNotesInFlight = new Set<string>();
  private statsNotesScanRunning = false;
  private statsProgressState: { total: number; done: number } | null = null;

  /** 列表里展开「就地编辑摘抄」的摘抄路径。 */
  private inlineEditExcerptPath: string | null = null;
  /** 摘抄详情信息卡处于站内编辑态的摘抄路径（与列表卡共享按路径的编辑会话）。 */
  private detailEditExcerptPath: string | null = null;
  /** 正以编辑态展示思考卡片的摘抄路径。 */
  private editingThinkingPath: string | null = null;
  /** 思考面板未保存草稿（仅编辑态存在，保存/取消后清除）。 */
  private thinkingDrafts = new Map<string, ThinkingCard>();
  /** 摘抄正文（思考卡 + 教练点评）加载状态，按路径记录 loading / loaded / error 与 mtime。 */
  private notesStates = new Map<string, ExcerptNotesLoadEntry>();
  /** 已从磁盘读取的摘抄正文缓存（只有 loaded 状态才可被编辑与 AI 使用）。 */
  private notesData = new Map<string, ExcerptNotesData>();
  private notesLoadSeq = 0;
  /** 按摘抄路径共享的就地编辑 / 详情编辑会话（草稿 + 初始快照）。 */
  private excerptEditSessions = new ExcerptEditSessionStore();
  /** 异步读取实时快照打开编辑器的请求序号，用于丢弃过期打开请求。 */
  private editOpenSeq = 0;
  /** 思考卡片六步 AI 引导、便签贴与空白卡起点状态（仅编辑态临时保存，绝不写入笔记）。 */
  private guidance: ThinkingGuidanceState = createEmptyThinkingGuidanceState();
  private guidanceRequestSeq = 0;
  /** AI 教练点评按目标路径记录进行中请求与最近错误，支持切换摘抄后仍写回原目标。 */
  private reviewInFlight = new Map<string, number>();
  private reviewErrors = new Map<string, string>();
  private reviewRequestSeq = 0;
  private focusState: FocusState | null = null;
  private thinkingUi: ThinkingCardUi | null = null;
  private tooltipEl: HTMLElement | null = null;
  private tooltipTimer: number | null = null;
  private closed = false;
  private importReturnMode: ImportReturnMode = "books";
  private importWorkspace: ImportWorkspace;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: ZhaiZhaiPlugin
  ) {
    super(leaf);
    this.importWorkspace = new ImportWorkspace({
      plugin: this.plugin,
      requestRender: () => {
        if (!this.closed) this.render();
      },
      openBook: (bookKey, bookPath) => {
        this.openBook({ key: bookKey || undefined, path: bookPath });
      },
      returnTo: (mode) => {
        this.mode = mode;
        this.resetTransientState();
        this.render();
      }
    });
  }

  getViewType(): string {
    return ZHAIZHAI_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("center.app.name");
  }

  getIcon(): string {
    return "book-open";
  }

  async onOpen(): Promise<void> {
    this.closed = false;
    this.docClickHandler = (event: MouseEvent) => this.handleDocumentClick(event);
    this.docKeydownHandler = (event: KeyboardEvent) => this.handleDocumentKeydown(event);
    document.addEventListener("click", this.docClickHandler);
    document.addEventListener("keydown", this.docKeydownHandler);
    this.render();
  }

  async onClose(): Promise<void> {
    this.closed = true;
    this.importWorkspace.dispose();
    if (this.docClickHandler) document.removeEventListener("click", this.docClickHandler);
    if (this.docKeydownHandler) document.removeEventListener("keydown", this.docKeydownHandler);
    this.docClickHandler = null;
    this.docKeydownHandler = null;
    this.exploreIntersectOpen = false;
    this.hideTooltip();
    if (this.tooltipEl) {
      this.tooltipEl.remove();
      this.tooltipEl = null;
    }
    this.notesLoadSeq += 1;
    this.reviewRequestSeq += 1;
    this.notesStates.clear();
    this.notesData.clear();
    this.statsNotesQueue = [];
    this.statsNotesInFlight.clear();
    this.statsNotesScanRunning = false;
    this.statsProgressState = null;
    this.thinkingDrafts.clear();
    this.excerptEditSessions.clear();
    this.reviewInFlight.clear();
    this.reviewErrors.clear();
    this.detailEditExcerptPath = null;
    this.editingThinkingPath = null;
    this.inlineEditExcerptPath = null;
    this.focusState = null;
    this.thinkingUi = null;
    this.resetThinkingGuidanceState();
  }

  // ============ 对外导航 API（表单保存 / 命令调用） ============

  /** 拾墨工作台内当前正在查看的书（供「新建摘抄」命令预选）。 */
  getPreferredBookForNewExcerpt(): Book | null {
    if (this.mode === "explore") {
      if (this.exploreView !== "overview") {
        const active = resolveActiveExcerpt(this.currentExploreExcerpts(), this.selectedExcerptPath);
        if (active?.bookKey) {
          const book = this.plugin.books.getBookByKey(active.bookKey);
          if (book) return book;
        }
        if (this.exploreDetailBookFilter !== "all") {
          const book = this.plugin.books.getBookByKey(this.exploreDetailBookFilter);
          if (book) return book;
        }
      }
      return null;
    }
    if (this.mode === "book-detail") {
      return this.resolveSelectedBook();
    }
    if (this.mode === "excerpt-detail") {
      const excerpt = this.resolveSelectedExcerpt();
      if (excerpt?.bookKey) {
        const book = this.plugin.books.getBookByKey(excerpt.bookKey);
        if (book) return book;
      }
      if (this.selectedBookKey) {
        const book = this.plugin.books.getBookByKey(this.selectedBookKey);
        if (book) return book;
      }
    }
    return null;
  }

  /** 站内打开书籍详情（不打开原笔记）。 */
  openBook(target: { key?: string; path?: string }): void {
    const byPath = target.path ? this.plugin.books.getBookByPath(target.path) : null;
    this.pendingBookPath = target.path ?? null;
    this.selectedBookPath = byPath?.path ?? target.path ?? null;
    this.selectedBookKey = target.key ?? byPath?.bookKey ?? null;
    this.mode = "book-detail";
    this.resetTransientState();
    this.render();
  }

  /** 站内打开摘抄详情（不打开原笔记）。 */
  openExcerpt(path: string, options: { returnTo?: ExcerptReturnTo; bookKey?: string } = {}): void {
    this.selectedExcerptPath = path;
    this.pendingExcerptPath = path;
    this.excerptReturnTo = options.returnTo ?? "excerpts";
    if (options.bookKey) this.selectedBookKey = options.bookKey;
    this.mode = "excerpt-detail";
    this.resetTransientState();
    this.render();
  }

  /** 站内打开高亮导入视图（向导或账本管理）。 */
  openImport(view: ImportWorkspaceTab = "wizard"): void {
    if (this.mode !== "import") {
      this.importReturnMode = this.resolveImportReturnMode();
    }
    this.mode = "import";
    this.resetTransientState();
    this.importWorkspace.open(view, this.importReturnMode);
    this.render();
  }

  private resolveImportReturnMode(): ImportReturnMode {
    if (this.mode === "books" || this.mode === "excerpts" || this.mode === "explore" || this.mode === "stats") {
      return this.mode;
    }
    if (this.mode === "excerpt-detail") {
      if (this.excerptReturnTo === "explore") return "explore";
      if (this.excerptReturnTo === "excerpts") return "excerpts";
      return "books";
    }
    return "books";
  }

  /** vault modify / delete 时由插件调用：使该路径的摘抄正文缓存失效（保留未保存草稿）。 */
  invalidateExcerptCache(path: string): void {
    this.notesStates.delete(path);
    this.notesData.delete(path);
    this.reviewErrors.delete(path);
    if (this.statsNotesQueue.length > 0) {
      this.statsNotesQueue = this.statsNotesQueue.filter((task) => task.path !== path);
    }
  }

  /** vault rename 时由插件调用：迁移当前选中路径、缓存与编辑草稿的 key。 */
  handleVaultRename(oldPath: string, newPath: string): void {
    this.invalidateExcerptCache(oldPath);
    this.invalidateExcerptCache(newPath);
    if (this.statsNotesQueue.length > 0) {
      this.statsNotesQueue = this.statsNotesQueue.filter((task) => task.path !== oldPath);
    }
    if (this.selectedExcerptPath === oldPath) this.selectedExcerptPath = newPath;
    if (this.pendingExcerptPath === oldPath) this.pendingExcerptPath = newPath;
    if (this.editingThinkingPath === oldPath) this.editingThinkingPath = newPath;
    if (this.inlineEditExcerptPath === oldPath) this.inlineEditExcerptPath = newPath;
    if (this.detailEditExcerptPath === oldPath) this.detailEditExcerptPath = newPath;
    this.editOpenSeq += 1;
    this.excerptEditSessions.rename(oldPath, newPath);
    const thinkingDraft = this.thinkingDrafts.get(oldPath);
    if (thinkingDraft) {
      this.thinkingDrafts.delete(oldPath);
      this.thinkingDrafts.set(newPath, thinkingDraft);
    }
    if (this.guidance.excerptPath === oldPath) {
      this.guidance.excerptPath = newPath;
    }
    if (this.thinkingUi && this.thinkingUi.path === oldPath) {
      this.thinkingUi.path = newPath;
    }
  }

  private resetTransientState(): void {
    this.exploreIntersectOpen = false;
    this.statsProgressState = null;
    this.editOpenSeq += 1;
    if (this.inlineEditExcerptPath) this.excerptEditSessions.discard(this.inlineEditExcerptPath);
    if (this.detailEditExcerptPath) this.excerptEditSessions.discard(this.detailEditExcerptPath);
    this.inlineEditExcerptPath = null;
    this.detailEditExcerptPath = null;
    this.editingThinkingPath = null;
    this.resetThinkingGuidanceState();
  }

  // ============ 渲染入口 ============

  render(): void {
    this.moodPaletteMap = null;
    this.thinkingUi = null;
    if (this.editingThinkingPath !== this.guidance.excerptPath) {
      this.resetThinkingGuidanceState();
    } else {
      this.cancelInFlightThinkingGuidance();
    }
    const root = this.containerEl.children[1] as HTMLElement;
    this.captureFocus(root);
    this.hideTooltip();
    root.empty();
    root.addClass("zhaizhai-view");
    root.removeClass("zz-home-view");
    root.setAttribute("data-zz-mode", this.mode);

    const workspace = root.createDiv({ cls: "zz-workspace" });
    const topbar = workspace.createDiv({ cls: "zz-topbar" });
    this.renderTopbar(topbar);
    const stage = workspace.createDiv({ cls: "zz-stage" });
    stage.addEventListener("scroll", () => this.hideTooltip(), { passive: true });

    if (this.mode === "excerpt-detail") {
      const excerpt = this.resolveSelectedExcerpt();
      if (excerpt) {
        this.selectedBookKey = excerpt.bookKey ?? this.selectedBookKey;
        this.renderExcerptDetail(stage, excerpt);
        this.finishRender(root);
        return;
      }
      if (this.pendingExcerptPath) {
        this.renderPendingExcerpt(stage);
        this.finishRender(root);
        return;
      }
      this.mode = this.excerptReturnTo === "explore" ? "explore" : "books";
    }

    if (this.mode === "book-detail") {
      const book = this.resolveSelectedBook();
      if (book) {
        this.renderBookDetail(stage, book);
        this.finishRender(root);
        return;
      }
      if (!this.pendingBookPath) {
        this.mode = "books";
        this.selectedBookKey = null;
      }
      this.renderBookList(stage);
      this.finishRender(root);
      return;
    }

    if (this.mode === "excerpts") {
      stage.addClass("is-locked-scroll");
      this.renderAllExcerpts(stage);
      this.finishRender(root);
      return;
    }

    if (this.mode === "explore") {
      this.renderExplore(stage);
      this.finishRender(root);
      return;
    }

    if (this.mode === "stats") {
      this.renderStatsView(stage);
      this.finishRender(root);
      return;
    }

    if (this.mode === "import") {
      this.importWorkspace.render(stage);
      this.finishRender(root);
      return;
    }

    this.renderBookList(stage);
    this.finishRender(root);
  }

  private finishRender(root: HTMLElement): void {
    this.bindTooltips(root);
    this.restoreFocus(root);
  }

  private resolveSelectedBook(): Book | null {
    if (this.selectedBookKey) {
      const book = this.plugin.books.getBookByKey(this.selectedBookKey);
      if (book) {
        this.selectedBookPath = book.path;
        return book;
      }
    }
    const path = this.selectedBookPath ?? this.pendingBookPath;
    if (path) {
      const book = this.plugin.books.getBookByPath(path);
      if (book) {
        this.selectedBookKey = book.bookKey || null;
        this.selectedBookPath = book.path;
        this.pendingBookPath = null;
        return book;
      }
    }
    return null;
  }

  private resolveSelectedExcerpt(): Excerpt | null {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const path = this.selectedExcerptPath ?? this.pendingExcerptPath;
    if (!path) return excerpts[0] ?? null;
    const found = excerpts.find((excerpt) => excerpt.path === path);
    if (found) {
      this.selectedExcerptPath = found.path;
      this.pendingExcerptPath = null;
      return found;
    }
    if (this.pendingExcerptPath) return null;
    return excerpts[0] ?? null;
  }

  private renderPendingExcerpt(stage: HTMLElement): void {
    const container = stage.createDiv({ cls: "zz-container" });
    const empty = container.createDiv({ cls: "zz-empty-state" });
    text(empty, t("center.pending.loadingExcerpt"), "zz-muted");
  }

  // ============ 顶部横向导航栏 ============

  private renderTopbar(topbar: HTMLElement): void {
    const books = this.plugin.books.listBooks();
    const excerpts = this.plugin.excerpts.listExcerpts();
    const activeTab = activeTopTab(this.mode, this.excerptReturnTo);

    const left = topbar.createDiv({ cls: "zz-topbar-left" });
    const brand = left.createEl("button", {
      cls: "zz-brand",
      attr: { title: t("center.nav.backToShelf"), type: "button", "aria-label": t("center.nav.backToShelf") }
    });
    const logo = brand.createSpan({ cls: "zz-brand-logo" });
    setIcon(logo, "book-open");
    const brandText = brand.createSpan({ cls: "zz-brand-text" });
    brandText.createSpan({ cls: "zz-brand-title", text: t("center.app.name") });
    brandText.createSpan({ cls: "zz-brand-sub", text: t("center.brand.subtitle") });
    brand.addEventListener("click", () => this.goBooks());

    const nav = left.createEl("nav", { cls: "zz-nav-tabs", attr: { "aria-label": t("center.nav.aria") } });
    this.renderNavTab(nav, "books", t("center.nav.books"), "library", books.length, activeTab === "books", () => this.goBooks());
    this.renderNavTab(nav, "excerpts", t("center.nav.excerpts"), "quote", excerpts.length, activeTab === "excerpts", () => this.goExcerpts());
    this.renderNavTab(
      nav,
      "explore",
      t("center.nav.explore"),
      "tags",
      null,
      activeTab === "explore",
      () => this.goExploreTab()
    );
    this.renderNavTab(
      nav,
      "stats",
      t("center.nav.stats"),
      "bar-chart",
      null,
      activeTab === "stats",
      () => this.goStatsTab()
    );

    const actions = topbar.createDiv({ cls: "zz-topbar-actions" });
    const importButton = iconTextButton(actions, t("center.topbar.import"), "download", () => this.openImport("wizard"), {
      className: "zz-btn-import"
    });
    importButton.title = t("center.topbar.importTitle");
    importButton.setAttribute("aria-label", t("center.topbar.importTitle"));
    if (this.mode === "import") importButton.addClass("is-active");
    if (books.length === 0) {
      iconTextButton(actions, t("center.topbar.newBook"), "plus", () => new BookFormModal(this.plugin).open(), {
        primary: true,
        className: "zz-topbar-new-book"
      });
    } else {
      iconTextButton(actions, t("center.topbar.newBook"), "plus", () => new BookFormModal(this.plugin).open(), {
        className: "zz-topbar-new-book"
      });
      iconTextButton(actions, t("center.topbar.newExcerpt"), "plus", () => {
        this.openNewExcerptModal();
      }, { primary: true, className: "zz-topbar-new-excerpt" });
    }
    const settingsButton = iconButton(actions, t("center.topbar.openSettings"), "settings", () => {
      void this.plugin.openSettings();
    });
    settingsButton.addClass("zz-topbar-settings-btn");
  }

  private renderNavTab(
    parent: HTMLElement,
    tab: TopTab,
    label: string,
    icon: string,
    count: number | null,
    active: boolean,
    onClick: () => void
  ): void {
    const btn = parent.createEl("button", {
      cls: `zz-nav-tab${active ? " is-active" : ""}`,
      attr: { "data-nav": tab, "aria-current": active ? "page" : "false" }
    });
    const iconEl = btn.createSpan({ cls: "zz-nav-icon" });
    setIcon(iconEl, icon);
    btn.createSpan({ text: label });
    if (count !== null) btn.createSpan({ text: String(count), cls: "zz-nav-count" });
    btn.addEventListener("click", onClick);
  }

  private goBooks(): void {
    this.mode = "books";
    this.selectedBookKey = null;
    this.selectedBookPath = null;
    this.pendingBookPath = null;
    this.resetTransientState();
    this.render();
  }

  private goExcerpts(): void {
    this.mode = "excerpts";
    this.resetTransientState();
    this.render();
  }

  /** 顶部第 3 个一级 Tab：进入 / 回到聚合总览；钻取态再点一次同样回总览。 */
  private goExploreTab(): void {
    this.mode = "explore";
    this.exploreView = "overview";
    this.exploreIntersectOpen = false;
    this.prepareExploreNavigation();
    this.render();
  }

  /** 顶部第 4 个一级 Tab：读书统计（纯前端派生，零 schema 变更）。 */
  private goStatsTab(): void {
    this.mode = "stats";
    this.resetTransientState();
    this.render();
  }

  /** 聚合内新建摘抄：预填当前浏览的心情或标签，保存后返回聚合钻取态。 */
  private openNewExcerptModal(): void {
    if (this.mode === "explore") {
      const prefill = this.exploreView === "overview"
        ? { mood: "", tags: [] }
        : explorePrefill(this.exploreSelection());
      new ExcerptFormModal(this.plugin, this.getPreferredBookForNewExcerpt(), {
        mood: prefill.mood,
        tags: prefill.tags,
        returnTo: "explore"
      }).open();
      return;
    }
    new ExcerptFormModal(this.plugin, this.getPreferredBookForNewExcerpt()).open();
  }

  // ============ 视图一：书架 ============

  private renderBookList(stage: HTMLElement): void {
    const books = this.plugin.books.listBooks();
    const excerpts = this.plugin.excerpts.listExcerpts();
    const hasBookFilter = this.bookSearch.trim() !== "" || this.bookStatusFilter !== "all";
    if (shouldShowWelcomeCard(books.length, excerpts.length, hasBookFilter)) {
      const container = stage.createDiv({ cls: "zz-container zz-welcome-container" });
      renderWelcomeCard(container, {
        booksFolder: this.plugin.settings.booksFolder,
        excerptsFolder: this.plugin.settings.excerptsFolder,
        onImport: () => this.openImport("wizard"),
        onNewBook: () => new BookFormModal(this.plugin).open(),
        onOpenSettings: () => {
          void this.plugin.openSettings("booksFolder");
        }
      });
      return;
    }
    const filtered = filterBooks(books, this.bookSearch, this.bookStatusFilter);

    const container = stage.createDiv({ cls: "zz-container" });

    const topRow = container.createDiv({ cls: "zz-home-top-row" });
    const statsCard = topRow.createDiv({ cls: "zz-stats-card", attr: { "aria-label": t("center.books.statsAria") } });
    this.renderStat(statsCard, "library", t("center.books.statBooks"), String(books.length));
    this.renderStat(statsCard, "book-open", t("status.reading"), String(countReadingBooks(books)));
    this.renderStat(statsCard, "quote", t("center.books.statExcerpts"), String(excerpts.length));

    const filterBar = topRow.createDiv({ cls: "zz-filter-bar" });
    this.renderSearchInput(
      filterBar,
      "book-search",
      t("center.books.searchPlaceholder"),
      this.bookSearch,
      (value) => {
        this.bookSearch = value;
        this.render();
      }
    );

    const panel = container.createDiv({ cls: "zz-library-panel" });
    const header = panel.createDiv({ cls: "zz-library-header" });
    const title = header.createDiv({ cls: "zz-library-title" });
    const titleIcon = title.createSpan();
    setIcon(titleIcon, "library");
    title.createSpan({ text: t("center.books.title", { count: filtered.length }) });

    const pills = header.createDiv({ cls: "zz-status-pills", attr: { role: "group", "aria-label": t("center.books.statusFilterAria") } });
    const statuses = ["all", ...BOOK_STATUS_OPTIONS];
    for (const status of statuses) {
      const chip = pills.createEl("button", {
        cls: `zz-chip-btn${this.bookStatusFilter === status ? " is-active" : ""}`,
        text: status === "all" ? t("center.books.statusAll") : statusLabel(status),
        attr: { "data-status-filter": status }
      });
      chip.addEventListener("click", () => {
        this.bookStatusFilter = status;
        this.render();
      });
    }

    if (filtered.length === 0) {
      const empty = panel.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({
        text: hasBookFilter
          ? t("center.books.emptyFiltered")
          : t("center.books.empty")
      });
      if (hasBookFilter) {
        const reset = empty.createEl("button", { cls: "zz-btn zz-btn-sm", text: t("center.common.resetFilters") });
        reset.addEventListener("click", () => {
          this.bookSearch = "";
          this.bookStatusFilter = "all";
          this.render();
        });
      }
      return;
    }

    const grid = panel.createDiv({ cls: "zz-book-grid" });
    for (const book of filtered) {
      this.renderBookCard(grid, book);
    }
  }

  private renderStat(parent: HTMLElement, icon: string, label: string, value: string): void {
    const item = parent.createDiv({ cls: "zz-stat" });
    const head = item.createDiv({ cls: "zz-stat-head" });
    const iconEl = head.createSpan();
    setIcon(iconEl, icon);
    head.createSpan({ text: label });
    item.createDiv({ text: value, cls: "zz-stat-value" });
  }

  /**
   * 卡片点击绑定：正文复制通过拖选；仅存在非空活动选区时忽略松手后的 click。
   * 无选区时单击正文 / 空白 / 控件立即按原交互打开，卡片内双击同样会打开详情。
   */
  private bindCardClick(card: HTMLElement, action: () => void): void {
    card.addEventListener("click", () => {
      if (hasActiveTextSelection()) return;
      action();
    });
  }

  private renderBookCard(parent: HTMLElement, book: Book): void {
    const card = parent.createEl("article", { cls: "zz-book-card" });
    this.bindCardClick(card, () => {
      this.selectedBookKey = book.bookKey || null;
      this.selectedBookPath = book.path;
      this.pendingBookPath = null;
      this.bookDetailExcerptSearch = "";
      this.mode = "book-detail";
      this.resetTransientState();
      this.render();
    });

    this.renderCoverThumb(card, book, false);
    const mid = card.createDiv({ cls: "zz-book-mid" });
    const topLine = mid.createDiv({ cls: "zz-book-top-line" });
    const nameEl = topLine.createDiv({ cls: "zz-book-name", text: book.name });
    this.applyTooltip(nameEl, book.name, book.name.length >= 11 ? "always" : "truncated");
    this.renderStatusPill(topLine, book.status);

    const authorText = book.author.join(t("common.listSeparator")) || "—";
    const authorEl = mid.createDiv({ cls: "zz-book-author", text: authorText });
    this.applyTooltip(authorEl, authorText, "truncated");

    const year = extractReadingYear(book.start);
    if (book.category || year) {
      const metaTags = mid.createDiv({ cls: "zz-book-meta-tags" });
      if (book.category) {
        metaTags.createSpan({ cls: "zz-cat-badge", text: book.category });
      }
      if (year) {
        const yearBadge = metaTags.createSpan({
          cls: "zz-year-badge",
          attr: { title: t("center.books.readingSince", { date: book.start ?? "" }) }
        });
        const yearIcon = yearBadge.createSpan();
        setIcon(yearIcon, "calendar");
        yearBadge.createSpan({ text: year });
      }
    }

    const bottom = mid.createDiv({ cls: "zz-book-bottom-line" });
    this.renderBookRating(bottom, book.score);
    bottom.createSpan({
      cls: "zz-excerpt-count",
      text: countText(book.excerptCount, "center.books.excerptCountOne", "center.books.excerptCountMany")
    });
  }

  private renderStatusPill(parent: HTMLElement, status: string | undefined): void {
    const trimmed = (status ?? "").trim();
    if (!trimmed) {
      parent.createSpan({
        cls: "zz-pill zz-status-empty",
        text: t("center.books.statusUnset"),
        attr: { title: t("center.books.statusUnsetHint") }
      });
      return;
    }
    parent.createSpan({ cls: `zz-pill zz-status-${trimmed}`, text: statusLabel(trimmed) });
  }

  /** 5 颗星可视化评分（0.5 步进；半星左半边填充，右半边空底）。 */
  private renderBookRating(
    parent: HTMLElement,
    score: unknown,
    options: { large?: boolean; showDenom?: boolean } = {}
  ): void {
    const rating = computeStarRatings(score);
    if (!rating.hasScore) {
      parent.createSpan({ cls: "zz-rating-empty", text: t("center.books.ratingEmpty") });
      return;
    }
    const wrap = parent.createSpan({
      cls: `zz-rating${options.large ? " is-lg" : ""}`,
      attr: {
        title: t("center.books.ratingTitle", { score: rating.displayScore, effective: rating.effective }),
        "aria-label": t("center.books.ratingAria", { score: rating.displayScore })
      }
    });
    const stars = wrap.createSpan({ cls: "zz-rating-stars" });
    for (const pct of rating.fills) {
      const slot = stars.createSpan({ cls: "zz-star-slot" });
      this.createStarSvg(slot, "zz-star-bg");
      if (pct > 0) {
        const fill = slot.createSpan({ cls: "zz-star-fill" });
        fill.style.width = `${pct}%`;
        this.createStarSvg(fill, "zz-star-fg");
      }
    }
    wrap.createSpan({
      cls: "zz-rating-num",
      text: `${rating.displayScore}${options.showDenom ? " / 5" : ""}`
    });
  }

  private createStarSvg(parent: HTMLElement, className: string): void {
    const svg = parent.createSvg("svg", {
      attr: {
        viewBox: "0 0 24 24",
        fill: "currentColor",
        stroke: "currentColor",
        "stroke-width": "1.4",
        "stroke-linejoin": "round"
      }
    });
    applyClassTokens(svg, className);
    svg.createSvg("path", { attr: { d: STAR_PATH } });
  }

  private renderCoverThumb(parent: HTMLElement, book: Book, large: boolean): void {
    const thumb = parent.createDiv({ cls: `zz-book-thumb${large ? " is-large" : ""}` });
    thumb.style.background = COVER_PALETTES[coverPaletteIndex(book.bookKey || book.name, COVER_PALETTES.length)];
    thumb.createDiv({ cls: "zz-cover-title", text: book.name });
    thumb.createDiv({ cls: "zz-cover-author", text: book.author.join(" · ") || "—" });
    if (book.cover) {
      const img = thumb.createEl("img", { cls: "zz-book-cover-img" });
      img.src = book.cover;
      img.alt = book.name;
      img.addEventListener("error", () => img.remove());
    }
  }

  // ============ 视图二：书籍详情 ============

  private renderBookDetail(stage: HTMLElement, book: Book): void {
    const allBookExcerpts = this.plugin.excerpts.listExcerptsForBookRecord(book);
    const filtered = filterBookExcerpts(allBookExcerpts, this.bookDetailExcerptSearch);
    this.reconcileExcerptEditState({
      activeDetailPath: null,
      visiblePaths: filtered.map((excerpt) => excerpt.path)
    });

    const container = stage.createDiv({ cls: "zz-container" });

    const subbar = container.createDiv({ cls: "zz-subbar" });
    const breadcrumb = subbar.createDiv({ cls: "zz-breadcrumb" });
    this.renderCrumbLink(breadcrumb, t("center.nav.books"), "arrow-left", () => this.goBooks());
    breadcrumb.createSpan({ cls: "zz-crumb-sep", text: "/" });
    const current = breadcrumb.createSpan({ cls: "zz-crumb-current", text: book.name });
    this.applyTooltip(current, book.name, "truncated");
    this.renderStatusPill(breadcrumb, book.status);

    const actions = subbar.createDiv({ cls: "zz-subbar-actions" });
    this.renderStorageBadge(actions, book.path, t("center.bookDetail.storageBadge"));
    iconTextButton(actions, t("bookForm.title.edit"), "pencil", () => new BookFormModal(this.plugin, book).open(), { small: true });
    iconTextButton(actions, t("center.topbar.newExcerpt"), "plus", () => new ExcerptFormModal(this.plugin, book).open(), { primary: true, small: true });

    const layout = container.createDiv({ cls: "zz-book-detail-layout" });
    const infoCard = layout.createEl("aside", { cls: "zz-book-info-card" });
    this.renderBookInfoCard(infoCard, book);

    const pane = layout.createDiv({ cls: "zz-book-excerpts-pane" });
    const sectionHead = pane.createDiv({ cls: "zz-section-head" });
    const sectionTitle = sectionHead.createDiv({ cls: "zz-section-title" });
    const sectionIcon = sectionTitle.createSpan();
    setIcon(sectionIcon, "quote");
    sectionTitle.createSpan({ text: t("center.bookDetail.excerptsTitle", { count: allBookExcerpts.length }) });

    if (allBookExcerpts.length > 0) {
      const searchWrap = sectionHead.createDiv({ cls: "zz-search-wrap zz-search-wrap-sm" });
      const searchIcon = searchWrap.createSpan({ cls: "zz-search-icon" });
      setIcon(searchIcon, "search");
      const input = searchWrap.createEl("input", {
        cls: "zz-input zz-input-sm",
        attr: { placeholder: t("center.bookDetail.searchPlaceholder"), "data-zz-focus": "book-excerpt-search" }
      });
      input.value = this.bookDetailExcerptSearch;
      this.bindTextInput(input, (value) => {
        this.bookDetailExcerptSearch = value;
        this.render();
      });
    }

    if (allBookExcerpts.length === 0) {
      const empty = pane.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({ text: t("center.bookDetail.empty") });
      iconTextButton(empty, t("center.topbar.newExcerpt"), "plus", () => new ExcerptFormModal(this.plugin, book).open(), { primary: true, small: true });
      return;
    }

    if (filtered.length === 0) {
      const empty = pane.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({ text: t("center.bookDetail.emptyFiltered") });
      return;
    }

    const grid = pane.createDiv({ cls: "zz-excerpt-grid" });
    for (const excerpt of filtered) {
      this.renderExcerptCard(grid, excerpt, null, {
        selected: false,
        onOpen: () => this.openExcerptDetail(excerpt, "book-detail")
      });
    }
  }

  private renderBookInfoCard(parent: HTMLElement, book: Book): void {
    const heroTop = parent.createDiv({ cls: "zz-book-hero-top" });
    this.renderCoverThumb(heroTop, book, true);
    const titles = heroTop.createDiv({ cls: "zz-book-hero-titles" });
    const heroName = titles.createDiv({ cls: "zz-book-hero-name", text: book.name });
    heroName.title = book.name;
    const statusRow = titles.createDiv({ cls: "zz-book-hero-status" });
    this.renderStatusPill(statusRow, book.status);
    const ratingRow = titles.createDiv({ cls: "zz-book-hero-rating" });
    this.renderBookRating(ratingRow, book.score, { large: true, showDenom: true });

    const metaTable = parent.createDiv({ cls: "zz-meta-table" });
    this.renderMetaRow(metaTable, t("bookForm.author"), book.author.join(t("common.listSeparator")) || "—");
    this.renderMetaRow(metaTable, t("bookForm.category"), book.category || "—");
    this.renderMetaRow(metaTable, t("bookForm.source"), book.source.join(t("common.listSeparator")) || "—");
    this.renderMetaRow(metaTable, t("center.bookDetail.metaStarted"), book.start || "—");

    if (book.description) {
      const descBox = parent.createDiv({ cls: "zz-book-desc-box" });
      descBox.createDiv({ cls: "zz-book-desc-label", text: t("bookForm.desc") });
      descBox.createDiv({ cls: "zz-meta-val", text: book.description });
    }
  }

  private renderMetaRow(parent: HTMLElement, key: string, value: string): void {
    const rowEl = parent.createDiv({ cls: "zz-meta-row" });
    rowEl.createSpan({ cls: "zz-meta-key", text: key });
    rowEl.createSpan({ cls: "zz-meta-val", text: value });
  }

  // ============ 视图（P1）：心情与标签聚合浏览 ============

  private exploreSelection(): ExploreSelection {
    return {
      view: this.exploreView,
      mood: this.exploreMood,
      tags: [...this.exploreTags],
      untagged: this.exploreUntagged
    };
  }

  private exploreFilters(): ExploreDetailFilters {
    return {
      search: this.exploreDetailSearch,
      bookFilter: this.exploreDetailBookFilter,
      crossFilter: this.exploreDetailCrossFilter,
      sort: this.exploreDetailSort
    };
  }

  private currentExploreExcerpts(): Excerpt[] {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const books = this.plugin.books.listBooks();
    return filterExploreExcerpts(excerpts, books, this.exploreSelection(), this.exploreFilters());
  }

  /** 聚合内导航前清理就地编辑 / 详情编辑 / AI 候选等瞬时状态，保留聚合钻取上下文。 */
  private prepareExploreNavigation(): void {
    this.resetTransientState();
  }

  private resetExploreDetailFilters(): void {
    this.exploreDetailSearch = "";
    this.exploreDetailBookFilter = "all";
    this.exploreDetailCrossFilter = "all";
  }

  private openExploreMood(moodKey: string): void {
    this.mode = "explore";
    const selection = exploreSelectionForMood(moodKey);
    this.exploreView = selection.view;
    this.exploreMood = selection.mood;
    this.exploreTags = selection.tags;
    this.exploreUntagged = selection.untagged;
    this.exploreIntersectOpen = false;
    this.resetExploreDetailFilters();
    this.prepareExploreNavigation();
    this.selectedExcerptPath = this.currentExploreExcerpts()[0]?.path ?? null;
    this.pendingExcerptPath = null;
    this.render();
  }

  private openExploreTag(tagLabel: string): void {
    const selection = exploreSelectionForTag(tagLabel);
    if (!selection) return;
    this.mode = "explore";
    this.exploreView = selection.view;
    this.exploreMood = selection.mood;
    this.exploreTags = selection.tags;
    this.exploreUntagged = selection.untagged;
    this.exploreIntersectOpen = false;
    this.resetExploreDetailFilters();
    this.prepareExploreNavigation();
    this.selectedExcerptPath = this.currentExploreExcerpts()[0]?.path ?? null;
    this.pendingExcerptPath = null;
    this.render();
  }

  private openExploreUntagged(): void {
    this.mode = "explore";
    const selection = exploreSelectionForUntagged();
    this.exploreView = selection.view;
    this.exploreMood = selection.mood;
    this.exploreTags = selection.tags;
    this.exploreUntagged = selection.untagged;
    this.exploreIntersectOpen = false;
    this.resetExploreDetailFilters();
    this.prepareExploreNavigation();
    this.selectedExcerptPath = this.currentExploreExcerpts()[0]?.path ?? null;
    this.pendingExcerptPath = null;
    this.render();
  }

  private backToExploreOverview(): void {
    this.mode = "explore";
    const selection = exploreOverviewSelection();
    this.exploreView = selection.view;
    this.exploreMood = selection.mood;
    this.exploreTags = selection.tags;
    this.exploreUntagged = selection.untagged;
    this.exploreIntersectOpen = false;
    this.prepareExploreNavigation();
    this.render();
  }

  private removeExploreTag(tag: string): void {
    this.exploreTags = removeIntersectTag(this.exploreTags, tag);
    this.exploreIntersectOpen = false;
    this.prepareExploreNavigation();
    if (this.exploreTags.length === 0) {
      this.exploreView = "overview";
      this.render();
      return;
    }
    this.selectedExcerptPath = this.currentExploreExcerpts()[0]?.path ?? null;
    this.render();
  }

  private addExploreIntersectTag(tag: string): void {
    if (canAddIntersectTag(this.exploreTags, tag)) {
      this.exploreTags = addIntersectTag(this.exploreTags, tag);
    }
    this.exploreIntersectOpen = false;
    this.prepareExploreNavigation();
    this.selectedExcerptPath = this.currentExploreExcerpts()[0]?.path ?? null;
    this.render();
  }

  private handleExploreCardClick(excerpt: Excerpt): void {
    this.selectedExcerptPath = excerpt.path;
    this.selectedBookKey = excerpt.bookKey ?? this.selectedBookKey;
    if (this.detailEditExcerptPath) this.excerptEditSessions.discard(this.detailEditExcerptPath);
    this.detailEditExcerptPath = null;
    this.editingThinkingPath = null;
    this.resetThinkingGuidanceState();
    if (this.isWideMasterDetail()) {
      this.render();
      return;
    }
    this.excerptReturnTo = "explore";
    this.mode = "excerpt-detail";
    this.render();
  }

  private handleDocumentClick(event: MouseEvent): void {
    if (!this.exploreIntersectOpen || this.closed) return;
    const target = event.target;
    if (target instanceof Element && target.closest(".zz-intersect-wrap")) return;
    this.exploreIntersectOpen = false;
    this.render();
  }

  private handleDocumentKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !this.exploreIntersectOpen || this.closed) return;
    this.exploreIntersectOpen = false;
    this.render();
  }

  private renderExplore(stage: HTMLElement): void {
    if (this.exploreView === "overview") {
      this.renderExploreOverview(stage);
      return;
    }
    stage.addClass("is-locked-scroll");
    this.renderExploreDrilldown(stage);
  }

  /** 统一心情配色映射：卡片/详情/标题与聚合/统计/快切条共用同一份解析结果。 */
  private getMoodPaletteMap(): Record<string, MoodPalettePair> {
    if (!this.moodPaletteMap) {
      this.moodPaletteMap = resolveMoodPaletteMap(
        this.plugin.settings.moods,
        this.plugin.excerpts.listExcerpts(),
        this.plugin.settings.moodColors
      );
    }
    return this.moodPaletteMap;
  }

  private renderExploreOverview(stage: HTMLElement): void {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const moodAgg = aggregateMoods(this.plugin.settings.moods, excerpts, this.plugin.settings.moodColors);
    const tagAgg = aggregateTags(excerpts);
    const coveredBooks = new Set(
      excerpts.map((excerpt) => (excerpt.bookKey ?? "").trim()).filter(Boolean)
    ).size;
    const activeMoodCount = moodAgg.items.filter((item) => item.count > 0).length;
    const tagOverview = computeTagOverview(tagAgg.items, {
      search: this.exploreTagSearch,
      sort: this.exploreTagSort,
      expanded: this.exploreTagsExpanded
    });
    const tagQuery = this.exploreTagSearch.trim();

    const container = stage.createDiv({ cls: "zz-container" });

    const summary = container.createDiv({
      cls: "zz-explore-summary-bar",
      attr: { "aria-label": t("center.explore.summaryAria") }
    });
    const summaryHead = summary.createDiv({ cls: "zz-explore-summary-head" });
    const summaryTitle = summaryHead.createDiv({ cls: "zz-explore-summary-title" });
    const summaryIcon = summaryTitle.createSpan();
    setIcon(summaryIcon, "layers");
    summaryTitle.createSpan({ text: t("center.explore.summaryTitle") });
    summaryHead.createDiv({
      cls: "zz-explore-summary-sub",
      text: t("center.explore.summarySub")
    });
    const metrics = summary.createDiv({ cls: "zz-explore-metrics" });
    this.renderExploreMetric(metrics, excerpts.length, countText(excerpts.length, "center.unit.metricExcerptOne", "center.unit.metricExcerptMany"));
    this.renderExploreMetric(metrics, coveredBooks, countText(coveredBooks, "center.unit.metricBookOne", "center.unit.metricBookMany"));
    this.renderExploreMetric(metrics, activeMoodCount, countText(activeMoodCount, "center.unit.metricMoodOne", "center.unit.metricMoodMany"));
    this.renderExploreMetric(metrics, tagAgg.items.length, countText(tagAgg.items.length, "center.unit.metricTagOne", "center.unit.metricTagMany"));

    const moodPanel = container.createDiv({
      cls: "zz-library-panel",
      attr: { "aria-label": t("center.explore.moodPanelAria") }
    });
    const moodHeader = moodPanel.createDiv({ cls: "zz-library-header" });
    const moodTitle = moodHeader.createDiv({ cls: "zz-library-title" });
    const moodTitleIcon = moodTitle.createSpan();
    setIcon(moodTitleIcon, "heart-pulse");
    moodTitle.createSpan({ text: t("center.explore.moodTitle") });
    const moodHeaderRight = moodHeader.createDiv({ cls: "zz-explore-header-right" });
    moodHeaderRight.createSpan({
      cls: "zz-explore-header-hint",
      text: t("center.explore.moodHint")
    });
    if (moodAgg.unset.count > 0) {
      const unsetBtn = moodHeaderRight.createEl("button", {
        cls: "zz-subtle-link-btn",
        text: t("center.explore.unsetMoodButton", { count: moodAgg.unset.count }),
        attr: { type: "button", title: t("center.explore.unsetMoodTitle") }
      });
      unsetBtn.addEventListener("click", () => this.openExploreMood(MOOD_UNSET_KEY));
    }
    const moodGrid = moodPanel.createDiv({ cls: "zz-mood-grid" });
    for (const item of moodAgg.items) this.renderExploreMoodCard(moodGrid, item);

    const tagPanel = container.createDiv({
      cls: "zz-library-panel",
      attr: { "aria-label": t("center.explore.tagPanelAria") }
    });
    const tagHeader = tagPanel.createDiv({ cls: "zz-library-header" });
    const tagTitle = tagHeader.createDiv({ cls: "zz-library-title" });
    const tagTitleIcon = tagTitle.createSpan();
    setIcon(tagTitleIcon, "tags");
    tagTitle.createSpan({ text: t("center.explore.tagTitle", { count: tagAgg.items.length }) });
    if (tagAgg.untagged.count > 0) {
      const untaggedBtn = tagTitle.createEl("button", {
        cls: "zz-subtle-link-btn",
        text: t("center.explore.untaggedButton", { count: tagAgg.untagged.count }),
        attr: { type: "button", title: t("center.explore.untaggedTitle") }
      });
      untaggedBtn.addEventListener("click", () => this.openExploreUntagged());
    }
    const tagToolbar = tagHeader.createDiv({ cls: "zz-tags-toolbar" });
    this.renderSearchInput(
      tagToolbar,
      "explore-tag-search",
      t("center.explore.searchTags"),
      this.exploreTagSearch,
      (value) => {
        this.exploreTagSearch = value;
        this.render();
      },
      "zz-explore-tag-search"
    );
    const sortControl = tagToolbar.createDiv({
      cls: "zz-seg-control",
      attr: { role: "group", "aria-label": t("center.explore.tagSortAria") }
    });
    const sortOptions: Array<[ExploreTagSort, string]> = [
      ["count", t("center.explore.tagSortCount")],
      ["name", t("center.explore.tagSortName")]
    ];
    for (const [sort, label] of sortOptions) {
      const sortBtn = sortControl.createEl("button", {
        cls: `zz-seg-btn${this.exploreTagSort === sort ? " is-active" : ""}`,
        text: label,
        attr: { type: "button", "data-tag-sort": sort }
      });
      sortBtn.addEventListener("click", () => {
        this.exploreTagSort = sort;
        this.render();
      });
    }

    if (tagAgg.items.length === 0) {
      const empty = tagPanel.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({ cls: "zz-empty-title", text: t("center.explore.tagEmptyTitle") });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: t("center.explore.tagEmptySub")
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      if (tagAgg.untagged.count > 0) {
        const viewUntagged = actions.createEl("button", {
          cls: "zz-btn zz-btn-sm",
          text: t("center.explore.viewUntagged", { count: tagAgg.untagged.count }),
          attr: { type: "button" }
        });
        viewUntagged.addEventListener("click", () => this.openExploreUntagged());
      }
      iconTextButton(actions, t("center.topbar.newExcerpt"), "plus", () => this.openNewExcerptModal(), {
        primary: true,
        small: true
      });
    } else if (tagOverview.matched.length === 0) {
      const empty = tagPanel.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({
        cls: "zz-empty-title",
        text: t("center.explore.tagNoMatch", { query: tagQuery })
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      const resetSearch = actions.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: t("center.explore.clearTagSearch"),
        attr: { type: "button" }
      });
      resetSearch.addEventListener("click", () => {
        this.exploreTagSearch = "";
        this.render();
      });
    } else {
      const cloud = tagPanel.createDiv({
        cls: "zz-tag-cloud",
        attr: { role: "list", "aria-label": t("center.common.allTags") }
      });
      for (const item of tagOverview.visible) this.renderExploreTagChip(cloud, item);
      if (!tagQuery && tagOverview.matched.length > TAG_COLLAPSE_LIMIT) {
        const footer = tagPanel.createDiv({ cls: "zz-tag-cloud-footer" });
        footer.createSpan({
          text: tagOverview.shouldCollapse
            ? t("center.explore.tagCollapsed", { limit: TAG_COLLAPSE_LIMIT, hidden: tagOverview.hiddenTailCount })
            : t("center.explore.tagAllShown", { count: tagOverview.matched.length })
        });
        const toggle = footer.createEl("button", {
          cls: "zz-btn zz-btn-sm",
          text: tagOverview.shouldCollapse
            ? t("center.explore.tagExpand", { hidden: tagOverview.hiddenTailCount })
            : t("center.explore.tagCollapse"),
          attr: { type: "button" }
        });
        toggle.addEventListener("click", () => {
          this.exploreTagsExpanded = !this.exploreTagsExpanded;
          this.render();
        });
      } else if (tagQuery) {
        const footer = tagPanel.createDiv({ cls: "zz-tag-cloud-footer" });
        footer.createSpan({
          text: t("center.explore.tagMatchCount", { matched: tagOverview.matched.length, total: tagAgg.items.length })
        });
        const resetSearch = footer.createEl("button", {
          cls: "zz-btn zz-btn-sm",
          text: t("center.explore.clearSearch"),
          attr: { type: "button" }
        });
        resetSearch.addEventListener("click", () => {
          this.exploreTagSearch = "";
          this.render();
        });
      }
    }
  }

  private renderExploreMetric(parent: HTMLElement, value: number, label: string): void {
    const metric = parent.createDiv({ cls: "zz-explore-metric" });
    metric.createSpan({ cls: "zz-explore-metric-val", text: String(value) });
    metric.createSpan({ cls: "zz-explore-metric-label", text: label });
  }

  private renderExploreMoodCard(parent: HTMLElement, item: MoodStatItem): void {
    const card = parent.createEl("button", {
      cls: `zz-mood-card zz-mood-themed${item.count === 0 ? " is-empty" : ""}`,
      attr: { type: "button" }
    });
    applyMoodPalettePair(card, item.palette);
    card.addEventListener("click", () => this.openExploreMood(item.mood));

    const top = card.createDiv({ cls: "zz-mood-card-top" });
    const nameWrap = top.createSpan({ cls: "zz-mood-name-wrap" });
    nameWrap.createSpan({ cls: "zz-mood-dot", attr: { "aria-hidden": "true" } });
    nameWrap.createSpan({ cls: "zz-mood-card-name", text: item.mood });
    const arrow = top.createSpan({ cls: "zz-mood-card-arrow" });
    setIcon(arrow, "arrow-right");

    card.createDiv({ cls: "zz-mood-card-hint", text: item.hint });
    const nums = card.createDiv({ cls: "zz-mood-card-nums" });
    const countWrap = nums.createSpan({ cls: "zz-mood-card-count" });
    countWrap.createEl("strong", { text: String(item.count) });
    countWrap.createSpan({
      text: countText(item.count, "center.unit.metricExcerptOne", "center.unit.metricExcerptMany")
    });
    nums.createSpan({
      cls: "zz-mood-card-books",
      text: item.bookCount > 0 ? acrossBooksText(item.bookCount) : t("center.explore.noItems")
    });
    const track = card.createDiv({
      cls: "zz-mood-bar-track",
      attr: { "aria-hidden": "true" }
    });
    const fill = track.createDiv({ cls: "zz-mood-bar-fill" });
    fill.style.width = `${moodBarPercent(item)}%`;
    card.createDiv({
      cls: "zz-mood-card-preview",
      text: item.latestQuote ? item.latestQuote : t("center.explore.noExcerptsInMood")
    });
  }

  private renderExploreTagChip(parent: HTMLElement, item: TagStatItem): void {
    const tier = tagTier(item.count);
    const cls = `zz-tag-chip${tier === "hot" ? " is-hot" : tier === "tail" ? " is-tail" : ""}`;
    const chip = parent.createEl("button", {
      cls,
      attr: { type: "button", role: "listitem" }
    });
    this.applyTooltip(chip, `${excerptCountText(item.count)} · ${acrossBooksText(item.bookCount)}`, "always");
    chip.createSpan({ text: item.tag });
    chip.createSpan({ cls: "zz-tag-chip-count", text: String(item.count) });
    chip.addEventListener("click", () => this.openExploreTag(item.tag));
  }

  private renderExploreDrilldown(stage: HTMLElement): void {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const books = this.plugin.books.listBooks();
    const bookByKey = new Map(books.filter((book) => book.bookKey.trim()).map((book) => [book.bookKey, book]));
    const selection = this.exploreSelection();
    const isMoodMode = selection.view === "mood";
    const base = exploreBaseExcerpts(excerpts, selection);
    const baseBookCount = new Set(
      base.map((excerpt) => (excerpt.bookKey ?? "").trim()).filter(Boolean)
    ).size;

    // 先校验并修正已失效的二次筛选，再派生结果集，避免删除/切换后出现陈旧筛选
    const bookOptions = collectExploreBookOptions(base, books);
    if (
      this.exploreDetailBookFilter !== "all"
      && !bookOptions.some((option) => option.bookKey === this.exploreDetailBookFilter)
    ) {
      this.exploreDetailBookFilter = "all";
    }
    const tagCross = collectExploreTagFilterOptions(base);
    const moodCross = collectExploreMoodFilterOptions(base, this.plugin.settings.moods);
    if (isMoodMode) {
      const valid = new Set<string>(["all", ...tagCross.options.map((option) => option.tag)]);
      if (tagCross.untaggedCount > 0) valid.add(TAG_UNSET_KEY);
      if (!valid.has(this.exploreDetailCrossFilter)) this.exploreDetailCrossFilter = "all";
    } else {
      const valid = new Set<string>(["all", ...moodCross.options.map((option) => option.mood)]);
      if (moodCross.unsetCount > 0) valid.add(MOOD_UNSET_KEY);
      if (!valid.has(this.exploreDetailCrossFilter)) this.exploreDetailCrossFilter = "all";
    }
    const filters = this.exploreFilters();
    const filtered = filterExploreExcerpts(excerpts, books, selection, filters);
    const activeExcerpt = resolveActiveExcerpt(filtered, this.selectedExcerptPath);
    if (activeExcerpt) {
      this.selectedExcerptPath = activeExcerpt.path;
      this.pendingExcerptPath = null;
    }
    this.reconcileExcerptEditState({
      activeDetailPath: activeExcerpt?.path ?? null,
      visiblePaths: filtered.map((excerpt) => excerpt.path)
    });

    const shell = stage.createDiv({ cls: "zz-excerpts-shell" });

    const contextBar = shell.createDiv({ cls: "zz-explore-context-bar" });
    const contextTop = contextBar.createDiv({ cls: "zz-explore-context-top" });
    const contextLeft = contextTop.createDiv({ cls: "zz-explore-context-left" });
    this.renderCrumbLink(contextLeft, t("center.explore.overview"), "arrow-left", () => this.backToExploreOverview());
    contextLeft.createSpan({ cls: "zz-crumb-sep", text: "/" });

    if (isMoodMode) {
      if (selection.mood === MOOD_UNSET_KEY) {
        contextLeft.createSpan({ cls: "zz-explore-active-title", text: t("center.mood.unset") });
      } else {
        const title = contextLeft.createSpan({ cls: "zz-explore-active-title" });
        if (applyMoodPaletteFor(title, selection.mood, this.getMoodPaletteMap())) {
          title.addClass("zz-mood-themed", "zz-mood-title");
        }
        const dot = title.createSpan({ cls: "zz-mood-dot" });
        dot.setAttribute("aria-hidden", "true");
        title.createSpan({ text: selection.mood ?? "" });
      }
    } else if (selection.untagged) {
      const title = contextLeft.createSpan({ cls: "zz-explore-active-title" });
      const titleIcon = title.createSpan();
      setIcon(titleIcon, "tag");
      title.createSpan({ text: t("center.tag.untagged") });
    } else {
      selection.tags.forEach((tag, index) => {
        if (index > 0) {
          contextLeft.createSpan({ cls: "zz-explore-intersect-op", text: "∩" });
        }
        const removable = selection.tags.length > 1;
        const badge = contextLeft.createSpan({
          cls: `zz-explore-active-badge${removable ? " is-removable" : ""}`
        });
        const badgeIcon = badge.createSpan();
        setIcon(badgeIcon, "tag");
        badge.createSpan({ text: tag });
        if (removable) {
          const removeBtn = badge.createEl("button", {
            cls: "zz-badge-remove-btn",
            attr: {
              type: "button",
              title: t("center.explore.removeTagTitle"),
              "aria-label": t("center.explore.removeTagAria", { tag })
            }
          });
          setIcon(removeBtn, "x");
          removeBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            this.removeExploreTag(tag);
          });
        }
      });
    }
    contextTop.createSpan({
      cls: "zz-explore-context-meta",
      text: `${excerptCountText(base.length)} · ${acrossBooksText(baseBookCount)}`
    });

    const railWrap = contextBar.createDiv({ cls: "zz-explore-rail-wrap" });
    if (isMoodMode) {
      const moodAgg = aggregateMoods(this.plugin.settings.moods, excerpts, this.plugin.settings.moodColors);
      const rail = railWrap.createDiv({
        cls: "zz-explore-rail",
        attr: { role: "tablist", "aria-label": t("center.explore.quickMoodAria") }
      });
      for (const item of moodAgg.items) {
        const active = selection.mood === item.mood;
        const chip = rail.createEl("button", {
          cls: `zz-rail-chip zz-mood-themed${active ? " is-active" : ""}`,
          attr: {
            type: "button",
            role: "tab",
            "aria-selected": active ? "true" : "false"
          }
        });
        applyMoodPalettePair(chip, item.palette);
        chip.createSpan({ cls: "zz-mood-dot zz-mood-dot-sm" });
        chip.createSpan({ text: item.mood });
        chip.createSpan({ cls: "zz-rail-chip-count", text: String(item.count) });
        chip.addEventListener("click", () => {
          if (selection.mood === item.mood) return;
          this.openExploreMood(item.mood);
        });
      }
      if (moodAgg.unset.count > 0 || selection.mood === MOOD_UNSET_KEY) {
        const active = selection.mood === MOOD_UNSET_KEY;
        const chip = rail.createEl("button", {
          cls: `zz-rail-chip${active ? " is-active" : ""}`,
          attr: {
            type: "button",
            role: "tab",
            "aria-selected": active ? "true" : "false"
          }
        });
        chip.createSpan({ text: t("center.mood.unset") });
        chip.createSpan({ cls: "zz-rail-chip-count", text: String(moodAgg.unset.count) });
        chip.addEventListener("click", () => {
          if (selection.mood === MOOD_UNSET_KEY) return;
          this.openExploreMood(MOOD_UNSET_KEY);
        });
      }
    } else {
      const tagAgg = aggregateTags(excerpts);
      const hotTags = sortTagStats(tagAgg.items, "count").slice(0, 10);
      const coTags = !selection.untagged
        ? collectCoOccurringTags(base, selection.tags)
        : [];
      const canIntersect = !selection.untagged
        && coTags.length > 0
        && selection.tags.length < MAX_INTERSECT_TAGS;
      if (canIntersect) {
        const wrap = railWrap.createDiv({ cls: "zz-intersect-wrap" });
        const trigger = wrap.createEl("button", {
          cls: `zz-intersect-trigger${this.exploreIntersectOpen ? " is-open" : ""}`,
          attr: { type: "button", title: t("center.explore.intersectTitle") }
        });
        const plusIcon = trigger.createSpan();
        setIcon(plusIcon, "plus");
        trigger.createSpan({ text: t("center.explore.intersectButton") });
        trigger.addEventListener("click", (event) => {
          event.stopPropagation();
          this.exploreIntersectOpen = !this.exploreIntersectOpen;
          this.render();
        });
        if (this.exploreIntersectOpen) {
          const popover = wrap.createDiv({
            cls: "zz-intersect-popover",
            attr: { role: "dialog", "aria-label": t("center.explore.intersectDialogAria") }
          });
          const popTitle = popover.createDiv({ cls: "zz-intersect-popover-title" });
          popTitle.createSpan({ text: t("center.explore.intersectPopTitle") });
          const closeBtn = popTitle.createEl("button", {
            cls: "zz-icon-btn",
            attr: { type: "button", title: t("center.common.close"), "aria-label": t("center.common.close") }
          });
          setIcon(closeBtn, "x");
          closeBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            this.exploreIntersectOpen = false;
            this.render();
          });
          const list = popover.createDiv({ cls: "zz-intersect-list" });
          for (const ct of coTags) {
            const option = list.createEl("button", {
              cls: "zz-intersect-option",
              attr: { type: "button" }
            });
            option.createSpan({ text: ct.tag });
            option.createSpan({ cls: "zz-rail-chip-count", text: String(ct.count) });
            option.addEventListener("click", (event) => {
              event.stopPropagation();
              this.addExploreIntersectTag(ct.tag);
            });
          }
        }
        railWrap.createSpan({ cls: "zz-rail-sep", attr: { "aria-hidden": "true" } });
      }
      const rail = railWrap.createDiv({
        cls: "zz-explore-rail",
        attr: { role: "tablist", "aria-label": t("center.explore.quickTagAria") }
      });
      for (const item of hotTags) {
        const active = !selection.untagged && selection.tags.includes(item.tag);
        const chip = rail.createEl("button", {
          cls: `zz-rail-chip${active ? " is-active" : ""}`,
          attr: {
            type: "button",
            role: "tab",
            "aria-selected": active ? "true" : "false"
          }
        });
        chip.createSpan({ text: item.tag });
        chip.createSpan({ cls: "zz-rail-chip-count", text: String(item.count) });
        chip.addEventListener("click", () => this.openExploreTag(item.tag));
      }
      if (tagAgg.untagged.count > 0 || selection.untagged) {
        const chip = rail.createEl("button", {
          cls: `zz-rail-chip${selection.untagged ? " is-active" : ""}`,
          attr: {
            type: "button",
            role: "tab",
            "aria-selected": selection.untagged ? "true" : "false"
          }
        });
        chip.createSpan({ text: t("center.tag.untagged") });
        chip.createSpan({ cls: "zz-rail-chip-count", text: String(tagAgg.untagged.count) });
        chip.addEventListener("click", () => this.openExploreUntagged());
      }
    }

    const filterbar = shell.createDiv({ cls: "zz-excerpts-filterbar zz-explore-filterbar" });
    this.renderSearchInput(
      filterbar,
      "explore-detail-search",
      t("center.explore.detailSearchPlaceholder"),
      this.exploreDetailSearch,
      (value) => {
        this.exploreDetailSearch = value;
        this.render();
      },
      "zz-explore-detail-search"
    );

    const bookSelect = filterbar.createEl("select", {
      cls: "zz-select",
      attr: { "aria-label": t("center.explore.bookFilterAria") }
    });
    bookSelect.add(new Option(t("center.explore.allBooksWithCount", { count: bookOptions.length }), "all"));
    for (const option of bookOptions) {
      bookSelect.add(new Option(t("center.common.optionWithCount", { name: option.name, count: option.count }), option.bookKey));
    }
    bookSelect.value = this.exploreDetailBookFilter;
    bookSelect.addEventListener("change", () => {
      this.exploreDetailBookFilter = bookSelect.value;
      this.render();
    });

    const crossSelect = filterbar.createEl("select", {
      cls: "zz-select",
      attr: { "aria-label": isMoodMode ? t("center.explore.crossTagFilterAria") : t("center.explore.crossMoodFilterAria") }
    });
    if (isMoodMode) {
      crossSelect.add(new Option(t("center.common.allTags"), "all"));
      for (const option of tagCross.options) {
        crossSelect.add(new Option(t("center.common.optionWithCount", { name: option.tag, count: option.count }), option.tag));
      }
      if (tagCross.untaggedCount > 0) {
        crossSelect.add(new Option(t("center.explore.untaggedOption", { count: tagCross.untaggedCount }), TAG_UNSET_KEY));
      }
    } else {
      crossSelect.add(new Option(t("center.common.allMoods"), "all"));
      for (const option of moodCross.options) {
        crossSelect.add(new Option(t("center.common.optionWithCount", { name: option.mood, count: option.count }), option.mood));
      }
      if (moodCross.unsetCount > 0) {
        crossSelect.add(new Option(t("center.explore.unsetMoodOption", { count: moodCross.unsetCount }), MOOD_UNSET_KEY));
      }
    }
    crossSelect.value = this.exploreDetailCrossFilter;
    crossSelect.addEventListener("change", () => {
      this.exploreDetailCrossFilter = crossSelect.value;
      this.render();
    });

    const sortSelect = filterbar.createEl("select", {
      cls: "zz-select",
      attr: { "aria-label": t("center.explore.sortAria") }
    });
    sortSelect.add(new Option(t("center.explore.sortNewest"), "newest"));
    sortSelect.add(new Option(t("center.explore.sortOldest"), "oldest"));
    sortSelect.add(new Option(t("center.explore.sortBook"), "book"));
    sortSelect.value = this.exploreDetailSort;
    sortSelect.addEventListener("change", () => {
      this.exploreDetailSort = sortSelect.value as ExploreDetailSort;
      this.render();
    });

    if (hasExploreSubFilters(filters)) {
      const clearBtn = filterbar.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: t("center.common.clearFilters"),
        attr: { type: "button" }
      });
      clearBtn.addEventListener("click", () => {
        this.resetExploreDetailFilters();
        this.render();
      });
    }
    filterbar.createSpan({ cls: "zz-filter-count", text: cardCountText(filtered.length) });

    const masterDetail = shell.createDiv({ cls: "zz-master-detail" });
    const masterPane = masterDetail.createDiv({ cls: "zz-master-pane" });
    const detailPane = masterDetail.createDiv({ cls: "zz-detail-pane" });

    if (base.length === 0) {
      const empty = masterPane.createDiv({ cls: "zz-empty-state zz-empty-span" });
      empty.createDiv({
        cls: "zz-empty-title",
        text: t("center.explore.drillEmptyTitle", { group: exploreGroupName(selection) })
      });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: t("center.explore.drillEmptySub")
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      const backBtn = actions.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        attr: { type: "button" }
      });
      const backIcon = backBtn.createSpan({ cls: "zz-btn-icon" });
      setIcon(backIcon, "arrow-left");
      backBtn.createSpan({ cls: "zz-btn-label", text: t("center.explore.backToOverview") });
      backBtn.addEventListener("click", () => this.backToExploreOverview());
      iconTextButton(actions, t("center.topbar.newExcerpt"), "plus", () => this.openNewExcerptModal(), {
        primary: true,
        small: true
      });
    } else if (filtered.length === 0) {
      const empty = masterPane.createDiv({ cls: "zz-empty-state zz-empty-span" });
      empty.createDiv({
        cls: "zz-empty-title",
        text: t("center.explore.filteredEmptyTitle")
      });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: t("center.explore.filteredEmptySub")
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      const resetBtn = actions.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: t("center.explore.clearFilterConditions"),
        attr: { type: "button" }
      });
      resetBtn.addEventListener("click", () => {
        this.resetExploreDetailFilters();
        this.render();
      });
      const backBtn = actions.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        attr: { type: "button" }
      });
      const backIcon = backBtn.createSpan({ cls: "zz-btn-icon" });
      setIcon(backIcon, "arrow-left");
      backBtn.createSpan({ cls: "zz-btn-label", text: t("center.explore.backToOverview") });
      backBtn.addEventListener("click", () => this.backToExploreOverview());
      iconTextButton(actions, t("center.topbar.newExcerpt"), "plus", () => this.openNewExcerptModal(), {
        primary: true,
        small: true
      });
    } else {
      const highlightTags = exploreHighlightTags(selection, filters);
      for (const excerpt of filtered) {
        const sourceBook = excerpt.bookKey ? bookByKey.get(excerpt.bookKey) ?? null : null;
        this.renderExcerptCard(masterPane, excerpt, sourceBook, {
          selected: activeExcerpt?.path === excerpt.path,
          onOpen: () => this.handleExploreCardClick(excerpt),
          showTagsRow: true,
          highlightTags
        });
      }
    }

    if (activeExcerpt) {
      const inner = detailPane.createDiv({ cls: "zz-detail-pane-inner" });
      const detailBar = inner.createDiv({ cls: "zz-detail-pane-bar" });
      detailBar.createSpan({
        cls: "zz-detail-hint",
        text: t("center.explore.detailHint")
      });
      const detailActions = detailBar.createDiv({ cls: "zz-detail-pane-actions" });
      const masterDeleteBtn = iconTextButton(detailActions, t("center.common.delete"), "trash", () => {
        void this.openDeleteExcerptModal(activeExcerpt);
      }, { small: true, className: "zz-btn-danger-ghost" });
      masterDeleteBtn.title = t("center.excerpt.deleteCurrentTitle");
      iconTextButton(detailActions, t("center.excerpt.openSplitReading"), "maximize", () => {
        this.excerptReturnTo = "explore";
        this.selectedExcerptPath = activeExcerpt.path;
        this.mode = "excerpt-detail";
        this.render();
      }, { small: true });
      this.renderExcerptInfoCard(inner, activeExcerpt);
      this.renderThinkingCard(inner, activeExcerpt);
      this.renderCoachReviewCard(inner, activeExcerpt);
    } else {
      const inner = detailPane.createDiv({ cls: "zz-detail-pane-inner" });
      const empty = inner.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({
        cls: "zz-empty-title",
        text: base.length === 0 ? t("center.explore.detailEmptyCleared") : t("center.explore.detailEmptyNoPreview")
      });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: base.length === 0
          ? t("center.explore.detailEmptyClearedSub")
          : t("center.explore.detailEmptyNoPreviewSub")
      });
    }
  }

  // ============ 视图三：全部摘抄（宽屏 Master-Detail） ============

  private renderAllExcerpts(stage: HTMLElement): void {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const books = this.plugin.books.listBooks();
    const bookByKey = new Map(books.filter((book) => book.bookKey.trim()).map((book) => [book.bookKey, book]));
    const moodOptions = collectMoodOptions(this.plugin.settings.moods, excerpts);
    this.excerptMoodFilter = resolveExcerptMoodFilter(this.excerptMoodFilter, this.plugin.settings.moods, excerpts);
    if (this.excerptBookFilter !== "all" && !books.some((book) => book.bookKey === this.excerptBookFilter)) {
      this.excerptBookFilter = "all";
    }
    const filtered = filterExcerpts(excerpts, {
      query: this.excerptSearch,
      bookFilter: this.excerptBookFilter,
      moodFilter: this.excerptMoodFilter
    });
    const activeExcerpt = resolveActiveExcerpt(filtered, this.selectedExcerptPath);
    if (activeExcerpt) {
      this.selectedExcerptPath = activeExcerpt.path;
      this.pendingExcerptPath = null;
    }
    this.reconcileExcerptEditState({
      activeDetailPath: activeExcerpt?.path ?? null,
      visiblePaths: filtered.map((excerpt) => excerpt.path)
    });

    const shell = stage.createDiv({ cls: "zz-excerpts-shell" });

    const filterbar = shell.createDiv({ cls: "zz-excerpts-filterbar" });
    this.renderSearchInput(
      filterbar,
      "excerpt-search",
      t("center.excerpts.searchPlaceholder"),
      this.excerptSearch,
      (value) => {
        this.excerptSearch = value;
        this.render();
      },
      "zz-search-wrap-lg"
    );

    const bookSelect = filterbar.createEl("select", { cls: "zz-select", attr: { "aria-label": t("center.excerpts.bookFilterAria") } });
    bookSelect.add(new Option(t("center.common.allBooks"), "all"));
    for (const book of books) {
      if (!book.bookKey.trim()) continue;
      bookSelect.add(new Option(book.name, book.bookKey));
    }
    bookSelect.value = this.excerptBookFilter;
    if (bookSelect.value !== this.excerptBookFilter) {
      this.excerptBookFilter = "all";
      bookSelect.value = "all";
    }
    bookSelect.addEventListener("change", () => {
      this.excerptBookFilter = bookSelect.value;
      this.render();
    });

    const moodSelect = filterbar.createEl("select", { cls: "zz-select", attr: { "aria-label": t("center.excerpts.moodFilterAria") } });
    moodSelect.add(new Option(t("center.common.allMoods"), "all"));
    for (const mood of moodOptions) {
      moodSelect.add(new Option(mood, mood));
    }
    moodSelect.value = this.excerptMoodFilter;
    if (moodSelect.value !== this.excerptMoodFilter) {
      this.excerptMoodFilter = "all";
      moodSelect.value = "all";
    }
    moodSelect.addEventListener("change", () => {
      this.excerptMoodFilter = moodSelect.value;
      this.render();
    });

    filterbar.createSpan({ cls: "zz-filter-count", text: cardCountText(filtered.length) });

    const masterDetail = shell.createDiv({ cls: "zz-master-detail" });
    const masterPane = masterDetail.createDiv({ cls: "zz-master-pane" });
    const detailPane = masterDetail.createDiv({ cls: "zz-detail-pane" });

    if (filtered.length === 0) {
      const empty = masterPane.createDiv({ cls: "zz-empty-state zz-empty-span" });
      if (excerpts.length === 0) {
        empty.createDiv({ text: t("center.excerpts.empty") });
        iconTextButton(empty, t("center.topbar.newExcerpt"), "plus", () => new ExcerptFormModal(this.plugin).open(), { primary: true, small: true });
      } else {
        empty.createDiv({ text: t("center.excerpts.emptyFiltered") });
        const reset = empty.createEl("button", { cls: "zz-btn zz-btn-sm", text: t("center.common.resetFilters") });
        reset.addEventListener("click", () => {
          this.excerptSearch = "";
          this.excerptBookFilter = "all";
          this.excerptMoodFilter = "all";
          this.render();
        });
      }
    } else {
      for (const excerpt of filtered) {
        const sourceBook = excerpt.bookKey ? bookByKey.get(excerpt.bookKey) ?? null : null;
        this.renderExcerptCard(masterPane, excerpt, sourceBook, {
          selected: activeExcerpt?.path === excerpt.path,
          onOpen: () => this.handleMasterCardClick(excerpt)
        });
      }
    }

    if (activeExcerpt) {
      const inner = detailPane.createDiv({ cls: "zz-detail-pane-inner" });
      const detailBar = inner.createDiv({ cls: "zz-detail-pane-bar" });
      detailBar.createSpan({ cls: "zz-detail-hint", text: t("center.excerpts.detailHint") });
      const detailActions = detailBar.createDiv({ cls: "zz-detail-pane-actions" });
      const masterDeleteBtn = iconTextButton(detailActions, t("center.common.delete"), "trash", () => {
        void this.openDeleteExcerptModal(activeExcerpt);
      }, { small: true, className: "zz-btn-danger-ghost" });
      masterDeleteBtn.title = t("center.excerpt.deleteCurrentTitle");
      iconTextButton(detailActions, t("center.excerpt.openSplitReading"), "maximize", () => {
        this.excerptReturnTo = "excerpts";
        this.selectedExcerptPath = activeExcerpt.path;
        this.mode = "excerpt-detail";
        this.render();
      }, { small: true });
      this.renderExcerptInfoCard(inner, activeExcerpt);
      this.renderThinkingCard(inner, activeExcerpt);
      this.renderCoachReviewCard(inner, activeExcerpt);
    } else {
      const inner = detailPane.createDiv({ cls: "zz-detail-pane-inner" });
      const empty = inner.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({ text: t("center.excerpts.selectCard") });
    }
  }

  private handleMasterCardClick(excerpt: Excerpt): void {
    this.selectedExcerptPath = excerpt.path;
    this.selectedBookKey = excerpt.bookKey ?? this.selectedBookKey;
    if (this.detailEditExcerptPath) this.excerptEditSessions.discard(this.detailEditExcerptPath);
    this.detailEditExcerptPath = null;
    this.editingThinkingPath = null;
    this.resetThinkingGuidanceState();
    if (this.isWideMasterDetail()) {
      this.render();
      return;
    }
    this.excerptReturnTo = "excerpts";
    this.mode = "excerpt-detail";
    this.render();
  }

  private isWideMasterDetail(): boolean {
    const workspace = this.containerEl.querySelector<HTMLElement>(".zz-workspace");
    if (!workspace) return true;
    return workspace.clientWidth >= WIDE_LAYOUT_MIN_WIDTH;
  }

  // ============ 视图四：摘抄详情 ============

  private renderExcerptDetail(stage: HTMLElement, excerpt: Excerpt): void {
    const allExcerpts = this.plugin.excerpts.listExcerpts();
    const sourceBook = excerpt.bookKey ? this.plugin.books.getBookByKey(excerpt.bookKey) : null;
    this.reconcileExcerptEditState({ activeDetailPath: excerpt.path, visiblePaths: [] });
    let siblings: Excerpt[];
    if (this.excerptReturnTo === "explore") {
      // 从聚合进入详情：与删除后相邻卡共用同一套兄弟集合（总览=全部摘抄，钻取=聚合结果集）
      siblings = exploreSiblingExcerpts(
        allExcerpts,
        this.plugin.books.listBooks(),
        this.exploreSelection(),
        this.exploreFilters()
      );
    } else if (this.excerptReturnTo === "book-detail" && sourceBook) {
      siblings = allExcerpts.filter((item) => item.bookKey === sourceBook.bookKey);
    } else {
      siblings = allExcerpts;
    }
    const nav = buildExcerptNavigation(siblings, excerpt.path);
    const backLabel = this.excerptReturnTo === "explore"
      ? exploreBreadcrumbLabel(this.exploreSelection())
      : this.excerptReturnTo === "excerpts"
        ? t("center.nav.excerpts")
        : sourceBook
          ? sourceBook.name
          : t("center.nav.books");

    const container = stage.createDiv({ cls: "zz-container" });

    const subbar = container.createDiv({ cls: "zz-subbar" });
    const breadcrumb = subbar.createDiv({ cls: "zz-breadcrumb" });
    this.renderCrumbLink(breadcrumb, backLabel, "arrow-left", () => this.goBackFromExcerpt(excerpt, sourceBook));
    breadcrumb.createSpan({ cls: "zz-crumb-sep", text: "/" });
    breadcrumb.createSpan({ cls: "zz-crumb-current", text: t("center.excerptDetail.crumb") });

    const actions = subbar.createDiv({ cls: "zz-subbar-actions" });
    this.renderStorageBadge(actions, excerpt.path, t("center.excerptDetail.storageBadge"));
    iconButton(actions, t("center.excerptDetail.prev"), "chevron-left", () => {
      if (nav.prev) this.stepExcerpt(nav.prev);
    });
    const prevBtn = actions.lastElementChild as HTMLButtonElement;
    prevBtn.disabled = !nav.prev;
    actions.createSpan({
      cls: "zz-nav-position",
      text: `${nav.index >= 0 ? nav.index + 1 : 0} / ${nav.total}`
    });
    iconButton(actions, t("center.excerptDetail.next"), "chevron-right", () => {
      if (nav.next) this.stepExcerpt(nav.next);
    });
    const nextBtn = actions.lastElementChild as HTMLButtonElement;
    nextBtn.disabled = !nav.next;
    actions.createSpan({ cls: "zz-subbar-divider", attr: { "aria-hidden": "true" } });
    const deleteBtn = iconTextButton(actions, t("center.common.delete"), "trash", () => {
      void this.openDeleteExcerptModal(excerpt);
    }, { small: true, className: "zz-btn-danger-ghost" });
    deleteBtn.title = t("center.excerpt.deleteCurrentTitle");

    const readingGrid = container.createDiv({ cls: "zz-reading-grid" });
    const main = readingGrid.createDiv({ cls: "zz-reading-main" });
    const aside = readingGrid.createEl("aside", { cls: "zz-reading-aside" });
    this.renderExcerptInfoCard(main, excerpt);
    this.renderThinkingCard(main, excerpt);
    this.renderCoachReviewCard(aside, excerpt);
  }

  private goBackFromExcerpt(excerpt: Excerpt, sourceBook: Book | null): void {
    this.resetDetailState();
    if (this.excerptReturnTo === "explore") {
      this.mode = "explore";
      this.render();
      return;
    }
    if (this.excerptReturnTo === "excerpts") {
      this.mode = "excerpts";
      this.render();
      return;
    }
    if (sourceBook) {
      this.selectedBookKey = sourceBook.bookKey || null;
      this.selectedBookPath = sourceBook.path;
      this.mode = "book-detail";
      this.render();
      return;
    }
    if (excerpt.bookKey) {
      const book = this.plugin.books.getBookByKey(excerpt.bookKey);
      if (book) {
        this.selectedBookKey = book.bookKey || null;
        this.selectedBookPath = book.path;
        this.mode = "book-detail";
        this.render();
        return;
      }
    }
    this.mode = "books";
    this.render();
  }

  private openExcerptDetail(excerpt: Excerpt, returnTo: ExcerptReturnTo): void {
    this.selectedExcerptPath = excerpt.path;
    this.pendingExcerptPath = null;
    this.excerptReturnTo = returnTo;
    if (excerpt.bookKey) this.selectedBookKey = excerpt.bookKey;
    if (this.inlineEditExcerptPath) this.excerptEditSessions.discard(this.inlineEditExcerptPath);
    this.inlineEditExcerptPath = null;
    this.mode = "excerpt-detail";
    this.resetDetailState();
    this.render();
  }

  private stepExcerpt(next: Excerpt): void {
    this.selectedExcerptPath = next.path;
    this.pendingExcerptPath = null;
    if (next.bookKey) this.selectedBookKey = next.bookKey;
    this.resetDetailState();
    this.render();
  }

  private resetDetailState(): void {
    this.editOpenSeq += 1;
    if (this.detailEditExcerptPath) this.excerptEditSessions.discard(this.detailEditExcerptPath);
    this.detailEditExcerptPath = null;
    this.editingThinkingPath = null;
    this.resetThinkingGuidanceState();
  }

  /** 渲染结果变化（筛选/切换卡片/切换视图）后同步编辑态，清理失效路径的草稿与指针。 */
  private reconcileExcerptEditState(context: {
    activeDetailPath: string | null;
    visiblePaths?: readonly string[] | null;
  }): void {
    this.editOpenSeq += 1;
    const result = reconcileExcerptEditPointers(
      { inlineEditPath: this.inlineEditExcerptPath, detailEditPath: this.detailEditExcerptPath },
      context
    );
    for (const path of result.discardedPaths) this.excerptEditSessions.discard(path);
    this.inlineEditExcerptPath = result.state.inlineEditPath;
    this.detailEditExcerptPath = result.state.detailEditPath;
  }

  // ============ 摘抄卡片（共用） ============

  /** 可点击标签 pill：列表卡 / 详情 Hero / Master-Detail 详情点击直达对应标签聚合。 */
  private renderTagPill(parent: HTMLElement, tag: string, matched = false): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: `zz-tag${matched ? " is-tag-match" : ""}`,
      text: tag,
      attr: {
        type: "button",
        title: t("center.excerpt.tagPillTitle", { tag })
      }
    });
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openExploreTag(tag);
    });
    return btn;
  }

  private renderExcerptCard(
    parent: HTMLElement,
    excerpt: Excerpt,
    sourceBook: Book | null,
    options: { selected: boolean; onOpen: () => void; showTagsRow?: boolean; highlightTags?: string[] }
  ): void {
    const highlightTags = options.highlightTags ?? [];
    const editingSession = this.inlineEditExcerptPath === excerpt.path
      ? this.excerptEditSessions.get(excerpt.path) ?? null
      : null;
    const editing = editingSession !== null;
    const excerptMood = String(excerpt.mood ?? "").trim();
    const excerptPalette = excerptMood ? lookupMoodPalette(this.getMoodPaletteMap(), excerptMood) : null;
    const card = parent.createEl("article", {
      cls: `zz-excerpt-card${excerptPalette ? " zz-mood-themed" : ""}${options.selected ? " is-selected" : ""}${editing ? " is-editing" : ""}`
    });
    if (excerptPalette) applyMoodPalettePair(card, excerptPalette);
    this.bindCardClick(card, () => {
      if (this.inlineEditExcerptPath === excerpt.path) return;
      if (this.inlineEditExcerptPath) {
        this.excerptEditSessions.discard(this.inlineEditExcerptPath);
        this.inlineEditExcerptPath = null;
      }
      options.onOpen();
    });

    const top = card.createDiv({ cls: "zz-excerpt-top" });
    if (sourceBook) {
      const source = top.createSpan({ cls: "zz-excerpt-source", text: sourceBook.name });
      source.title = sourceBook.name;
    } else {
      const tagsWrap = top.createDiv({ cls: "zz-excerpt-tags" });
      const tags = normalizeTagLabels(excerpt.tags).slice(0, 3);
      if (tags.length === 0) {
        tagsWrap.createSpan({ cls: "zz-mini-badge", text: t("center.excerpt.badge") });
      } else {
        for (const tag of tags) {
          this.renderTagPill(tagsWrap, tag, highlightTags.includes(tag));
        }
      }
    }

    const topRight = top.createDiv({ cls: "zz-excerpt-top-right" });
    if (editing) {
      topRight.createSpan({ cls: "zz-editing-pill", text: t("center.excerpt.editingPill") });
    }
    const actions = topRight.createDiv({
      cls: "zz-card-actions",
      attr: { role: "group", "aria-label": t("center.excerpt.cardActionsAria") }
    });
    const editBtn = iconButton(
      actions,
      editing ? t("center.excerpt.cancelInlineEdit") : t("center.excerpt.inlineEdit"),
      editing ? "x" : "pencil",
      (event) => {
      event.stopPropagation();
      this.toggleExcerptEditor(excerpt);
    });
    editBtn.addClass("zz-card-action-btn");
    if (editing) editBtn.addClass("is-active");
    if (!editing) {
      const deleteBtn = iconButton(actions, t("center.excerpt.deleteCardAria"), "trash", (event) => {
        event.stopPropagation();
        void this.openDeleteExcerptModal(excerpt);
      });
      deleteBtn.addClass("zz-card-action-btn", "zz-icon-btn-danger");
    }

    if (editing) {
      this.renderExcerptEditor(card, excerpt, editingSession);
      return;
    }

    text(card, excerpt.quote ?? "", "zz-quote-text zz-quote-clamp");
    if (excerpt.insight) {
      renderInsightCompact(card, excerpt.insight, { prefix: "✦ ", cls: "zz-insight-line zz-insight-clamp" });
    }
    if (options.showTagsRow && sourceBook) {
      const tags = normalizeTagLabels(excerpt.tags).slice(0, 3);
      if (tags.length > 0) {
        const tagsRow = card.createDiv({ cls: "zz-excerpt-tags zz-excerpt-card-tags" });
        for (const tag of tags) {
          this.renderTagPill(tagsRow, tag, highlightTags.includes(tag));
        }
      }
    }

    const footer = card.createDiv({ cls: "zz-excerpt-footer" });
    const place = localizedPlaceLabel(excerpt);
    footer.createSpan({ text: [place, excerpt.created].filter(Boolean).join(" · ") || "—" });

    const indicators = footer.createSpan({ cls: "zz-card-indicators" });
    const saved = this.notesData.get(excerpt.path);
    const thinking = this.thinkingDrafts.get(excerpt.path) ?? saved?.thinking;
    if (hasThinkingContent(thinking)) {
      const badge = indicators.createSpan({ cls: "zz-mini-badge is-done" });
      const badgeIcon = badge.createSpan();
      setIcon(badgeIcon, "brain");
      badge.createSpan({ text: t("center.excerpt.thoughtBadge") });
    }
    const review = saved?.review;
    if (review) {
      indicators.createSpan({ cls: "zz-mini-badge is-done", text: `★ ${review.score}` });
    }
  }

  private startExcerptEdit(excerpt: Excerpt, scope: "inline" | "detail"): void {
    const existing = this.excerptEditSessions.get(excerpt.path);
    if (existing?.saving) {
      new Notice(t("center.notice.excerptSaving"));
      return;
    }
    const requestId = ++this.editOpenSeq;
    if (existing) {
      this.activateExcerptEdit(excerpt, scope);
      return;
    }
    void this.plugin.excerpts.readExcerptEditSnapshot(excerpt.file).then((snapshot) => {
      if (this.closed || requestId !== this.editOpenSeq) return;
      const current = this.excerptEditSessions.get(excerpt.path);
      if (current?.saving) {
        new Notice(t("center.notice.excerptSaving"));
        return;
      }
      if (!current) this.excerptEditSessions.open(excerpt.path, snapshot);
      this.activateExcerptEdit(excerpt, scope);
    }).catch((error) => {
      if (this.closed || requestId !== this.editOpenSeq) return;
      new Notice(t("center.notice.excerptEditOpenFailed", { error: error instanceof Error ? error.message : String(error) }));
    });
  }

  private activateExcerptEdit(excerpt: Excerpt, scope: "inline" | "detail"): void {
    if (scope === "inline") {
      if (this.inlineEditExcerptPath && this.inlineEditExcerptPath !== excerpt.path) {
        this.excerptEditSessions.discard(this.inlineEditExcerptPath);
      }
      if (this.detailEditExcerptPath === excerpt.path) {
        // 同一摘抄的列表卡与详情编辑互斥，但共享同一草稿会话
        this.detailEditExcerptPath = null;
      }
      this.inlineEditExcerptPath = excerpt.path;
    } else {
      if (this.detailEditExcerptPath && this.detailEditExcerptPath !== excerpt.path) {
        this.excerptEditSessions.discard(this.detailEditExcerptPath);
      }
      if (this.inlineEditExcerptPath === excerpt.path) {
        this.inlineEditExcerptPath = null;
      }
      this.detailEditExcerptPath = excerpt.path;
    }
    this.render();
    this.focusByKey(`${scope}-quote:${excerpt.path}`);
  }

  private toggleExcerptEditor(excerpt: Excerpt): void {
    if (this.inlineEditExcerptPath === excerpt.path && this.excerptEditSessions.has(excerpt.path)) {
      this.cancelExcerptEdit(excerpt, "inline");
      return;
    }
    this.startExcerptEdit(excerpt, "inline");
  }

  private cancelExcerptEdit(excerpt: Excerpt, scope: "inline" | "detail" = "inline"): void {
    if (scope === "inline" && this.inlineEditExcerptPath === excerpt.path) {
      this.inlineEditExcerptPath = null;
    }
    if (scope === "detail" && this.detailEditExcerptPath === excerpt.path) {
      this.detailEditExcerptPath = null;
    }
    if (this.inlineEditExcerptPath !== excerpt.path && this.detailEditExcerptPath !== excerpt.path) {
      this.excerptEditSessions.discard(excerpt.path);
    }
    this.render();
  }

  private renderExcerptEditor(card: HTMLElement, excerpt: Excerpt, session: ExcerptEditSession): void {
    const panel = card.createDiv({ cls: "zz-inline-editor" });
    panel.addEventListener("click", (event) => event.stopPropagation());
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.cancelExcerptEdit(excerpt, "inline");
      } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        void this.commitExcerptEdit(excerpt, session, "inline");
      }
    });
    const draft = session.draft;

    const quoteField = panel.createDiv({ cls: "zz-field" });
    quoteField.createEl("label", { cls: "zz-field-label", text: t("center.excerpt.fieldQuote") });
    const quoteArea = quoteField.createEl("textarea", {
      cls: "zz-textarea",
      attr: { rows: "3", placeholder: t("center.excerpt.quotePlaceholder"), "data-zz-focus": `inline-quote:${excerpt.path}` }
    });
    quoteArea.value = draft.quote;
    quoteArea.addEventListener("input", () => {
      draft.quote = quoteArea.value;
    });

    const insightField = panel.createDiv({ cls: "zz-field" });
    insightField.createEl("label", { cls: "zz-field-label", text: t("excerptForm.insight") });
    const insightArea = insightField.createEl("textarea", {
      cls: "zz-textarea",
      attr: { rows: "3", placeholder: t("center.excerpt.insightPlaceholder"), "data-zz-focus": `inline-insight:${excerpt.path}` }
    });
    insightArea.value = draft.insight;
    insightArea.addEventListener("input", () => {
      draft.insight = insightArea.value;
    });

    this.renderExcerptMetaEditor(panel, excerpt, session, "inline", (patch) => {
      Object.assign(draft, patch);
    });

    const foot = panel.createDiv({ cls: "zz-inline-editor-foot" });
    foot.createSpan({ cls: "zz-inline-hint", text: t("center.excerpt.editorHint") });
    const actions = foot.createDiv({ cls: "zz-inline-actions" });
    const cancel = actions.createEl("button", { cls: "zz-btn zz-btn-sm", text: t("common.cancel") });
    cancel.addEventListener("click", (event) => {
      event.stopPropagation();
      this.cancelExcerptEdit(excerpt, "inline");
    });
    const save = actions.createEl("button", { cls: "zz-btn zz-btn-primary zz-btn-sm", text: t("center.common.save") });
    save.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.commitExcerptEdit(excerpt, session, "inline");
    });
  }

  /**
   * 列表卡与详情共用的保存流程：按会话与实际改动字段提交；
   * 冲突/失败时保留草稿，延迟返回时只清理仍匹配的当前会话，避免清掉新打开的草稿。
   */
  private async commitExcerptEdit(
    excerpt: Excerpt,
    session: ExcerptEditSession,
    scope: "inline" | "detail"
  ): Promise<void> {
    if (!this.excerptEditSessions.isCurrent(session) || session.saving) return;
    const validation = validateExcerptEditSession(session);
    if (!validation.ok) {
      new Notice(validation.message);
      this.focusByKey(`${scope}-${validation.field}:${excerpt.path}`);
      return;
    }
    const started = this.excerptEditSessions.beginSave(session);
    if (!started) return;
    const clearPointersForSession = (): void => {
      const currentPath = session.path;
      if (this.inlineEditExcerptPath === currentPath) this.inlineEditExcerptPath = null;
      if (this.detailEditExcerptPath === currentPath) this.detailEditExcerptPath = null;
    };
    if (validation.changes.changed.length === 0) {
      const result = this.excerptEditSessions.finishSave(session, {});
      if (result === "cleared") clearPointersForSession();
      new Notice(t("center.notice.excerptSaved"));
      if (!this.closed) this.render();
      return;
    }
    try {
      await this.plugin.excerpts.updateExcerptFields(
        excerpt.file,
        validation.changes.updates,
        { baseline: session.rawBaseline }
      );
      const result = this.excerptEditSessions.finishSave(session, validation.changes.updates);
      if (result === "kept-newer-draft") {
        new Notice(t("center.notice.excerptSavedNewerKept"));
        return;
      }
      if (result === "cleared") clearPointersForSession();
      new Notice(t("center.notice.excerptSaved"));
      if (!this.closed) this.render();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.excerptEditSessions.failSave(session, message);
      new Notice(t("center.notice.excerptSaveFailed", { message }));
    }
  }

  /**
   * 列表卡 / 摘抄详情共用的元数据编辑区：章节、页码、标签、心情。
   * 控件与新建摘抄弹窗对齐（数字输入、逗号标签、collectMoodOptions 下拉），
   * 用自适应网格在窄卡片内自动折行。
   */
  private renderExcerptMetaEditor(
    parent: HTMLElement,
    excerpt: Excerpt,
    session: ExcerptEditSession,
    scope: "inline" | "detail",
    onChange: (patch: Partial<ExcerptEditDraft>) => void
  ): void {
    const draft = session.draft;
    const grid = parent.createDiv({ cls: "zz-excerpt-meta-grid" });

    const chapterField = grid.createDiv({ cls: "zz-field" });
    chapterField.createEl("label", { cls: "zz-field-label", text: t("common.chapterLabel") });
    const chapterInput = chapterField.createEl("input", {
      cls: "zz-inline-input",
      attr: {
        type: "text",
        inputmode: "numeric",
        pattern: "[0-9]*",
        placeholder: t("center.excerpt.chapterPlaceholder"),
        "data-zz-focus": `${scope}-chapter:${excerpt.path}`
      }
    });
    chapterInput.value = draft.chapter;
    chapterInput.addEventListener("input", () => onChange({ chapter: chapterInput.value }));

    const pageField = grid.createDiv({ cls: "zz-field" });
    pageField.createEl("label", { cls: "zz-field-label", text: t("common.pageLabel") });
    const pageInput = pageField.createEl("input", {
      cls: "zz-inline-input",
      attr: {
        type: "text",
        inputmode: "numeric",
        pattern: "[0-9]*",
        placeholder: t("center.excerpt.pagePlaceholder"),
        "data-zz-focus": `${scope}-page:${excerpt.path}`
      }
    });
    pageInput.value = draft.page;
    pageInput.addEventListener("input", () => onChange({ page: pageInput.value }));

    const tagsField = grid.createDiv({ cls: "zz-field" });
    tagsField.createEl("label", { cls: "zz-field-label", text: t("excerptForm.tags") });
    const tagsInput = tagsField.createEl("input", {
      cls: "zz-inline-input",
      attr: {
        type: "text",
        placeholder: t("excerptForm.tags.placeholder"),
        "data-zz-focus": `${scope}-tags:${excerpt.path}`
      }
    });
    tagsInput.value = draft.tags;
    tagsInput.addEventListener("input", () => onChange({ tags: tagsInput.value }));

    const moodField = grid.createDiv({ cls: "zz-field" });
    moodField.createEl("label", { cls: "zz-field-label", text: t("excerptForm.mood") });
    const moodSelect = moodField.createEl("select", {
      cls: "zz-inline-input",
      attr: { "aria-label": t("excerptForm.mood"), "data-zz-focus": `${scope}-mood:${excerpt.path}` }
    });
    moodSelect.createEl("option", { text: t("excerptForm.moodNone"), attr: { value: "" } });
    const moodOptions = collectExcerptEditMoodOptions(
      this.plugin.settings.moods,
      this.plugin.excerpts.listExcerpts(),
      draft.mood || excerpt.mood
    );
    for (const mood of moodOptions) {
      moodSelect.createEl("option", { text: mood, attr: { value: mood } });
    }
    moodSelect.value = draft.mood;
    if (moodSelect.value !== draft.mood) moodSelect.value = "";
    moodSelect.addEventListener("change", () => onChange({ mood: moodSelect.value }));

    const legacyWarnings = getExcerptEditLegacyWarnings(session.rawBaseline, draft);
    if (legacyWarnings.length > 0) {
      parent.createDiv({
        cls: "zz-excerpt-legacy-hint",
        text: legacyWarnings.join(t("center.excerpt.legacySeparator"))
      });
    }
  }

  // ============ 摘抄删除（列表卡 / Master-Detail / 独立详情共用确认弹窗） ============

  private async openDeleteExcerptModal(excerpt: Excerpt): Promise<void> {
    const book = excerpt.bookKey ? this.plugin.books.getBookByKey(excerpt.bookKey) : null;
    const cached = this.notesData.get(excerpt.path);
    let thinking = cached?.thinking ?? null;
    let review = cached?.review ?? null;
    try {
      const notes = await this.plugin.excerpts.readExcerptNotes(excerpt.file);
      thinking = notes.thinking;
      review = notes.review;
    } catch {
      // 正文读取失败时沿用已有缓存，仅展示仍可确认的原文 / 感悟信息
    }
    if (this.closed) return;
    new DeleteExcerptModal(this.plugin, {
      excerpt,
      book,
      thinking,
      review,
      onConfirm: () => this.deleteExcerpt(excerpt)
    }).open();
  }

  private buildDeletionPlan(excerpt: Excerpt): ExcerptDeletionPlan {
    const allExcerpts = this.plugin.excerpts.listExcerpts();
    const allPaths = allExcerpts.map((item) => item.path);
    const inExploreContext = this.mode === "explore"
      || (this.mode === "excerpt-detail" && this.excerptReturnTo === "explore");
    const filteredPaths = inExploreContext
      ? exploreSiblingExcerpts(
          allExcerpts,
          this.plugin.books.listBooks(),
          this.exploreSelection(),
          this.exploreFilters()
        ).map((item) => item.path)
      : filterExcerpts(allExcerpts, {
          query: this.excerptSearch,
          bookFilter: this.excerptBookFilter,
          moodFilter: this.excerptMoodFilter
        }).map((item) => item.path);
    const sourceBook = excerpt.bookKey ? this.plugin.books.getBookByKey(excerpt.bookKey) : null;
    const bookPaths = sourceBook
      ? allExcerpts.filter((item) => item.bookKey === sourceBook.bookKey).map((item) => item.path)
      : [];
    return planExcerptDeletion({
      mode: this.mode,
      selectedPath: this.selectedExcerptPath,
      deletedPath: excerpt.path,
      returnTo: this.excerptReturnTo,
      hasSourceBook: Boolean(sourceBook),
      allPaths,
      filteredPaths,
      bookPaths
    });
  }

  private async deleteExcerpt(excerpt: Excerpt): Promise<boolean> {
    const path = excerpt.path;
    const wasSelected = this.selectedExcerptPath === path;
    const plan = this.buildDeletionPlan(excerpt);
    this.plugin.imports.beginInPluginDelete(path);
    try {
      await this.plugin.excerpts.deleteExcerpt(excerpt.file);
    } catch (error) {
      this.plugin.imports.endInPluginDelete(path);
      new Notice(t("center.notice.deleteFailed", { error: error instanceof Error ? error.message : String(error) }));
      return false;
    }
    try {
      await this.plugin.imports.recordDeletedCard(path, "glean-delete");
    } catch (error) {
      new Notice(t("center.notice.deleteLedgerFailed", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      this.plugin.imports.endInPluginDelete(path);
    }
    if (this.closed) return true;
    this.applyExcerptDeleted(path, plan, wasSelected);
    new Notice(t("center.notice.movedToTrash"));
    this.render();
    return true;
  }

  /** 删除后清理被删卡片自身的状态；编辑他卡的草稿与编辑态保持不变。 */
  private applyExcerptDeleted(deletedPath: string, plan: ExcerptDeletionPlan, wasSelected: boolean): void {
    this.invalidateExcerptCache(deletedPath);
    this.reviewInFlight.delete(deletedPath);
    if (this.inlineEditExcerptPath === deletedPath) this.inlineEditExcerptPath = null;
    if (this.detailEditExcerptPath === deletedPath) this.detailEditExcerptPath = null;
    this.excerptEditSessions.discard(deletedPath);
    if (this.editingThinkingPath === deletedPath) this.editingThinkingPath = null;
    this.thinkingDrafts.delete(deletedPath);
    if (wasSelected) {
      if (this.detailEditExcerptPath) this.excerptEditSessions.discard(this.detailEditExcerptPath);
      this.detailEditExcerptPath = null;
      this.resetThinkingGuidanceState();
      this.selectedExcerptPath = plan.selectedPath;
      this.pendingExcerptPath = null;
    } else if (this.selectedExcerptPath === deletedPath) {
      this.selectedExcerptPath = plan.selectedPath;
    } else if (this.guidance.excerptPath === deletedPath) {
      this.resetThinkingGuidanceState();
    }
    if (this.pendingExcerptPath === deletedPath) this.pendingExcerptPath = null;
    this.mode = plan.mode;
  }

  // ============ 摘抄详情：信息卡 / 思考卡片 / 教练点评 ============

  private renderExcerptInfoCard(parent: HTMLElement, excerpt: Excerpt): void {
    const sourceBook = excerpt.bookKey ? this.plugin.books.getBookByKey(excerpt.bookKey) : null;
    const excerptMood = String(excerpt.mood ?? "").trim();
    const excerptPalette = excerptMood ? lookupMoodPalette(this.getMoodPaletteMap(), excerptMood) : null;
    const card = section(parent, `zz-excerpt-hero-card${excerptPalette ? " zz-mood-themed" : ""}`);
    if (excerptPalette) applyMoodPalettePair(card, excerptPalette);
    const head = card.createDiv({ cls: "zz-card-head zz-excerpt-info-head" });

    if (sourceBook) {
      const link = head.createEl("button", {
        cls: "zz-book-link-btn",
        attr: { title: t("center.excerptInfo.bookLinkTitle") }
      });
      const linkIcon = link.createSpan();
      setIcon(linkIcon, "book-open");
      link.createSpan({ text: sourceBook.name });
      link.addEventListener("click", () => {
        this.selectedBookKey = sourceBook.bookKey || null;
        this.selectedBookPath = sourceBook.path;
        this.pendingBookPath = null;
        this.mode = "book-detail";
        this.resetDetailState();
        this.render();
      });
    } else {
      head.createSpan();
    }

    const metaGroup = head.createDiv({ cls: "zz-excerpt-meta-group" });
    for (const tag of normalizeTagLabels(excerpt.tags)) {
      this.renderTagPill(metaGroup, tag);
    }
    const detailSession = this.detailEditExcerptPath === excerpt.path
      ? this.excerptEditSessions.get(excerpt.path) ?? null
      : null;
    const detailEditing = detailSession !== null;
    const editBtn = iconButton(
      metaGroup,
      detailEditing ? t("center.excerpt.cancelEdit") : t("center.excerptInfo.editAria"),
      detailEditing ? "x" : "pencil",
      () => this.toggleDetailExcerptEdit(excerpt)
    );
    if (detailEditing) editBtn.addClass("is-active");

    if (detailEditing && detailSession) {
      const draft = detailSession.draft;
      const fields = card.createDiv({ cls: "zz-field-grid" });
      const quoteField = fields.createDiv({ cls: "zz-field" });
      quoteField.createEl("label", { cls: "zz-field-label", text: t("center.excerpt.fieldQuote") });
      const quoteInput = quoteField.createEl("textarea", {
        cls: "zz-textarea",
        attr: { rows: "4", placeholder: t("center.excerpt.quotePlaceholder"), "data-zz-focus": `detail-quote:${excerpt.path}` }
      });
      quoteInput.value = draft.quote;
      quoteInput.addEventListener("input", () => {
        draft.quote = quoteInput.value;
      });

      const insightField = fields.createDiv({ cls: "zz-field" });
      insightField.createEl("label", { cls: "zz-field-label", text: t("excerptForm.insight") });
      const insightInput = insightField.createEl("textarea", {
        cls: "zz-textarea",
        attr: { rows: "2", placeholder: t("center.excerpt.insightPlaceholder"), "data-zz-focus": `detail-insight:${excerpt.path}` }
      });
      insightInput.value = draft.insight;
      insightInput.addEventListener("input", () => {
        draft.insight = insightInput.value;
      });

      this.renderExcerptMetaEditor(fields, excerpt, detailSession, "detail", (patch) => {
        Object.assign(draft, patch);
      });

      const actions = card.createDiv({ cls: "zz-detail-actions" });
      const cancel = actions.createEl("button", { cls: "zz-btn zz-btn-sm", text: t("common.cancel") });
      cancel.addEventListener("click", () => {
        this.cancelExcerptEdit(excerpt, "detail");
      });
      const save = actions.createEl("button", { cls: "zz-btn zz-btn-primary zz-btn-sm", text: t("center.common.save") });
      save.addEventListener("click", () => void this.commitExcerptEdit(excerpt, detailSession, "detail"));
      return;
    }

    card.createDiv({ cls: "zz-detail-divider" });
    text(card, excerpt.quote ?? "", "zz-hero-quote");
    const place = localizedPlaceLabel(excerpt);
    const metaLine = card.createDiv({ cls: "zz-excerpt-meta-line" });
    metaLine.createSpan({ text: place });
    metaLine.createSpan({ text: excerpt.created ?? "" });
    if (excerpt.insight) {
      renderInsightRich(card, excerpt.insight, {
        prefix: "✦ ",
        multiLineHeading: t("center.excerptInfo.insightHeading"),
        cls: "zz-insight-line zz-insight-rich"
      });
    }
  }

  private toggleDetailExcerptEdit(excerpt: Excerpt): void {
    if (this.detailEditExcerptPath === excerpt.path && this.excerptEditSessions.has(excerpt.path)) {
      this.cancelExcerptEdit(excerpt, "detail");
      return;
    }
    this.startExcerptEdit(excerpt, "detail");
  }

  /**
   * 异步加载摘抄的思考卡片与教练点评。
   * 按 mtime 判断缓存是否仍新鲜；loading 期间去重，error 状态不自动重试也不落入空卡，
   * 只有用户点击「重试」才重新读取。
   */
  private ensureExcerptNotes(excerpt: Excerpt, options: { retry?: boolean } = {}): void {
    const path = excerpt.path;
    const currentMtime = readFileMtime(excerpt.file);
    const state = this.notesStates.get(path);
    const hasDraft = this.thinkingDrafts.has(path);
    const decision = decideExcerptNotesLoad(state, currentMtime, {
      retry: options.retry ?? false,
      hasUnsavedDraft: hasDraft
    });
    if (decision !== "load") return;

    const hadDraftConflict = hasExcerptDraftConflict(hasDraft, state?.mtime ?? null, currentMtime);
    const requestId = ++this.notesLoadSeq;
    this.notesStates.set(path, { status: "loading", mtime: currentMtime, requestId });
    void this.plugin.excerpts.readExcerptNotes(excerpt.file).then(({ thinking, review }) => {
      if (this.closed) return;
      if (this.notesStates.get(path)?.requestId !== requestId) return;
      this.notesData.set(path, { thinking, review });
      this.notesStates.set(path, { status: "loaded", mtime: currentMtime, requestId });
      if (hadDraftConflict) {
        new Notice(t("center.notice.externalUpdateReloaded"));
      }
      this.render();
    }).catch((error) => {
      if (this.closed) return;
      if (this.notesStates.get(path)?.requestId !== requestId) return;
      this.notesData.delete(path);
      this.notesStates.set(path, {
        status: "error",
        mtime: currentMtime,
        requestId,
        error: error instanceof Error ? error.message : String(error)
      });
      this.render();
    });
  }

  private notesStatus(path: string): NotesLoadStatus {
    return this.notesStates.get(path)?.status ?? "loading";
  }

  private renderNotesLoadError(parent: HTMLElement, excerpt: Excerpt, message: string): void {
    const box = parent.createDiv({ cls: "zz-notes-error" });
    box.createDiv({ cls: "zz-ai-error-text", text: t("center.notes.loadFailed", { message }) });
    iconTextButton(box, t("center.common.retry"), "refresh-cw", () => {
      this.ensureExcerptNotes(excerpt, { retry: true });
      this.render();
    }, { small: true });
    if (this.thinkingDrafts.has(excerpt.path)) {
      box.createDiv({ cls: "zz-thinking-hint", text: t("center.notes.draftKept") });
    }
  }

  private renderThinkingCard(parent: HTMLElement, excerpt: Excerpt): void {
    this.ensureExcerptNotes(excerpt);
    const path = excerpt.path;
    const state = this.notesStates.get(path);
    const status = state?.status ?? "loading";
    const data = this.notesData.get(path);
    const editing = status === "loaded" && this.editingThinkingPath === path;
    const draft = editing ? this.thinkingDrafts.get(path) : undefined;
    const draftDirty = Boolean(editing && draft && data && isThinkingDraftDirty(draft, data.thinking));
    const hasContent = Boolean(data && hasThinkingContent(data.thinking));

    const card = section(parent);
    const head = card.createDiv({ cls: "zz-card-head" });
    const titleGroup = head.createDiv({ cls: "zz-card-head-title" });
    const brain = titleGroup.createSpan();
    setIcon(brain, "brain");
    titleGroup.createSpan({ text: t("center.thinking.title") });
    let statusBadge: HTMLElement | null = null;
    if (status === "loading") {
      statusBadge = titleGroup.createSpan({ cls: "zz-mini-badge", text: t("center.thinking.badgeLoading") });
    } else if (status === "error") {
      statusBadge = titleGroup.createSpan({ cls: "zz-mini-badge is-error", text: t("center.thinking.badgeError") });
    } else {
      statusBadge = titleGroup.createSpan({
        cls: `zz-mini-badge${editing ? (draftDirty ? " is-warn" : " is-active") : " is-done"}`,
        text: editing
          ? (draftDirty ? t("center.thinking.badgeUnsaved") : t("center.thinking.badgeEditing"))
          : t("center.thinking.badgeSaved")
      });
    }

    // 空态主入口由下方「开始填写」承担，右上角不再重复渲染铅笔编辑按钮；编辑态与已填写展示态保留。
    if (status === "loaded" && data && (editing || hasContent)) {
      const editBtn = iconButton(
        head,
        editing ? t("center.excerpt.cancelEdit") : t("center.thinking.editAria"),
        editing ? "x" : "pen-line",
        () => {
          this.toggleThinkingEditing(excerpt);
        }
      );
      if (editing) editBtn.addClass("is-active");
    }

    if (status === "loading") {
      card.createDiv({ cls: "zz-coach-loading", text: t("center.notes.loading") });
      return;
    }
    if (status === "error" || !isExcerptNotesReady(status)) {
      this.renderNotesLoadError(card, excerpt, state?.error ?? t("center.notes.notReady"));
      return;
    }
    if (!data) {
      this.renderNotesLoadError(card, excerpt, t("center.notes.cacheMissing"));
      return;
    }

    if (editing) {
      const editDraft = draft ?? { ...data.thinking };
      if (!draft) this.thinkingDrafts.set(path, editDraft);
      this.ensureGuidancePath(path);
      const starterSlot = card.createDiv({ cls: "zz-starter-slot" });
      this.thinkingUi = {
        path,
        statusBadge,
        starterSlot,
        fields: {}
      };
      this.renderThinkingFields(card, excerpt, editDraft);
      if (!isAiConfigEnabled(this.plugin.settings.aiModel)) {
        this.renderThinkingAiDisabledNote(card);
      }
      const actions = card.createDiv({ cls: "zz-detail-actions" });
      const cancel = actions.createEl("button", { cls: "zz-btn zz-btn-sm", text: t("common.cancel") });
      cancel.addEventListener("click", () => {
        this.editingThinkingPath = null;
        this.thinkingDrafts.delete(path);
        this.resetThinkingGuidanceState();
        this.render();
      });
      const save = actions.createEl("button", { cls: "zz-btn zz-btn-primary zz-btn-sm", text: t("center.thinking.save") });
      save.addEventListener("click", () => void this.saveThinking(excerpt));
      this.syncStarterUi(excerpt);
      return;
    }

    this.renderThinkingDisplay(card, excerpt, data.thinking);
  }

  private toggleThinkingEditing(excerpt: Excerpt): void {
    const path = excerpt.path;
    if (!isExcerptNotesReady(this.notesStates.get(path)?.status)) return;
    if (this.editingThinkingPath === path) {
      this.editingThinkingPath = null;
      this.thinkingDrafts.delete(path);
      this.resetThinkingGuidanceState();
      this.render();
      return;
    }
    const data = this.notesData.get(path);
    if (!data) return;
    this.editingThinkingPath = path;
    if (!this.thinkingDrafts.has(path)) {
      this.thinkingDrafts.set(path, { ...data.thinking });
    }
    this.resetThinkingGuidanceState();
    this.render();
  }

  private startThinkingWithStarter(excerpt: Excerpt): void {
    const path = excerpt.path;
    if (!isExcerptNotesReady(this.notesStates.get(path)?.status)) return;
    const data = this.notesData.get(path);
    if (!data) return;
    this.editingThinkingPath = path;
    if (!this.thinkingDrafts.has(path)) {
      this.thinkingDrafts.set(path, { ...data.thinking });
    }
    this.resetThinkingGuidanceState();
    this.render();
    void this.requestStarterGuidance(excerpt);
  }

  /** 展示态：思考路径在前，最终解释落在最底；主题在标题旁。 */
  private renderThinkingDisplay(parent: HTMLElement, excerpt: Excerpt, draft: ThinkingCard): void {
    if (!hasThinkingContent(draft)) {
      const emptyRow = parent.createDiv({ cls: "zz-thinking-empty-row" });
      emptyRow.createSpan({
        cls: "zz-thinking-empty-text",
        text: t("center.thinking.emptyText")
      });
      const emptyActions = emptyRow.createDiv({ cls: "zz-thinking-empty-actions" });
      if (isAiConfigEnabled(this.plugin.settings.aiModel)) {
        const promptBtn = iconTextButton(emptyActions, t("center.thinking.startWithPrompt"), "compass", () => {
          this.startThinkingWithStarter(excerpt);
        }, { small: true });
        promptBtn.setAttribute("data-start-with-prompt", "1");
      }
      const startBtn = iconTextButton(emptyActions, t("center.thinking.start"), "pencil", () => {
        this.toggleThinkingEditing(excerpt);
      }, { primary: true, small: true });
      startBtn.setAttribute("data-thinking-start", "1");
      return;
    }

    const topic = draft.topic.trim();
    if (topic) {
      parent.createDiv({ cls: "zz-topic-caption", text: topic });
    }

    const steps = THINKING_FIELDS
      .filter((field) => field.key !== "topic" && field.key !== "final")
      .map((field) => ({ label: thinkingFieldLabel(field.key), value: draft[field.key].trim() }))
      .filter((step) => step.value !== "");

    if (steps.length > 0) {
      const path = parent.createDiv({ cls: "zz-path-list" });
      for (const step of steps) {
        const node = path.createDiv({ cls: "zz-path-step" });
        const rail = node.createDiv({ cls: "zz-path-rail" });
        rail.createSpan({ cls: "zz-path-dot" });
        const body = node.createDiv({ cls: "zz-path-content" });
        body.createDiv({ cls: "zz-path-label", text: step.label });
        body.createDiv({ cls: "zz-path-val", text: step.value });
      }
    }

    const finalText = draft.final.trim();
    if (finalText) {
      const finalBox = parent.createDiv({ cls: "zz-final-box" });
      const label = finalBox.createDiv({ cls: "zz-final-label" });
      const iconEl = label.createSpan();
      setIcon(iconEl, "circle-check");
      label.createSpan({ text: thinkingFieldLabel("final") });
      finalBox.createDiv({ cls: "zz-final-text", text: finalText });
    } else {
      text(parent, t("center.thinking.finalMissing"), "zz-thinking-hint");
    }
  }

  /** 六个思考字段（编辑态）：各节标题前语义 icon 即为隐藏 AI 入口，右侧完全留白。 */
  private renderThinkingFields(parent: HTMLElement, excerpt: Excerpt, draft: ThinkingCard): void {
    const fields = parent.createDiv({ cls: "zz-field-grid" });
    for (const field of THINKING_FIELDS) {
      const fieldEl = fields.createDiv({ cls: "zz-field", attr: { "data-field-wrap": field.key } });
      this.renderThinkingField(fieldEl, excerpt, draft, field.key);
    }
  }

  private renderThinkingAiDisabledNote(parent: HTMLElement): void {
    const note = parent.createDiv({ cls: "zz-ai-disabled-note" });
    const left = note.createSpan({ cls: "zz-ai-disabled-left" });
    const iconEl = left.createSpan({ cls: "zz-ai-inline-icon" });
    setIcon(iconEl, "sliders");
    left.createSpan({ text: t("center.thinking.aiDisabledMsg") });
    const linkBtn = note.createEl("button", {
      cls: "zz-link-btn",
      attr: { type: "button", "data-go-settings": "1" }
    });
    const settingsIcon = linkBtn.createSpan({ cls: "zz-ai-inline-icon" });
    setIcon(settingsIcon, "settings");
    linkBtn.createSpan({ text: t("center.thinking.aiDisabledLink") });
    linkBtn.addEventListener("click", () => {
      void this.plugin.openSettings();
    });
  }

  private renderThinkingField(
    fieldEl: HTMLElement,
    excerpt: Excerpt,
    draft: ThinkingCard,
    key: ThinkingFieldKey
  ): void {
    const field = THINKING_FIELDS.find((item) => item.key === key);
    if (!field) return;
    const icons = THINKING_FIELD_ICONS[key];
    const aiEnabled = isAiConfigEnabled(this.plugin.settings.aiModel);
    const inputId = `zz-thinking-${this.viewInstanceId}-${key}`;

    const head = fieldEl.createDiv({ cls: "zz-field-head" });
    const titleWrap = head.createDiv({ cls: "zz-field-title-wrap" });

    let triggerBtn: HTMLButtonElement | null = null;
    if (aiEnabled) {
      triggerBtn = titleWrap.createEl("button", {
        cls: "zz-title-icon-btn",
        attr: {
          type: "button",
          "data-guidance-trigger": key
        }
      });
      triggerBtn.addEventListener("click", () => {
        this.handleFieldTriggerClick(excerpt, key);
      });
    } else {
      const staticIcon = titleWrap.createSpan({
        cls: "zz-field-icon",
        attr: { "aria-hidden": "true" }
      });
      setIcon(staticIcon, icons.field);
    }

    const label = titleWrap.createEl("label", {
      cls: "zz-field-label",
      attr: { for: inputId }
    });
    label.createSpan({ cls: "zz-field-title-zh", text: thinkingFieldLabel(key) });
    if (getCurrentLocale() === "zh") {
      label.createSpan({ cls: "zz-field-en", text: `· ${field.title}` });
    }

    const suggestionSlot = fieldEl.createDiv({
      cls: "zz-ai-suggestion-slot",
      attr: { "data-guidance-panel-slot": key }
    });
    const stickySlot = fieldEl.createDiv({
      cls: "zz-sticky-slot",
      attr: { "data-sticky-slot": key }
    });

    const areaCls = key === "topic"
      ? "zz-textarea is-topic"
      : key === "final"
        ? "zz-textarea is-final"
        : "zz-textarea";
    const textarea = fieldEl.createEl("textarea", {
      cls: areaCls,
      attr: {
        id: inputId,
        rows: key === "topic" ? "1" : key === "final" ? "3" : "2",
        placeholder: thinkingFieldHint(key),
        "data-field": key,
        "data-zz-focus": `thinking:${excerpt.path}:${key}`
      }
    });
    textarea.value = draft[key];
    textarea.addEventListener("input", () => {
      const current = this.thinkingDrafts.get(excerpt.path);
      if (!current) return;
      current[key] = textarea.value;
      this.thinkingDrafts.set(excerpt.path, current);
      this.syncFieldPlaceholder(excerpt, key, textarea);
      this.syncThinkingDraftIndicators(excerpt);
    });

    if (!this.thinkingUi || this.thinkingUi.path !== excerpt.path) {
      this.thinkingUi = {
        path: excerpt.path,
        statusBadge: null,
        starterSlot: null,
        fields: {}
      };
    }
    this.thinkingUi.fields[key] = {
      key,
      trigger: triggerBtn,
      slot: suggestionSlot,
      stickySlot,
      textarea
    };

    if (triggerBtn) this.syncFieldTriggerButton(triggerBtn, excerpt, key);
    this.renderGuidancePanel(suggestionSlot, excerpt, key);
    this.renderStickyNote(stickySlot, excerpt, key);
    this.syncFieldPlaceholder(excerpt, key, textarea);
  }

  private ensureGuidancePath(path: string): void {
    if (this.guidance.excerptPath !== path) {
      this.resetThinkingGuidanceState();
      this.guidance.excerptPath = path;
    }
  }

  private resetThinkingGuidanceState(): void {
    this.guidanceRequestSeq += 1;
    this.guidance = createEmptyThinkingGuidanceState();
  }

  private cancelInFlightThinkingGuidance(): void {
    for (const field of THINKING_FIELDS) {
      const state = this.guidance.fields[field.key];
      if (!state.busy) continue;
      state.busy = false;
      state.requestId = ++this.guidanceRequestSeq;
      const hasContent = Boolean(
        (state.topics && state.topics.length > 0)
        || (state.items && state.items.length > 0)
        || (state.analogies && state.analogies.length > 0)
        || (state.checks && state.checks.length > 0)
        || state.error
      );
      if (!hasContent) state.open = false;
    }
    if (this.guidance.starter.busy) {
      this.guidance.starter.busy = false;
      this.guidance.starter.requestId = ++this.guidanceRequestSeq;
      if (this.guidance.starter.items.length === 0 && !this.guidance.starter.error) {
        this.guidance.starter.open = false;
      }
    }
  }

  private buildThinkingGuidanceInput(excerpt: Excerpt, draft?: ThinkingCard): ThinkingGuidanceInput {
    const current = draft
      ?? this.thinkingDrafts.get(excerpt.path)
      ?? this.notesData.get(excerpt.path)?.thinking
      ?? EMPTY_THINKING_CARD;
    const books = typeof this.plugin.books.listBooks === "function" ? this.plugin.books.listBooks() : [];
    const excerpts = typeof this.plugin.excerpts.listExcerpts === "function" ? this.plugin.excerpts.listExcerpts() : [];
    return {
      excerpt,
      card: { ...current },
      books,
      excerpts
    };
  }

  private handleFieldTriggerClick(excerpt: Excerpt, key: ThinkingFieldKey): void {
    if (!isAiConfigEnabled(this.plugin.settings.aiModel)) {
      new Notice(t("center.notice.aiCoachDisabled"));
      return;
    }
    this.ensureGuidancePath(excerpt.path);
    const state = this.guidance.fields[key];
    if (state.busy) return;
    if (state.open) {
      this.closeFieldGuidancePanel(excerpt, key, false);
      return;
    }
    void this.requestFieldGuidance(excerpt, key);
  }

  private closeFieldGuidancePanel(excerpt: Excerpt, key: ThinkingFieldKey, focusTrigger = false): void {
    if (this.guidance.excerptPath !== excerpt.path) return;
    const state = this.guidance.fields[key];
    state.open = false;
    state.busy = false;
    state.error = null;
    state.requestId = ++this.guidanceRequestSeq;
    this.syncFieldGuidanceUi(excerpt, key);
    if (focusTrigger) {
      const ui = this.thinkingUi?.path === excerpt.path ? this.thinkingUi.fields[key] : undefined;
      ui?.trigger?.focus({ preventScroll: true });
    }
  }

  private syncFieldTriggerButton(button: HTMLButtonElement, excerpt: Excerpt, key: ThinkingFieldKey): void {
    const activeForPath = this.guidance.excerptPath === excerpt.path;
    const state = activeForPath ? this.guidance.fields[key] : null;
    const open = Boolean(state?.open);
    const busy = Boolean(state?.busy);
    const icons = THINKING_FIELD_ICONS[key];
    const actionLabel = thinkingFieldActionLabel(key);

    button.disabled = false;
    button.setAttribute("data-tip", busy ? t("center.thinking.aiLoadingShort") : actionLabel);
    button.setAttribute("aria-label", t("center.thinking.fieldActionAria", {
      label: thinkingFieldLabel(key),
      action: actionLabel
    }));
    button.setAttribute("aria-expanded", open ? "true" : "false");
    button.toggleClass("is-open", open);
    button.toggleClass("is-busy", busy);
    if (busy) {
      button.setAttribute("aria-busy", "true");
      button.setAttribute("aria-disabled", "true");
    } else {
      button.removeAttribute("aria-busy");
      button.removeAttribute("aria-disabled");
    }

    button.empty();
    const glyph = button.createSpan({ cls: busy ? "zz-title-icon-glyph zz-spin" : "zz-title-icon-glyph" });
    setIcon(glyph, busy ? "loader" : icons.field);
    if (open && !busy) {
      button.createSpan({ cls: "zz-title-active-dot", attr: { "aria-hidden": "true" } });
    }
  }

  private syncFieldPlaceholder(excerpt: Excerpt, key: ThinkingFieldKey, textarea: HTMLTextAreaElement): void {
    const aiEnabled = isAiConfigEnabled(this.plugin.settings.aiModel);
    const sticky = aiEnabled && this.guidance.excerptPath === excerpt.path
      ? this.guidance.stickies[key]
      : undefined;
    const currentText = (this.thinkingDrafts.get(excerpt.path)?.[key] ?? textarea.value).trim();
    textarea.placeholder = sticky?.start && currentText === ""
      ? sticky.start
      : thinkingFieldHint(key);
  }

  private syncFieldGuidanceUi(excerpt: Excerpt, key: ThinkingFieldKey): void {
    if (this.closed) return;
    const cardUi = this.thinkingUi;
    if (!cardUi || cardUi.path !== excerpt.path) return;
    const fieldUi = cardUi.fields[key];
    if (!fieldUi) return;
    if (fieldUi.trigger) this.syncFieldTriggerButton(fieldUi.trigger, excerpt, key);
    this.renderGuidancePanel(fieldUi.slot, excerpt, key);
    this.renderStickyNote(fieldUi.stickySlot, excerpt, key);
    this.syncFieldPlaceholder(excerpt, key, fieldUi.textarea);
  }

  private syncThinkingDraftIndicators(excerpt: Excerpt): void {
    if (this.closed) return;
    const cardUi = this.thinkingUi;
    if (!cardUi || cardUi.path !== excerpt.path) return;
    const draft = this.thinkingDrafts.get(excerpt.path);
    const saved = this.notesData.get(excerpt.path)?.thinking;
    if (cardUi.statusBadge && draft && saved) {
      const dirty = isThinkingDraftDirty(draft, saved);
      cardUi.statusBadge.toggleClass("is-warn", dirty);
      cardUi.statusBadge.toggleClass("is-active", !dirty);
      cardUi.statusBadge.setText(dirty ? t("center.thinking.badgeUnsaved") : t("center.thinking.badgeEditing"));
    }
    this.syncStarterUi(excerpt);
    if (
      this.guidance.excerptPath === excerpt.path
      && this.guidance.fields.final.open
      && !this.guidance.fields.final.busy
      && !this.guidance.fields.final.error
    ) {
      const finalFieldUi = cardUi.fields.final;
      if (finalFieldUi) {
        const emptyFinal = !(draft?.final ?? "").trim();
        const existingTip = finalFieldUi.slot.querySelector('[data-check-empty-tip="1"]');
        if (emptyFinal !== Boolean(existingTip)) {
          this.renderGuidancePanel(finalFieldUi.slot, excerpt, "final");
        }
      }
    }
  }

  private renderGuidanceSkeleton(parent: HTMLElement, count: number, compact: boolean): void {
    const stack = parent.createDiv({ cls: "zz-skeleton-stack", attr: { "aria-hidden": "true" } });
    for (let i = 0; i < count; i += 1) {
      if (compact) {
        const card = stack.createDiv({ cls: "zz-skeleton-card is-compact" });
        card.createDiv({ cls: "zz-skel-dot" });
        card.createDiv({ cls: "zz-skel-line w-58" });
      } else {
        const card = stack.createDiv({ cls: "zz-skeleton-card" });
        const head = card.createDiv({ cls: "zz-skel-head" });
        head.createDiv({ cls: "zz-skel-dot" });
        head.createDiv({ cls: "zz-skel-line w-26" });
        card.createDiv({ cls: "zz-skel-line w-92" });
        card.createDiv({ cls: "zz-skel-line w-70" });
      }
    }
  }

  private renderGuidancePanel(slot: HTMLElement, excerpt: Excerpt, key: ThinkingFieldKey): void {
    slot.empty();
    if (!isAiConfigEnabled(this.plugin.settings.aiModel)) return;
    if (this.guidance.excerptPath !== excerpt.path) return;
    const state = this.guidance.fields[key];
    if (!state.open) return;

    const icons = THINKING_FIELD_ICONS[key];
    const isLoading = state.busy;
    const isError = !isLoading && Boolean(state.error);
    const panel = slot.createDiv({
      cls: isError ? "zz-ai-suggestions zz-ai-error" : "zz-ai-suggestions",
      attr: { "data-panel": key }
    });

    const head = panel.createDiv({ cls: "zz-ai-sug-head" });
    const labelGroup = head.createDiv({ cls: "zz-ai-sug-label" });
    const headIcon = labelGroup.createSpan({ cls: isLoading ? "zz-ai-inline-icon zz-spin" : "zz-ai-inline-icon" });
    setIcon(headIcon, isLoading ? "loader" : isError ? "alert-triangle" : icons.panel);

    let progressTextEl: HTMLElement | null = null;
    if (key === "topic") {
      labelGroup.createSpan({ text: t("center.thinking.panelTopicTitle") });
      labelGroup.createSpan({ cls: "zz-ai-sug-sub", text: `· ${t("center.thinking.panelFillSub")}` });
    } else if (key === "analogy") {
      labelGroup.createSpan({ text: t("center.thinking.panelAnalogyTitle") });
      labelGroup.createSpan({ cls: "zz-ai-sug-sub", text: `· ${t("center.thinking.panelFillSub")}` });
    } else if (key === "final") {
      labelGroup.createSpan({ text: t("center.thinking.panelCheckTitle") });
      if (!isLoading && !isError && state.checks && state.checks.length > 0) {
        const done = state.checks.filter((_, idx) => Boolean(state.checked[idx])).length;
        const pill = labelGroup.createSpan({ cls: "zz-progress-pill", attr: { "data-check-progress": "1" } });
        const pillIcon = pill.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(pillIcon, "circle-check");
        progressTextEl = pill.createSpan({
          text: t("center.thinking.panelCheckCount", { done, total: state.checks.length })
        });
      }
    } else {
      labelGroup.createSpan({ text: t("center.thinking.panelGuideTitle") });
    }

    const actions = head.createDiv({ cls: "zz-ai-sug-actions" });
    if (!isLoading && !isError) {
      const refreshBtn = actions.createEl("button", {
        cls: "zz-ai-mini-action",
        attr: {
          type: "button",
          title: t("center.thinking.refresh"),
          "data-guidance-refresh": key
        }
      });
      const refreshIcon = refreshBtn.createSpan({ cls: "zz-ai-inline-icon" });
      setIcon(refreshIcon, "refresh-cw");
      refreshBtn.createSpan({ text: t("center.thinking.refresh") });
      refreshBtn.addEventListener("click", () => {
        void this.requestFieldGuidance(excerpt, key, { refresh: true });
      });
    }
    const closeBtn = iconButton(actions, t("center.common.close"), "x", () => {
      this.closeFieldGuidancePanel(excerpt, key, true);
    });
    closeBtn.addClass("zz-icon-btn-sm");
    closeBtn.setAttribute("data-guidance-close", key);

    if (isLoading) {
      const loadingRow = panel.createDiv({ cls: "zz-check-intro" });
      const spin = loadingRow.createSpan({ cls: "zz-ai-inline-icon zz-spin" });
      setIcon(spin, "loader");
      loadingRow.createSpan({ text: t("center.thinking.aiThinking") });
      this.renderGuidanceSkeleton(panel, key === "topic" ? 3 : key === "final" ? 3 : 2, key === "topic");
      return;
    }

    if (isError) {
      const errBody = panel.createDiv({ cls: "zz-ai-error-body" });
      const errText = errBody.createDiv({ cls: "zz-ai-error-text" });
      const errIcon = errText.createSpan({ cls: "zz-ai-inline-icon" });
      setIcon(errIcon, "alert-triangle");
      errText.createSpan({ text: state.error ?? "" });
      const retryBtn = iconTextButton(errBody, t("center.common.retry"), "refresh-cw", () => {
        void this.requestFieldGuidance(excerpt, key, { refresh: true });
      }, { small: true });
      retryBtn.setAttribute("data-guidance-retry", key);
      return;
    }

    if (key === "topic" && state.topics) {
      for (const topicText of state.topics) {
        const option = panel.createEl("button", {
          cls: "zz-fill-option is-topic-opt",
          attr: { type: "button", "data-fill-field": "topic" }
        });
        const lead = option.createSpan({ cls: "zz-ai-inline-icon zz-fill-lead" });
        setIcon(lead, "tag");
        option.createSpan({ cls: "zz-fill-text", text: topicText });
        const cue = option.createSpan({ cls: "zz-fill-cue" });
        const cueIcon = cue.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(cueIcon, "corner-down-left");
        cue.createSpan({ text: t("center.thinking.fillCue") });
        option.addEventListener("click", () => {
          this.applyFillCandidate(excerpt, "topic", topicText);
        });
      }
      return;
    }

    if (key === "analogy" && state.analogies) {
      for (const analogyText of state.analogies) {
        const option = panel.createEl("button", {
          cls: "zz-fill-option zz-analogy-option",
          attr: { type: "button", "data-fill-field": "analogy" }
        });
        const lead = option.createSpan({ cls: "zz-ai-inline-icon zz-fill-lead" });
        setIcon(lead, "sparkles");
        option.createSpan({ cls: "zz-fill-text", text: analogyText });
        const cue = option.createSpan({ cls: "zz-fill-cue" });
        const cueIcon = cue.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(cueIcon, "corner-down-left");
        option.addEventListener("click", () => {
          this.applyFillCandidate(excerpt, "analogy", analogyText);
        });
      }
      return;
    }

    if (key === "final" && state.checks) {
      const currentDraft = this.thinkingDrafts.get(excerpt.path) ?? this.notesData.get(excerpt.path)?.thinking;
      if (!(currentDraft?.final ?? "").trim()) {
        const tip = panel.createDiv({ cls: "zz-check-intro", attr: { "data-check-empty-tip": "1" } });
        const tipIcon = tip.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(tipIcon, "info");
        tip.createSpan({ text: t("center.thinking.panelCheckEmptyTip") });
      }
      const list = panel.createDiv({ cls: "zz-check-list" });
      const checks = state.checks;
      checks.forEach((question, idx) => {
        const checked = Boolean(state.checked[idx]);
        const item = list.createDiv({ cls: checked ? "zz-check-item is-checked" : "zz-check-item" });
        const checkboxId = `zz-check-${this.viewInstanceId}-${idx}`;
        const checkbox = item.createEl("input", {
          cls: "zz-check-box",
          type: "checkbox",
          attr: { id: checkboxId, "data-check-idx": String(idx) }
        });
        checkbox.checked = checked;
        const bodyLabel = item.createEl("label", {
          cls: "zz-check-body",
          attr: { for: checkboxId }
        });
        bodyLabel.createDiv({ cls: "zz-check-q", text: question });
        const stickBtn = item.createEl("button", {
          cls: "zz-check-sticky-btn",
          attr: {
            type: "button",
            title: t("center.thinking.checkStickyBtn"),
            "data-stick-check": String(idx)
          }
        });
        const stickIcon = stickBtn.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(stickIcon, "sticky-note");
        stickBtn.createSpan({ text: t("center.thinking.checkStickyBtn") });

        checkbox.addEventListener("change", () => {
          state.checked[idx] = checkbox.checked;
          item.toggleClass("is-checked", checkbox.checked);
          if (progressTextEl) {
            const done = checks.filter((_, i) => Boolean(state.checked[i])).length;
            progressTextEl.setText(t("center.thinking.panelCheckCount", { done, total: checks.length }));
          }
        });
        stickBtn.addEventListener("click", () => {
          this.applyStickyNote(excerpt, "final", {
            angle: t("center.thinking.panelCheckTitle"),
            angleIcon: "list-checks",
            question
          });
        });
      });
      return;
    }

    if ((key === "initial" || key === "kid" || key === "gap") && state.items) {
      const curSticky = this.guidance.stickies[key];
      state.items.forEach((item, idx) => {
        const isCurrent = Boolean(curSticky && curSticky.question === item.question);
        const option = panel.createEl("button", {
          cls: isCurrent ? "zz-guide-option is-active-sticky" : "zz-guide-option",
          attr: {
            type: "button",
            "data-select-guide": key,
            "data-guide-idx": String(idx)
          }
        });
        const top = option.createDiv({ cls: "zz-guide-top" });
        const angle = top.createSpan({ cls: "zz-guide-angle" });
        const angleIcon = angle.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(angleIcon, icons.panel);
        angle.createSpan({ text: item.angle });

        const cue = top.createSpan({ cls: "zz-guide-pick-cue" });
        const cueIcon = cue.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(cueIcon, isCurrent ? "check" : "sticky-note");
        cue.createSpan({ text: isCurrent ? t("center.thinking.pickedCue") : t("center.thinking.pickCue") });

        option.createDiv({ cls: "zz-guide-q", text: item.question });
        const startRow = option.createDiv({ cls: "zz-guide-start" });
        const startIcon = startRow.createSpan({ cls: "zz-ai-inline-icon" });
        setIcon(startIcon, "corner-down-right");
        startRow.createSpan({ text: `${t("center.thinking.startPrefix")}${item.start}` });

        option.addEventListener("click", () => {
          this.applyStickyNote(excerpt, key, {
            angle: item.angle,
            angleIcon: icons.panel,
            question: item.question,
            start: item.start
          });
        });
      });
    }
  }

  private renderStickyNote(slot: HTMLElement, excerpt: Excerpt, key: ThinkingFieldKey): void {
    slot.empty();
    if (!isAiConfigEnabled(this.plugin.settings.aiModel)) return;
    if (this.guidance.excerptPath !== excerpt.path) return;
    const sticky = this.guidance.stickies[key];
    if (!sticky) return;

    const note = slot.createDiv({
      cls: "zz-sticky-note",
      attr: { "data-sticky-for": key, role: "note" }
    });
    const head = note.createDiv({ cls: "zz-sticky-head" });
    const angle = head.createSpan({ cls: "zz-sticky-angle" });
    const angleIcon = angle.createSpan({ cls: "zz-ai-inline-icon" });
    setIcon(angleIcon, sticky.angleIcon);
    angle.createSpan({ text: sticky.angle });

    const closeBtn = head.createEl("button", {
      cls: "zz-sticky-close",
      attr: {
        type: "button",
        title: t("center.thinking.stickyClose"),
        "aria-label": t("center.thinking.stickyClose"),
        "data-close-sticky": key
      }
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => {
      if (this.guidance.excerptPath !== excerpt.path) return;
      delete this.guidance.stickies[key];
      this.syncFieldGuidanceUi(excerpt, key);
      const ui = this.thinkingUi?.path === excerpt.path ? this.thinkingUi.fields[key] : undefined;
      ui?.textarea.focus({ preventScroll: true });
    });

    note.createDiv({ cls: "zz-sticky-q", text: sticky.question });
  }

  private applyFillCandidate(excerpt: Excerpt, field: "topic" | "analogy", value: string): void {
    const current = this.thinkingDrafts.get(excerpt.path);
    if (!current) return;
    current[field] = value;
    this.thinkingDrafts.set(excerpt.path, current);
    if (this.guidance.excerptPath === excerpt.path) {
      const state = this.guidance.fields[field];
      state.open = false;
      state.busy = false;
      state.error = null;
      state.requestId = ++this.guidanceRequestSeq;
    }
    const fieldUi = this.thinkingUi?.path === excerpt.path ? this.thinkingUi.fields[field] : undefined;
    if (fieldUi) {
      fieldUi.textarea.value = value;
    }
    this.syncFieldGuidanceUi(excerpt, field);
    this.syncThinkingDraftIndicators(excerpt);
    fieldUi?.textarea.focus({ preventScroll: true });
    new Notice(t(field === "topic" ? "center.notice.topicFilled" : "center.notice.analogyFilled"));
  }

  private applyStickyNote(excerpt: Excerpt, key: ThinkingFieldKey, sticky: StickyNoteState): void {
    this.ensureGuidancePath(excerpt.path);
    this.guidance.stickies[key] = sticky;
    const state = this.guidance.fields[key];
    state.open = false;
    state.busy = false;
    state.error = null;
    state.requestId = ++this.guidanceRequestSeq;
    this.syncFieldGuidanceUi(excerpt, key);
    const fieldUi = this.thinkingUi?.path === excerpt.path ? this.thinkingUi.fields[key] : undefined;
    fieldUi?.textarea.focus({ preventScroll: true });
    new Notice(t("center.notice.stickyApplied"));
  }

  private syncStarterUi(excerpt: Excerpt): void {
    if (this.closed) return;
    const cardUi = this.thinkingUi;
    if (!cardUi || cardUi.path !== excerpt.path || !cardUi.starterSlot) return;
    this.renderStarterBanner(cardUi.starterSlot, excerpt);
  }

  private renderStarterBanner(slot: HTMLElement, excerpt: Excerpt): void {
    slot.empty();
    if (!isAiConfigEnabled(this.plugin.settings.aiModel)) return;
    const draft = this.thinkingDrafts.get(excerpt.path) ?? this.notesData.get(excerpt.path)?.thinking;
    if (!isThinkingCardEffectivelyBlank(draft)) {
      if (this.guidance.excerptPath === excerpt.path && (this.guidance.starter.open || this.guidance.starter.busy)) {
        this.guidance.starter.open = false;
        this.guidance.starter.busy = false;
        this.guidance.starter.error = null;
        this.guidance.starter.requestId = ++this.guidanceRequestSeq;
      }
      return;
    }
    this.ensureGuidancePath(excerpt.path);
    const starter = this.guidance.starter;

    if (!starter.open) {
      const banner = slot.createDiv({ cls: "zz-starter-banner" });
      const rowEl = banner.createDiv({ cls: "zz-starter-row" });
      const copy = rowEl.createSpan({ cls: "zz-starter-copy" });
      const copyIcon = copy.createSpan({ cls: "zz-ai-inline-icon" });
      setIcon(copyIcon, "compass");
      copy.createSpan({ text: t("center.thinking.starterLead") });
      const openBtn = iconTextButton(rowEl, t("center.thinking.starterBtn"), "sparkles", () => {
        void this.requestStarterGuidance(excerpt);
      }, { small: true, className: "zz-ai-inline-btn" });
      openBtn.setAttribute("data-starter-open", "1");
      return;
    }

    const isLoading = starter.busy;
    const isError = !isLoading && Boolean(starter.error);
    const banner = slot.createDiv({
      cls: isError ? "zz-starter-banner is-expanded zz-ai-error" : "zz-starter-banner is-expanded"
    });
    const head = banner.createDiv({ cls: "zz-ai-sug-head" });
    const labelGroup = head.createDiv({ cls: "zz-ai-sug-label" });
    const headIcon = labelGroup.createSpan({ cls: isLoading ? "zz-ai-inline-icon zz-spin" : "zz-ai-inline-icon" });
    setIcon(headIcon, isLoading ? "loader" : isError ? "alert-triangle" : "compass");
    labelGroup.createSpan({ text: t("center.thinking.starterHeader") });

    const actions = head.createDiv({ cls: "zz-ai-sug-actions" });
    if (!isLoading && !isError) {
      const swapBtn = actions.createEl("button", {
        cls: "zz-ai-mini-action",
        attr: { type: "button", "data-starter-swap": "1" }
      });
      const swapIcon = swapBtn.createSpan({ cls: "zz-ai-inline-icon" });
      setIcon(swapIcon, "refresh-cw");
      swapBtn.createSpan({ text: t("center.thinking.starterSwap") });
      swapBtn.addEventListener("click", () => {
        void this.requestStarterGuidance(excerpt, { swap: true });
      });
    }
    const closeBtn = iconButton(actions, t("center.common.close"), "x", () => {
      this.closeStarterBanner(excerpt);
    });
    closeBtn.addClass("zz-icon-btn-sm");
    closeBtn.setAttribute("data-starter-close", "1");

    if (isLoading) {
      const loadingRow = banner.createDiv({ cls: "zz-check-intro" });
      const spin = loadingRow.createSpan({ cls: "zz-ai-inline-icon zz-spin" });
      setIcon(spin, "loader");
      loadingRow.createSpan({ text: t("center.thinking.aiThinking") });
      this.renderGuidanceSkeleton(banner, 1, false);
      return;
    }

    if (isError) {
      const errBody = banner.createDiv({ cls: "zz-ai-error-body" });
      const errText = errBody.createDiv({ cls: "zz-ai-error-text" });
      const errIcon = errText.createSpan({ cls: "zz-ai-inline-icon" });
      setIcon(errIcon, "alert-triangle");
      errText.createSpan({ text: starter.error ?? "" });
      const retryBtn = iconTextButton(errBody, t("center.common.retry"), "refresh-cw", () => {
        void this.requestStarterGuidance(excerpt);
      }, { small: true });
      retryBtn.setAttribute("data-starter-retry", "1");
      return;
    }

    const item = starter.items[starter.index % Math.max(starter.items.length, 1)];
    if (!item) return;
    const card = banner.createDiv({ cls: "zz-starter-card" });
    const qRow = card.createDiv({ cls: "zz-starter-q-row" });
    const qIcon = qRow.createSpan({ cls: "zz-ai-inline-icon" });
    setIcon(qIcon, "lightbulb");
    qRow.createDiv({ cls: "zz-starter-q", text: item.question });

    const sub = card.createDiv({ cls: "zz-starter-sub" });
    const subIcon = sub.createSpan({ cls: "zz-ai-inline-icon" });
    setIcon(subIcon, "corner-down-right");
    sub.createSpan({ text: item.start });

    const cardActions = card.createDiv({ cls: "zz-starter-actions" });
    const pinBtn = iconTextButton(cardActions, t("center.thinking.starterPinBtn"), "sticky-note", () => {
      this.pinStarterToInitial(excerpt, item);
    }, { small: true });
    pinBtn.setAttribute("data-starter-pin", "1");
  }

  private closeStarterBanner(excerpt: Excerpt): void {
    if (this.guidance.excerptPath !== excerpt.path) return;
    const starter = this.guidance.starter;
    starter.open = false;
    starter.busy = false;
    starter.error = null;
    starter.requestId = ++this.guidanceRequestSeq;
    this.syncStarterUi(excerpt);
  }

  private pinStarterToInitial(excerpt: Excerpt, item: GuidanceItem): void {
    this.ensureGuidancePath(excerpt.path);
    const starter = this.guidance.starter;
    starter.open = false;
    starter.busy = false;
    starter.error = null;
    starter.requestId = ++this.guidanceRequestSeq;
    this.syncStarterUi(excerpt);
    this.applyStickyNote(excerpt, "initial", {
      angle: t("center.thinking.starterHeader"),
      angleIcon: "compass",
      question: item.question,
      start: item.start
    });
  }

  private async requestFieldGuidance(
    excerpt: Excerpt,
    key: ThinkingFieldKey,
    options: { refresh?: boolean } = {}
  ): Promise<void> {
    if (!isAiConfigEnabled(this.plugin.settings.aiModel)) {
      new Notice(t("center.notice.aiCoachDisabled"));
      return;
    }
    const targetPath = excerpt.path;
    this.ensureGuidancePath(targetPath);
    const state = this.guidance.fields[key];
    if (state.busy) return;

    const config = this.plugin.settings.aiModel;
    const input = this.buildThinkingGuidanceInput(excerpt);
    const requestId = ++this.guidanceRequestSeq;
    state.open = true;
    state.busy = true;
    state.requestId = requestId;
    state.error = null;
    if (key === "final" || options.refresh) {
      state.checked = {};
    }
    this.syncFieldGuidanceUi(excerpt, key);

    const isStillValid = (): boolean => (
      !this.closed
      && this.guidance.excerptPath === targetPath
      && state.requestId === requestId
      && state.open
    );

    try {
      if (key === "topic") {
        const topics = await this.plugin.thinkingAi.recommendTopics(config, input);
        if (!isStillValid()) return;
        state.topics = topics;
      } else if (key === "analogy") {
        const analogies = await this.plugin.thinkingAi.recommendAnalogies(config, input);
        if (!isStillValid()) return;
        state.analogies = analogies;
      } else if (key === "final") {
        const checks = await this.plugin.thinkingAi.selfCheck(config, input);
        if (!isStillValid()) return;
        state.checks = checks;
        state.checked = {};
      } else {
        const step: GuidanceStep = key;
        const items = await this.plugin.thinkingAi.guide(config, input, step);
        if (!isStillValid()) return;
        state.items = items;
      }
      state.busy = false;
      state.error = null;
      this.syncFieldGuidanceUi(excerpt, key);
    } catch (error) {
      if (!isStillValid()) return;
      state.busy = false;
      state.error = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
        config.apiKey
      );
      this.syncFieldGuidanceUi(excerpt, key);
    }
  }

  private async requestStarterGuidance(
    excerpt: Excerpt,
    options: { swap?: boolean } = {}
  ): Promise<void> {
    if (!isAiConfigEnabled(this.plugin.settings.aiModel)) {
      new Notice(t("center.notice.aiCoachDisabled"));
      return;
    }
    const targetPath = excerpt.path;
    this.ensureGuidancePath(targetPath);
    const starter = this.guidance.starter;
    if (starter.busy) return;

    if (options.swap && starter.items.length > 0 && starter.index + 1 < starter.items.length) {
      starter.index += 1;
      starter.error = null;
      this.syncStarterUi(excerpt);
      return;
    }

    const config = this.plugin.settings.aiModel;
    const input = this.buildThinkingGuidanceInput(excerpt);
    const requestId = ++this.guidanceRequestSeq;
    starter.open = true;
    starter.busy = true;
    starter.requestId = requestId;
    starter.error = null;
    this.syncStarterUi(excerpt);

    const isStillValid = (): boolean => (
      !this.closed
      && this.guidance.excerptPath === targetPath
      && starter.requestId === requestId
      && starter.open
    );

    try {
      const items = await this.plugin.thinkingAi.guide(config, input, "initial");
      if (!isStillValid()) return;
      starter.items = items;
      starter.index = 0;
      starter.busy = false;
      starter.error = null;
      this.syncStarterUi(excerpt);
    } catch (error) {
      if (!isStillValid()) return;
      starter.busy = false;
      starter.error = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
        config.apiKey
      );
      this.syncStarterUi(excerpt);
    }
  }

  private renderCoachReviewCard(parent: HTMLElement, excerpt: Excerpt): void {
    this.ensureExcerptNotes(excerpt);
    const path = excerpt.path;
    const state = this.notesStates.get(path);
    const status = state?.status ?? "loading";
    const aiEnabled = isAiConfigEnabled(this.plugin.settings.aiModel);
    const busy = this.reviewInFlight.has(path);

    const createCard = (): { card: HTMLElement; head: HTMLElement } => {
      const card = parent.createDiv({ cls: "zz-coach-card" });
      const head = card.createDiv({ cls: "zz-card-head" });
      const title = head.createDiv({ cls: "zz-card-head-title" });
      const iconEl = title.createSpan();
      setIcon(iconEl, "sparkles");
      title.createSpan({ text: t("center.review.title") });
      return { card, head };
    };

    if (!aiEnabled && !busy) {
      if (status !== "loaded" || !isExcerptNotesReady(status)) return;
      const persistedReview = this.notesData.get(path)?.review ?? null;
      if (!persistedReview) return;
      const { card, head } = createCard();
      const headRight = head.createDiv({ cls: "zz-coach-head-right" });
      this.renderStarScore(headRight, persistedReview.score);
      this.renderCoachReviewBody(card, persistedReview);
      this.renderCoachFootnote(card, t("center.review.footnote.left"), t("center.review.footnote.saved"));
      return;
    }

    const { card, head } = createCard();

    if (status === "loading") {
      card.createDiv({ cls: "zz-coach-loading", text: t("center.notes.loading") });
      return;
    }
    if (status === "error" || !isExcerptNotesReady(status)) {
      this.renderNotesLoadError(card, excerpt, state?.error ?? t("center.notes.notReady"));
      return;
    }

    const persisted = this.notesData.get(path)?.review ?? null;
    const error = this.reviewErrors.get(path) ?? null;

    const runCoach = () => {
      if (!canStartCoachReview(path, new Set(this.reviewInFlight.keys()), this.notesStatus(path))) return;
      const data = this.notesData.get(path);
      const thinking = this.thinkingDrafts.get(path) ?? data?.thinking;
      if (!thinking) return;
      void this.requestReview(excerpt, { ...thinking });
    };

    if (busy) {
      // 生成中只在标题栏保留状态，不重复放按钮
    } else if (persisted) {
      const headRight = head.createDiv({ cls: "zz-coach-head-right" });
      this.renderStarScore(headRight, persisted.score);
      iconButton(headRight, t("center.review.regenerate"), "wand-sparkles", () => runCoach());
    } else {
      iconTextButton(head, t("center.review.run"), "wand-sparkles", () => runCoach(), { small: true });
    }

    if (busy) {
      card.createDiv({ cls: "zz-coach-loading", text: t("center.thinking.aiThinking") });
      return;
    }
    if (error) {
      card.createDiv({ cls: "zz-ai-error-text", text: error });
    }
    if (persisted) {
      this.renderCoachReviewBody(card, persisted);
      this.renderCoachFootnote(card, t("center.review.footnote.left"), t("center.review.footnote.live"));
    } else {
      card.createDiv({
        cls: "zz-coach-empty-text",
        text: t("center.review.empty")
      });
      this.renderCoachFootnote(card, t("center.review.footnote.savedToNote"), t("center.review.footnote.wide"));
    }
  }

  private renderCoachFootnote(parent: HTMLElement, left: string, right: string): void {
    const foot = parent.createDiv({ cls: "zz-coach-footnote" });
    foot.createSpan({ text: left });
    foot.createSpan({ text: right });
  }

  private renderStarScore(parent: HTMLElement, score: number): void {
    const wrap = parent.createDiv({
      cls: "zz-stars",
      attr: { "aria-label": t("center.books.ratingAria", { score }) }
    });
    const halves = Math.round(score * 2);
    for (let i = 0; i < 5; i += 1) {
      const left = halves - i * 2;
      const star = wrap.createSpan({
        cls: left >= 2 ? "zz-star is-filled" : left === 1 ? "zz-star is-half" : "zz-star is-empty"
      });
      setIcon(star, left === 1 ? "star-half" : "star");
    }
  }

  private renderCoachReviewBody(parent: HTMLElement, review: CoachReview): void {
    if (review.praise) {
      const block = parent.createDiv({ cls: "zz-review-section" });
      block.createSpan({ cls: "zz-review-tag", text: t("center.review.praise") });
      block.createDiv({ cls: "zz-review-text", text: review.praise });
    }
    if (review.gaps) {
      const block = parent.createDiv({ cls: "zz-review-section" });
      block.createSpan({ cls: "zz-review-tag", text: t("center.review.gaps") });
      block.createDiv({ cls: "zz-review-text", text: review.gaps });
    }
    if (review.questions.length > 0) {
      const block = parent.createDiv({ cls: "zz-review-section" });
      block.createSpan({ cls: "zz-review-tag", text: t("center.review.questions") });
      const list = block.createEl("ul", { cls: "zz-review-list" });
      for (const question of review.questions) {
        list.createEl("li", { text: question });
      }
    }
  }

  private isViewingExcerpt(path: string): boolean {
    if (this.mode !== "excerpt-detail" && this.mode !== "excerpts" && this.mode !== "explore") {
      return false;
    }
    return this.selectedExcerptPath === path;
  }

  private updateReviewCache(targetPath: string, targetFile: Excerpt["file"], review: CoachReview): void {
    const data = this.notesData.get(targetPath);
    if (data) {
      this.notesData.set(targetPath, { thinking: data.thinking, review });
    }
    const state = this.notesStates.get(targetPath);
    if (state && state.status === "loaded") {
      this.notesStates.set(targetPath, { ...state, mtime: readFileMtime(targetFile) });
    }
  }

  /**
   * AI 教练点评：发起时锁定目标路径 / TFile 与思考卡 / 原文快照，并避免同一路径并发重复请求。
   * AI 返回后无论用户是否已切到别的摘抄，都先把结果写回目标笔记并更新缓存；
   * 仅当仍在查看目标摘抄时刷新界面，否则只做 Notice 轻提示，不覆盖当前页面状态。
   */
  private async requestReview(excerpt: Excerpt, submittedThinking: ThinkingCard): Promise<void> {
    if (!isAiConfigEnabled(this.plugin.settings.aiModel)) {
      new Notice(t("center.notice.aiCoachDisabled"));
      return;
    }
    const targetPath = excerpt.path;
    const targetFile = excerpt.file;
    if (!canStartCoachReview(targetPath, new Set(this.reviewInFlight.keys()), this.notesStatus(targetPath))) {
      return;
    }
    const bookName = this.plugin.books.getBookByKey(excerpt.bookKey ?? "")?.name ?? "";
    const quoteSnapshot = excerpt.quote ?? "";
    const thinkingSnapshot: ThinkingCard = { ...submittedThinking };
    const requestId = ++this.reviewRequestSeq;
    this.reviewInFlight.set(targetPath, requestId);
    this.reviewErrors.delete(targetPath);
    if (!this.closed) this.render();

    let wrote = false;
    let failureMessage: string | null = null;
    try {
      const review = await this.plugin.thinkingAi.review(
        this.plugin.settings.aiModel, bookName, quoteSnapshot, thinkingSnapshot
      );
      if (!this.app.vault.getAbstractFileByPath(targetPath)) {
        return;
      }
      await this.plugin.excerpts.writeCoachReview(targetFile, review);
      if (!this.closed) {
        this.updateReviewCache(targetPath, targetFile, review);
      }
      wrote = true;
    } catch (error) {
      failureMessage = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
        this.plugin.settings.aiModel.apiKey
      );
    } finally {
      if (this.reviewInFlight.get(targetPath) === requestId) {
        this.reviewInFlight.delete(targetPath);
      }
      if (this.closed) return;
      if (failureMessage !== null && this.app.vault.getAbstractFileByPath(targetPath)) {
        this.reviewErrors.set(targetPath, failureMessage);
      }
      const viewing = this.isViewingExcerpt(targetPath);
      if (wrote) {
        if (viewing) {
          new Notice(t("center.notice.reviewWritten"));
        } else {
          new Notice(
            bookName
              ? t("center.notice.reviewWrittenBook", { name: bookName })
              : t("center.notice.reviewWrittenNoBook")
          );
        }
      }
      if (viewing) {
        this.render();
      }
    }
  }

  private async saveThinking(excerpt: Excerpt): Promise<void> {
    const path = excerpt.path;
    const state = this.notesStates.get(path);
    const data = this.notesData.get(path);
    if (!isExcerptNotesReady(state?.status) || !data) {
      new Notice(t("center.notice.thinkingNotReady"));
      return;
    }
    const draft = this.thinkingDrafts.get(path);
    if (!draft) {
      new Notice(t("center.notice.nothingToSave"));
      return;
    }
    const snapshot: ThinkingCard = { ...draft };
    try {
      await this.plugin.excerpts.writeThinkingCard(excerpt.file, snapshot);
      if (this.closed) return;
      this.notesData.set(path, { thinking: snapshot, review: data.review });
      const current = this.notesStates.get(path);
      if (current && current.status === "loaded") {
        this.notesStates.set(path, { ...current, mtime: readFileMtime(excerpt.file) });
      }
      this.thinkingDrafts.delete(path);
      this.editingThinkingPath = null;
      this.resetThinkingGuidanceState();
      new Notice(t("center.notice.thinkingSaved"));
      if (!this.closed) this.render();
    } catch (error) {
      new Notice(t("center.notice.thinkingSaveFailed", { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  // ============ 视图（P2）：读书统计 ============

  private currentWorkspaceWidth(): number {
    const workspace = this.containerEl.querySelector<HTMLElement>(".zz-workspace");
    return workspace?.clientWidth ?? WIDE_LAYOUT_MIN_WIDTH;
  }

  private rerenderPreservingStageScroll(): void {
    const stage = this.containerEl.querySelector<HTMLElement>(".zz-stage");
    const scrollTop = stage?.scrollTop ?? 0;
    this.render();
    const next = this.containerEl.querySelector<HTMLElement>(".zz-stage");
    if (next) next.scrollTop = scrollTop;
  }

  /**
   * 统计页异步读取全部摘抄正文（思考卡 + 教练点评）：
   * 复用 notesStates / notesData 的 mtime 缓存，只对缺失 / 过期 / 重试的路径排队，
   * 以固定并发数分批读取，加载期间仅占位不阻塞其余图表首屏。
   */
  private ensureStatsNotes(excerpts: readonly Excerpt[], options: { retryErrors?: boolean } = {}): void {
    let enqueued = false;
    for (const excerpt of excerpts) {
      const path = excerpt.path;
      const currentMtime = readFileMtime(excerpt.file);
      const state = this.notesStates.get(path);
      if (state?.status === "loaded" && state.mtime === null && currentMtime === null) continue;
      const decision = decideExcerptNotesLoad(state, currentMtime, {
        retry: options.retryErrors ?? false,
        hasUnsavedDraft: false
      });
      if (decision !== "load") continue;
      const requestId = ++this.notesLoadSeq;
      this.notesStates.set(path, { status: "loading", mtime: currentMtime, requestId });
      this.statsNotesQueue.push({ path, file: excerpt.file, mtime: currentMtime, requestId });
      enqueued = true;
    }
    if (enqueued && !this.statsNotesScanRunning) {
      this.statsNotesScanRunning = true;
      this.pumpStatsNotes();
    }
  }

  private pumpStatsNotes(): void {
    if (this.closed) {
      this.statsNotesQueue = [];
      this.statsNotesInFlight.clear();
      this.statsNotesScanRunning = false;
      return;
    }
    while (this.statsNotesInFlight.size < STATS_NOTES_CONCURRENCY && this.statsNotesQueue.length > 0) {
      const task = this.statsNotesQueue.shift()!;
      const taskKey = `${task.path}#${task.requestId}`;
      this.statsNotesInFlight.add(taskKey);
      let landed = false;
      void this.plugin.excerpts.readExcerptNotes(task.file)
        .then(({ thinking, review }) => {
          if (this.closed) return;
          if (this.notesStates.get(task.path)?.requestId !== task.requestId) return;
          this.notesData.set(task.path, { thinking, review });
          this.notesStates.set(task.path, { status: "loaded", mtime: task.mtime, requestId: task.requestId });
          landed = true;
        })
        .catch((error) => {
          if (this.closed) return;
          if (this.notesStates.get(task.path)?.requestId !== task.requestId) return;
          this.notesData.delete(task.path);
          this.notesStates.set(task.path, {
            status: "error",
            mtime: task.mtime,
            requestId: task.requestId,
            error: error instanceof Error ? error.message : String(error)
          });
          landed = true;
        })
        .finally(() => {
          this.statsNotesInFlight.delete(taskKey);
          this.onStatsNotesTaskSettled(task.path, landed);
          if (!this.closed) this.pumpStatsNotes();
          else this.statsNotesScanRunning = false;
        });
    }
    if (this.statsNotesInFlight.size === 0 && this.statsNotesQueue.length === 0) {
      this.statsNotesScanRunning = false;
    }
  }

  private currentViewedExcerptPath(): string | null {
    return resolveViewedExcerptPath({
      mode: this.mode,
      selectedExcerptPath: this.selectedExcerptPath,
      pendingExcerptPath: this.pendingExcerptPath,
      exploreOverview: this.exploreView === "overview"
    });
  }

  private onStatsNotesTaskSettled(path: string, landed: boolean): void {
    if (this.closed) return;
    if (this.statsProgressState) {
      this.statsProgressState.done = Math.min(this.statsProgressState.total, this.statsProgressState.done + 1);
      this.updateStatsProgressText();
    }
    const scanFinished = this.statsNotesQueue.length === 0 && this.statsNotesInFlight.size === 0;
    const target = decideNotesScanRefresh({
      mode: this.mode,
      viewingPath: this.currentViewedExcerptPath(),
      landedPath: path,
      landed,
      scanFinished
    });
    if (target === "stats") {
      this.refreshStatsAfterNotes();
    } else if (target === "current") {
      this.render();
    }
  }

  private updateStatsProgressText(): void {
    const state = this.statsProgressState;
    if (!state) return;
    const text = t("center.stats.readingNotesProgress", { done: state.done });
    const progress = this.containerEl.querySelector<HTMLElement>("[data-zz-stats-thinking-progress]");
    if (progress) progress.textContent = text;
    const kpiSub = this.containerEl.querySelector<HTMLElement>("[data-zz-stats-kpi-thinking-sub]");
    if (kpiSub) kpiSub.textContent = text;
  }

  private refreshStatsAfterNotes(): void {
    this.statsProgressState = null;
    if (this.closed || this.mode !== "stats") return;
    this.rerenderPreservingStageScroll();
  }

  private retryStatsNotes(): void {
    const excerpts = this.plugin.excerpts.listExcerpts();
    let changed = false;
    for (const excerpt of excerpts) {
      const state = this.notesStates.get(excerpt.path);
      if (state?.status !== "error") continue;
      this.notesStates.delete(excerpt.path);
      this.notesData.delete(excerpt.path);
      changed = true;
    }
    if (!changed) return;
    this.rerenderPreservingStageScroll();
  }

  private collectFreshStatsNotes(excerpts: readonly Excerpt[]): StatsNotesReadiness {
    const notesByPath = new Map<string, ExcerptNotesData>();
    let pendingCount = 0;
    let errorCount = 0;
    let loadedCount = 0;
    for (const excerpt of excerpts) {
      const state = this.notesStates.get(excerpt.path);
      const currentMtime = readFileMtime(excerpt.file);
      if (state?.status === "error") {
        errorCount += 1;
        continue;
      }
      const fresh = state?.status === "loaded"
        && (currentMtime === null ? state.mtime === null : state.mtime === currentMtime);
      const data = this.notesData.get(excerpt.path);
      if (fresh && data) {
        notesByPath.set(excerpt.path, data);
        loadedCount += 1;
      } else {
        pendingCount += 1;
      }
    }
    return { notesByPath, pendingCount, errorCount, loadedCount };
  }

  private renderStatsView(stage: HTMLElement): void {
    stage.classList.remove("is-locked-scroll");
    const books = this.plugin.books.listBooks();
    const excerpts = this.plugin.excerpts.listExcerpts();
    const bookByKey = new Map(books.filter((book) => book.bookKey.trim()).map((book) => [book.bookKey, book]));
    const today = resolveToday();
    const yearOptions = collectHeatmapYearOptions(excerpts, today);
    if (this.statsHeatmapRange !== "rolling12m" && !yearOptions.includes(this.statsHeatmapRange)) {
      this.statsHeatmapRange = "rolling12m";
    }

    this.ensureStatsNotes(excerpts);
    const notesInfo = this.collectFreshStatsNotes(excerpts);
    const stats = computeReadingStats({
      books,
      excerpts,
      configuredMoods: this.plugin.settings.moods,
      moodColors: this.plugin.settings.moodColors,
      today,
      weeklyRange: this.statsWeeklyRange,
      heatmapRange: this.statsHeatmapRange,
      notesByPath: notesInfo.notesByPath
    });

    const container = stage.createDiv({ cls: "zz-container" });
    if (stats.totalBooks === 0 && stats.totalEx === 0) {
      this.statsProgressState = null;
      this.renderStatsHeader(container, stats, false);
      this.renderStatsEmptyState(container);
      return;
    }

    const statsLoadingTotal = Math.max(0, stats.totalEx - notesInfo.errorCount);
    this.statsProgressState = notesInfo.pendingCount > 0
      ? { total: statsLoadingTotal, done: notesInfo.loadedCount }
      : null;
    this.renderStatsHeader(container, stats, true);
    this.renderStatsKpiGrid(container, stats, notesInfo);
    this.renderWeeklyTrendPanel(container, stats, bookByKey);
    this.renderHeatmapPanel(container, stats);
    this.renderBookDistributionGrid(container, stats);
    this.renderMoodThinkingGrid(container, stats, notesInfo);
    this.renderTopTagsPanel(container, stats);

    const heatScroll = container.querySelector<HTMLElement>(".zz-heatmap-scroll");
    if (heatScroll) {
      const scrollToLatest = () => {
        if (heatScroll.isConnected && heatScroll.scrollWidth > heatScroll.clientWidth) {
          heatScroll.scrollLeft = heatScroll.scrollWidth;
        }
      };
      scrollToLatest();
      window.requestAnimationFrame(scrollToLatest);
    }
  }

  private renderStatsHeader(container: HTMLElement, stats: ReadingStatsResult, showPills: boolean): void {
    const header = container.createDiv({
      cls: "zz-stats-header-bar",
      attr: { "aria-label": t("center.stats.headerAria") }
    });
    const left = header.createDiv({ cls: "zz-stats-header-left" });
    const title = left.createDiv({ cls: "zz-stats-title" });
    const iconEl = title.createSpan();
    setIcon(iconEl, "bar-chart");
    title.createSpan({ text: t("center.stats.title") });
    left.createDiv({
      cls: "zz-stats-sub",
      text: t("center.stats.subtitle")
    });
    if (!showPills) return;

    const right = header.createDiv({ cls: "zz-stats-header-right" });
    if (stats.abnormalDateCount > 0) {
      const parts: string[] = [];
      if (stats.missingDateCount > 0) {
        parts.push(t("center.stats.missingDatePart", { count: stats.missingDateCount }));
      }
      if (stats.futureDateCount > 0) {
        parts.push(t("center.stats.futureDatePart", { count: stats.futureDateCount, today: stats.todayKey }));
      }
      const abnormalTip = t("center.stats.abnormalTip", {
        parts: parts.join(t("common.inlineSeparator"))
      });
      const pill = right.createSpan({
        cls: "zz-data-note-pill is-warn",
        attr: { tabindex: "0" }
      });
      const icon = pill.createSpan();
      setIcon(icon, "alert-circle");
      pill.createSpan({ text: t("center.stats.abnormalPill", { count: stats.abnormalDateCount }) });
      this.applyTooltip(pill, abnormalTip, "always");
    }
    const notePill = right.createSpan({
      cls: "zz-data-note-pill",
      attr: { tabindex: "0" }
    });
    const noteIcon = notePill.createSpan();
    setIcon(noteIcon, "database");
    notePill.createSpan({ text: t("center.stats.asOf", { date: stats.todayKey }) });
    this.applyTooltip(
      notePill,
      t("center.stats.asOfTip", {
        booksFolder: this.plugin.settings.booksFolder,
        excerptsFolder: this.plugin.settings.excerptsFolder
      }),
      "always"
    );
  }

  private renderStatsEmptyState(container: HTMLElement): void {
    const empty = container.createDiv({ cls: "zz-empty-state zz-stats-empty-state" });
    const badge = empty.createDiv({ cls: "zz-stats-empty-icon" });
    const icon = badge.createSpan();
    setIcon(icon, "bar-chart");
    empty.createDiv({ cls: "zz-empty-title", text: t("center.stats.emptyTitle") });
    empty.createDiv({
      cls: "zz-empty-sub",
      text: t("center.stats.emptySub")
    });
    const actions = empty.createDiv({ cls: "zz-empty-actions" });
    iconTextButton(actions, t("center.topbar.newBook"), "plus", () => new BookFormModal(this.plugin).open());
    iconTextButton(actions, t("center.topbar.newExcerpt"), "plus", () => {
      if (this.plugin.books.listBooks().length === 0) {
        new Notice(t("center.notice.createBookFirst"));
        new BookFormModal(this.plugin).open();
        return;
      }
      new ExcerptFormModal(this.plugin, null).open();
    }, { primary: true });
  }

  private renderStatsChartHeader(
    panel: HTMLElement,
    icon: string,
    title: string,
    subtitle: string
  ): HTMLElement {
    const head = panel.createDiv({ cls: "zz-chart-head" });
    const left = head.createDiv({ cls: "zz-chart-head-left" });
    const titleEl = left.createDiv({ cls: "zz-chart-title" });
    const iconEl = titleEl.createSpan();
    setIcon(iconEl, icon);
    titleEl.createSpan({ text: title });
    left.createDiv({ cls: "zz-chart-subtitle", text: subtitle });
    return head;
  }

  private createKpiCard(
    parent: HTMLElement,
    label: string,
    icon: string,
    value: string,
    unit: string
  ): { card: HTMLElement; sub: HTMLElement; valueEl: HTMLElement; unitEl: HTMLElement } {
    const card = parent.createEl("article", { cls: "zz-kpi-card" });
    const head = card.createDiv({ cls: "zz-kpi-head" });
    head.createSpan({ text: label });
    const iconEl = head.createSpan({ cls: "zz-kpi-icon" });
    setIcon(iconEl, icon);
    const valueRow = card.createDiv({ cls: "zz-kpi-val-row" });
    const valueEl = valueRow.createSpan({ cls: "zz-kpi-val", text: value });
    const unitEl = valueRow.createSpan({ cls: "zz-kpi-unit", text: unit });
    const sub = card.createDiv({ cls: "zz-kpi-sub" });
    return { card, sub, valueEl, unitEl };
  }

  private renderStatsKpiGrid(
    container: HTMLElement,
    stats: ReadingStatsResult,
    notesInfo: StatsNotesReadiness
  ): void {
    const grid = container.createDiv({
      cls: "zz-kpi-grid",
      attr: { "aria-label": t("center.stats.kpiGridAria") }
    });

    const total = this.createKpiCard(grid, t("center.stats.kpi.total"), "quote", String(stats.totalEx), t("center.stats.kpi.totalUnit"));
    if (stats.thisWeekCount > 0) {
      total.sub.createSpan({ text: t("center.stats.kpi.thisWeekPrefix") });
      total.sub.createSpan({ cls: "zz-kpi-delta", text: `+${stats.thisWeekCount}` });
      total.sub.createSpan({
        text: t(stats.thisWeekCount === 1 ? "center.stats.kpi.countSuffixOne" : "center.stats.kpi.countSuffixMany")
      });
      if (stats.weekDelta !== 0) {
        const deltaText = stats.weekDelta > 0 ? `+${stats.weekDelta}` : String(stats.weekDelta);
        total.sub.createSpan({ text: t("center.stats.kpi.vsLastWeek", { delta: deltaText }) });
      } else {
        total.sub.createSpan({ text: t("center.stats.kpi.sameAsLastWeek") });
      }
    } else {
      total.sub.createSpan({ text: t("center.stats.kpi.noNewThisWeek") });
    }

    const booksCard = this.createKpiCard(
      grid,
      t("center.stats.kpi.books"),
      "library",
      String(stats.totalBooks),
      t(stats.totalBooks === 1 ? "center.stats.kpi.booksUnitOne" : "center.stats.kpi.booksUnitMany")
    );
    const statusSummary = stats.statusItems.length > 0
      ? stats.statusItems.map((item) => `${item.label} ${item.count}`).join(" · ")
      : stats.totalBooks > 0
        ? t("center.stats.kpi.statusUnset")
        : t("center.stats.kpi.noBooks");
    booksCard.sub.createSpan({ text: statusSummary });
    this.applyTooltip(booksCard.sub, statusSummary, "truncated");

    const activeCard = this.createKpiCard(
      grid,
      t("center.stats.kpi.activeDays"),
      "flame",
      String(stats.rolling12mActiveDays),
      t(stats.rolling12mActiveDays === 1 ? "center.stats.kpi.activeDaysUnitOne" : "center.stats.kpi.activeDaysUnitMany")
    );
    activeCard.sub.createSpan({ text: t("center.stats.kpi.currentStreakPrefix") });
    activeCard.sub.createEl("strong", { cls: "zz-kpi-accent", text: String(stats.currentStreak) });
    activeCard.sub.createSpan({
      text: t(stats.currentStreak === 1 ? "center.stats.kpi.daySuffixOne" : "center.stats.kpi.daySuffixMany")
        + t("center.stats.kpi.streakLongestPrefix")
        + String(stats.longestStreak)
        + t(stats.longestStreak === 1 ? "center.stats.kpi.daySuffixOne" : "center.stats.kpi.daySuffixMany")
    });

    const thinkingCard = this.createKpiCard(grid, t("center.stats.kpi.thinking"), "brain", "", "");
    if (notesInfo.pendingCount > 0) {
      thinkingCard.valueEl.setText("…");
      thinkingCard.unitEl.setText(t("center.stats.kpi.readingNotes"));
      thinkingCard.sub.createSpan({
        text: t("center.stats.readingNotesProgress", { done: notesInfo.loadedCount }),
        attr: { "data-zz-stats-kpi-thinking-sub": "" }
      });
    } else {
      thinkingCard.valueEl.setText(`${stats.thinkingRate}%`);
      thinkingCard.unitEl.setText("");
      const subText = stats.reviewedCount > 0
        ? stats.avgCoachScore !== null
          ? t("center.stats.kpi.reviewAvg", { count: stats.reviewedCount, score: stats.avgCoachScore })
          : t("center.stats.kpi.reviewNoScore", { count: stats.reviewedCount })
        : t("center.stats.kpi.noReviews");
      thinkingCard.sub.createSpan({ text: subText });
      const fullTip = t("center.stats.kpi.thinkingTip", {
        rate: stats.thinkingRate,
        full: stats.thinkingFullCount,
        partial: stats.thinkingPartialCount
      })
        + (stats.reviewedCount > 0
          ? t("center.stats.kpi.thinkingTipReviews", { count: stats.reviewedCount })
            + (stats.avgCoachScore !== null ? t("center.stats.kpi.thinkingTipAvg", { score: stats.avgCoachScore }) : "")
          : t("center.stats.kpi.thinkingTipNoReviews"));
      this.applyTooltip(thinkingCard.card, fullTip, "always");
    }
  }

  private renderWeeklyTrendPanel(
    container: HTMLElement,
    stats: ReadingStatsResult,
    bookByKey: Map<string, Book>
  ): void {
    const panel = container.createDiv({
      cls: "zz-chart-panel",
      attr: { "aria-label": t("center.stats.weekly.panelAria") }
    });
    const weeks = stats.weeklySeries;
    const rangeSum = weeks.reduce((sum, week) => sum + week.count, 0);
    const rangeAvg = weeks.length > 0 ? (rangeSum / weeks.length).toFixed(1) : "0.0";
    const peakWeek = weeks.reduce<WeeklyBucket | null>(
      (best, week) => (!best || week.count > best.count ? week : best),
      null
    );
    const zeroWeeks = weeks.filter((week) => week.count === 0).length;
    const subtitle = t("center.stats.weekly.subtitle", { sum: rangeSum, avg: rangeAvg })
      + (peakWeek && peakWeek.count > 0
        ? t("center.stats.weekly.peak", { count: peakWeek.count, range: peakWeek.rangeText })
        : "")
      + (zeroWeeks > 0 ? t("center.stats.weekly.zeroWeeks", { count: zeroWeeks }) : "");
    const head = this.renderStatsChartHeader(panel, "trending-up", t("center.stats.weekly.title"), subtitle);
    const controls = head.createDiv({ cls: "zz-chart-controls" });
    const seg = controls.createDiv({
      cls: "zz-seg-control",
      attr: { role: "group", "aria-label": t("center.stats.weekly.rangeAria") }
    });
    const yearLabel = stats.todayKey.slice(0, 4);
    const rangeOptions: Array<[StatsWeeklyRange, string]> = [
      ["1m", t("center.stats.weekly.range1m")],
      ["3m", t("center.stats.weekly.range3m")],
      ["year", t("center.stats.weekly.rangeYear", { year: yearLabel })]
    ];
    for (const [value, label] of rangeOptions) {
      const btn = seg.createEl("button", {
        cls: `zz-seg-btn${this.statsWeeklyRange === value ? " is-active" : ""}`,
        text: label,
        attr: { type: "button" }
      });
      btn.addEventListener("click", () => {
        this.statsWeeklyRange = value;
        this.statsSelectedWeekKey = null;
        this.rerenderPreservingStageScroll();
      });
    }

    const wrap = panel.createDiv({ cls: "zz-weekly-chart-wrap" });
    this.renderWeeklySvg(wrap, weeks, this.statsWeeklyRange, this.statsSelectedWeekKey, bookByKey);

    const selectedWeek = weeks.find((week) => week.key === this.statsSelectedWeekKey) ?? null;
    if (selectedWeek) {
      const ribbon = panel.createDiv({ cls: "zz-week-detail-ribbon", attr: { role: "status" } });
      const left = ribbon.createDiv({ cls: "zz-week-detail-left" });
      left.createEl("strong", {
        text: `${selectedWeek.isCurrent ? t("center.stats.weekly.thisWeekPrefix") : ""}${selectedWeek.rangeText}`
      });
      left.createSpan({
        text: `${excerptCountText(selectedWeek.count)}${selectedWeek.bookKeys.length > 0
          ? countText(selectedWeek.bookKeys.length, "center.stats.weekly.weekBooksOne", "center.stats.weekly.weekBooksMany")
          : t("center.stats.weekly.weekNoExcerpts")}`
      });
      if (selectedWeek.bookKeys.length > 0) {
        const booksWrap = left.createDiv({ cls: "zz-week-detail-books" });
        for (const bookKey of selectedWeek.bookKeys.slice(0, 4)) {
          const book = bookByKey.get(bookKey);
          if (!book) continue;
          const pill = booksWrap.createEl("button", {
            cls: "zz-week-book-pill",
            text: t("common.bookTitle", { name: book.name }),
            attr: { type: "button", title: t("center.stats.weekly.openBook", { name: book.name }) }
          });
          pill.addEventListener("click", () => this.openBook({ key: book.bookKey }));
        }
      }
      const clear = ribbon.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: t("center.stats.weekly.hideDetails"),
        attr: { type: "button" }
      });
      clear.addEventListener("click", () => {
        this.statsSelectedWeekKey = null;
        this.rerenderPreservingStageScroll();
      });
    }

    const footer = panel.createDiv({ cls: "zz-chart-footer" });
    footer.createSpan({
      text: t("center.stats.weekly.footer")
    });
    const thisWeek = footer.createSpan();
    thisWeek.createSpan({ text: t("center.stats.weekly.highlightPrefix") });
    thisWeek.createEl("strong", { text: String(stats.thisWeekCount) });
    thisWeek.createSpan({
      text: t(stats.thisWeekCount === 1 ? "center.stats.weekly.highlightSuffixOne" : "center.stats.weekly.highlightSuffixMany")
    });
  }

  private renderWeeklySvg(
    wrap: HTMLElement,
    weeks: WeeklyBucket[],
    rangeMode: StatsWeeklyRange,
    selectedKey: string | null,
    bookByKey: Map<string, Book>
  ): void {
    const count = weeks.length;
    const maxVal = Math.max(1, ...weeks.map((week) => week.count));
    const yMax = maxVal <= 4 ? 4 : Math.ceil(maxVal / 2) * 2;
    const isYear = rangeMode === "year";
    const svgW = isYear ? Math.max(760, count * 16 + 56) : 760;
    const svgH = 204;
    const padL = 32;
    const padR = 14;
    const padT = 22;
    const padB = 34;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const slotW = plotW / Math.max(1, count);
    const barW = isYear ? Math.max(7, Math.min(11, slotW * 0.68)) : Math.min(34, slotW * 0.54);

    const svg = wrap.createSvg("svg", {
      attr: {
        viewBox: `0 0 ${svgW} ${svgH}`,
        role: "img",
        "aria-label": t("center.stats.weekly.svgAria")
      }
    });
    applyClassTokens(svg, "zz-weekly-svg");
    if (isYear) svg.style.minWidth = `${svgW}px`;

    const gridValues = [0, Math.round(yMax / 2), yMax];
    for (const gv of gridValues) {
      const y = padT + plotH - (gv / yMax) * plotH;
      const lineAttrs: Record<string, string> = {
        x1: String(padL),
        x2: String(svgW - padR),
        y1: y.toFixed(1),
        y2: y.toFixed(1),
        stroke: "var(--zz-chart-grid)",
        "stroke-width": "1"
      };
      if (gv > 0) lineAttrs["stroke-dasharray"] = "3 3";
      svg.createSvg("line", { attr: lineAttrs });
      const label = svg.createSvg("text", {
        attr: {
          x: String(padL - 8),
          y: (y + 3.5).toFixed(1),
          "text-anchor": "end",
          fill: "var(--zz-faint)",
          "font-size": "10.5",
          style: "font-variant-numeric:tabular-nums;"
        }
      });
      label.textContent = String(gv);
    }

    let lastYearMonth = -1;
    weeks.forEach((week, index) => {
      const cx = padL + index * slotW + slotW / 2;
      const bx = cx - barW / 2;
      const barH = week.count > 0 ? Math.max(6, (week.count / yMax) * plotH) : 3;
      const by = padT + plotH - barH;
      const isSelected = selectedKey === week.key;
      const bookNames = week.bookKeys
        .map((key) => bookByKey.get(key)?.name)
        .filter((name): name is string => Boolean(name));
      const tipBooks = booksHintText(bookNames);
      const tip = `${week.isCurrent ? t("center.stats.weekly.thisWeekPrefix") : ""}${week.rangeText}${t("center.stats.tipSeparator")}${excerptCountText(week.count)}${tipBooks}`;

      let showXLabel = true;
      let xLabelText = week.label;
      if (isYear) {
        const month = week.start.getMonth() + 1;
        if (week.isCurrent) {
          xLabelText = t("center.stats.weekCurrent");
        } else if (month !== lastYearMonth && index < count - 2) {
          xLabelText = statsMonthLabel(month);
          lastYearMonth = month;
        } else {
          showXLabel = false;
        }
      }

      const group = svg.createSvg("g", {
        attr: {
          tabindex: "0",
          role: "button",
          "aria-label": tip,
          "data-week-key": week.key,
          "data-zz-tip": tip
        }
      });
      applyClassTokens(group, "zz-week-col", isSelected && "is-selected");
      const activate = () => {
        this.statsSelectedWeekKey = this.statsSelectedWeekKey === week.key ? null : week.key;
        this.rerenderPreservingStageScroll();
      };
      group.addEventListener("click", activate);
      group.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      });

      if (week.isCurrent) {
        this.createSvgRect(group, cx - slotW / 2 + 2, padT - 6, Math.max(10, slotW - 4), plotH + 10, 6, "var(--zz-chart-band)");
      }
      this.createSvgRect(group, cx - slotW / 2, padT - 6, slotW, plotH + 34, 5, undefined, "zz-week-hit");
      this.createSvgRect(
        group,
        bx,
        by,
        barW,
        barH,
        week.count === 0 ? 1.5 : 4,
        undefined,
        `zz-week-bar${week.count === 0 ? " is-zero" : ""}${week.isCurrent ? " is-current" : ""}`
      );

      if ((!isYear && week.count > 0) || week.isCurrent) {
        const countLabel = group.createSvg("text", {
          attr: {
            x: cx.toFixed(1),
            y: (by - 6).toFixed(1),
            "text-anchor": "middle",
            fill: week.isCurrent ? "var(--zz-accent)" : "var(--zz-muted)",
            "font-size": "11",
            "font-weight": week.isCurrent ? "700" : "600",
            style: "font-variant-numeric:tabular-nums;"
          }
        });
        countLabel.textContent = String(week.count);
      }
      if (showXLabel) {
        const xLabel = group.createSvg("text", {
          attr: {
            x: cx.toFixed(1),
            y: String(svgH - 10),
            "text-anchor": "middle",
            fill: week.isCurrent ? "var(--zz-accent)" : "var(--zz-muted)",
            "font-size": week.isCurrent ? "11" : "10.5",
            "font-weight": week.isCurrent ? "700" : "500"
          }
        });
        xLabel.textContent = xLabelText;
      }
    });
  }

  private createSvgRect(
    parent: SVGElement,
    x: number,
    y: number,
    width: number,
    height: number,
    rx: number,
    fill?: string,
    cls?: string
  ): SVGElement {
    const attrs: Record<string, string> = {
      x: x.toFixed(1),
      y: y.toFixed(1),
      width: width.toFixed(1),
      height: height.toFixed(1),
      rx: String(rx)
    };
    if (fill) attrs.fill = fill;
    const rect = parent.createSvg("rect", { attr: attrs });
    applyClassTokens(rect, cls);
    return rect;
  }

  private renderHeatmapPanel(container: HTMLElement, stats: ReadingStatsResult): void {
    const panel = container.createDiv({
      cls: "zz-chart-panel",
      attr: { "aria-label": t("center.stats.heatmap.panelAria") }
    });
    const rangeLabel = this.statsHeatmapRange === "rolling12m"
      ? t("center.stats.heatmap.rangeRolling")
      : t("center.stats.heatmap.rangeYear", { year: this.statsHeatmapRange });
    const head = this.renderStatsChartHeader(panel, "calendar", t("center.stats.heatmap.title"), "");
    const subtitle = head.querySelector<HTMLElement>(".zz-chart-subtitle");
    if (subtitle) {
      subtitle.empty();
      subtitle.createSpan({ text: t("center.stats.heatmap.subtitlePrefix", { range: rangeLabel }) });
      subtitle.createEl("strong", { text: String(stats.heatmap.activeDays) });
      subtitle.createSpan({
        text: t(
          stats.heatmap.activeDays === 1
            ? "center.stats.heatmap.subtitleSuffixOne"
            : "center.stats.heatmap.subtitleSuffixMany",
          { total: stats.heatmap.totalInRange }
        )
      });
    }
    const controls = head.createDiv({ cls: "zz-chart-controls" });
    const badges = controls.createDiv({ cls: "zz-streak-badges" });
    const currentBadge = badges.createSpan({ cls: "zz-streak-badge", attr: { tabindex: "0" } });
    currentBadge.createSpan({ text: t("center.stats.streak.currentPrefix") });
    currentBadge.createEl("strong", { text: String(stats.currentStreak) });
    currentBadge.createSpan({
      text: t(stats.currentStreak === 1 ? "center.stats.streak.daysSuffixOne" : "center.stats.streak.daysSuffixMany")
    });
    this.applyTooltip(currentBadge, t("center.stats.streak.currentTip", { today: stats.todayKey }), "always");
    const longestBadge = badges.createSpan({ cls: "zz-streak-badge", attr: { tabindex: "0" } });
    longestBadge.createSpan({ text: t("center.stats.streak.longestPrefix") });
    longestBadge.createEl("strong", { text: String(stats.longestStreak) });
    longestBadge.createSpan({
      text: t(stats.longestStreak === 1 ? "center.stats.streak.daysSuffixOne" : "center.stats.streak.daysSuffixMany")
    });
    this.applyTooltip(longestBadge, t("center.stats.streak.longestTip"), "always");

    const seg = controls.createDiv({
      cls: "zz-seg-control",
      attr: { role: "group", "aria-label": t("center.stats.heatmap.rangeAria") }
    });
    const heatOptions: Array<[StatsHeatmapRange, string]> = [
      ["rolling12m", t("center.stats.heatmap.rangeRollingShort")],
      ...stats.heatmapYears.map((year): [StatsHeatmapRange, string] => [year, year])
    ];
    for (const [value, label] of heatOptions) {
      const btn = seg.createEl("button", {
        cls: `zz-seg-btn${this.statsHeatmapRange === value ? " is-active" : ""}`,
        text: label,
        attr: { type: "button" }
      });
      btn.addEventListener("click", () => {
        this.statsHeatmapRange = value;
        this.rerenderPreservingStageScroll();
      });
    }

    const cellPitch = this.currentWorkspaceWidth() < WIDE_LAYOUT_MIN_WIDTH ? 13.5 : 20;
    const scroll = panel.createDiv({ cls: "zz-heatmap-scroll" });
    const inner = scroll.createDiv({ cls: "zz-heatmap-inner" });
    const monthsRow = inner.createDiv({ cls: "zz-heatmap-months" });
    monthsRow.createSpan();
    const monthTrack = monthsRow.createDiv({ cls: "zz-heatmap-month-track" });
    monthTrack.style.width = `${Math.round(stats.heatmap.weekCount * cellPitch)}px`;
    for (const mark of stats.heatmap.monthMarks) {
      const label = monthTrack.createSpan({
        cls: "zz-heatmap-month-label",
        text: mark.label
      });
      label.style.left = `${Math.round(mark.col * cellPitch)}px`;
    }
    const body = inner.createDiv({ cls: "zz-heatmap-body" });
    const weekdays = body.createDiv({
      cls: "zz-heatmap-weekdays",
      attr: { "aria-hidden": "true" }
    });
    for (const dayLabel of [
      t("center.stats.heatmap.weekdayMon"),
      "",
      t("center.stats.heatmap.weekdayWed"),
      "",
      t("center.stats.heatmap.weekdayFri"),
      "",
      ""
    ]) {
      weekdays.createSpan({ text: dayLabel });
    }
    const grid = body.createDiv({
      cls: "zz-heatmap-grid",
      attr: { role: "grid", "aria-label": t("center.stats.heatmap.gridAria") }
    });
    for (const cell of stats.heatmap.cells) {
      if (!cell.inRange) {
        grid.createSpan({ cls: "zz-heat-cell is-out", attr: { "aria-hidden": "true" } });
        continue;
      }
      const bookHint = booksHintText(cell.booksTouched);
      const tip = `${cell.key} ${cell.weekday}${cell.isToday ? t("center.stats.heatmap.todaySuffix") : ""} · ${cell.count > 0 ? `${excerptCountText(cell.count)}${bookHint}` : t("center.stats.heatmap.noExcerpts")}`;
      const cellEl = grid.createEl("button", {
        cls: `zz-heat-cell${cell.isToday ? " is-today" : ""}`,
        attr: {
          type: "button",
          "data-level": String(cell.level),
          tabindex: cell.count > 0 || cell.isToday ? "0" : "-1",
          "aria-label": tip
        }
      });
      this.applyTooltip(cellEl, tip, "always");
    }

    const footer = panel.createDiv({ cls: "zz-chart-footer" });
    footer.createSpan({
      text: stats.heatmap.maxDay
        ? t(stats.heatmap.maxDay.count === 1 ? "center.stats.heatmap.maxDayOne" : "center.stats.heatmap.maxDayMany", {
            date: stats.heatmap.maxDay.key,
            weekday: stats.heatmap.maxDay.weekday,
            count: stats.heatmap.maxDay.count
          })
        : t("center.stats.heatmap.maxDayNone")
    });
    const legend = footer.createDiv({
      cls: "zz-heat-legend",
      attr: { "aria-label": t("center.stats.heatmap.legendAria") }
    });
    legend.createSpan({ text: t("center.stats.heatmap.legendLess") });
    for (let level = 0; level <= 4; level += 1) {
      const box = legend.createSpan({
        cls: "zz-heat-legend-box",
        attr: {
          title: level === 4
            ? t("center.stats.heatmap.legendMax")
            : t(level === 1 ? "center.stats.heatmap.legendLevelOne" : "center.stats.heatmap.legendLevelMany", { level })
        }
      });
      box.style.background = `var(--zz-heat-${level})`;
    }
    legend.createSpan({ text: t("center.stats.heatmap.legendMore") });
  }

  private statsStatusColorVar(key: string): string {
    if (key === "在读") return "var(--st-在读-bar)";
    if (key === "读完") return "var(--st-读完-bar)";
    if (key === "想读") return "var(--st-想读-bar)";
    if (key === "搁置") return "var(--st-搁置-bar)";
    if (key === STATUS_UNSET_KEY) return "var(--st-未设-bar)";
    return "var(--zz-accent)";
  }

  private renderStatusDonutSvg(parent: HTMLElement, items: ReadingStatsResult["statusItems"], total: number): void {
    const svg = parent.createSvg("svg", {
      attr: {
        width: "116",
        height: "116",
        viewBox: "0 0 116 116",
        role: "img",
        "aria-label": t("center.stats.donutAria", { total })
      }
    });
    const radius = 44;
    const circumference = 2 * Math.PI * radius;
    svg.createSvg("circle", {
      attr: {
        cx: "58",
        cy: "58",
        r: String(radius),
        fill: "none",
        stroke: "var(--zz-chart-track)",
        "stroke-width": "14"
      }
    });
    if (total <= 0 || items.length === 0) return;
    let offset = 0;
    const gap = items.length > 1 ? 2.2 : 0;
    for (const item of items) {
      const rawLen = (item.count / total) * circumference;
      const segLen = Math.max(2, rawLen - gap);
      const dashOffset = -offset;
      offset += rawLen;
      svg.createSvg("circle", {
        attr: {
          cx: "58",
          cy: "58",
          r: String(radius),
          fill: "none",
          stroke: this.statsStatusColorVar(item.key),
          "stroke-width": "14",
          "stroke-dasharray": `${segLen.toFixed(2)} ${(circumference - segLen).toFixed(2)}`,
          "stroke-dashoffset": dashOffset.toFixed(2),
          transform: "rotate(-90 58 58)"
        }
      });
    }
  }

  private renderBookDistributionGrid(container: HTMLElement, stats: ReadingStatsResult): void {
    const grid = container.createDiv({
      cls: "zz-dist-3grid",
      attr: { "aria-label": t("center.stats.distGridAria") }
    });

    // 书目状态分布
    const statusPanel = grid.createDiv({ cls: "zz-chart-panel" });
    this.renderStatsChartHeader(
      statusPanel,
      "pie-chart",
      t("center.stats.status.title"),
      t("center.stats.status.subtitle")
        + (stats.legacyBoolStatusCount > 0
          ? t("center.stats.status.legacySuffix", { count: stats.legacyBoolStatusCount })
          : "")
    );
    if (stats.totalBooks === 0) {
      statusPanel.createDiv({ cls: "zz-inline-empty", text: t("center.stats.status.empty") });
    } else {
      const layout = statusPanel.createDiv({ cls: "zz-donut-layout" });
      const donutWrap = layout.createDiv({ cls: "zz-donut-wrap" });
      this.renderStatusDonutSvg(donutWrap, stats.statusItems, stats.totalBooks);
      const center = donutWrap.createDiv({ cls: "zz-donut-center" });
      center.createSpan({ cls: "zz-donut-num", text: String(stats.totalBooks) });
      center.createSpan({ cls: "zz-donut-lbl", text: t("center.stats.status.donutCenter") });
      const legend = layout.createDiv({ cls: "zz-donut-legend" });
      for (const item of stats.statusItems) {
        const row = legend.createEl("button", {
          cls: `zz-legend-row${item.isStandard ? "" : " is-static"}`,
          attr: { type: "button" }
        });
        const tip = item.isStandard
          ? t("center.stats.status.tipStandard", { label: item.label })
          : `${item.label}${t("center.stats.tipSeparator")}${bookShortCountText(item.count)}${t("center.stats.shareParens", { share: item.share })}`;
        this.applyTooltip(row, tip, "always");
        const left = row.createSpan({ cls: "zz-legend-left" });
        const dot = left.createSpan({ cls: "zz-legend-dot" });
        dot.style.background = this.statsStatusColorVar(item.key);
        left.createSpan({ text: item.label });
        const nums = row.createSpan({ cls: "zz-legend-nums" });
        nums.createEl("strong", { text: String(item.count) });
        nums.createSpan({
          text: t(item.count === 1 ? "center.stats.status.valueOne" : "center.stats.status.valueMany", { share: item.share })
        });
        if (item.isStandard) {
          row.addEventListener("click", () => this.goBooksWithStatusFilter(item.key));
        }
      }
    }

    // 阅读年份分布
    const yearPanel = grid.createDiv({ cls: "zz-chart-panel" });
    this.renderStatsChartHeader(
      yearPanel,
      "calendar",
      t("center.stats.year.title"),
      t("center.stats.year.subtitle")
    );
    if (stats.yearItems.length === 0) {
      yearPanel.createDiv({ cls: "zz-inline-empty", text: t("center.stats.year.empty") });
    } else {
      const list = yearPanel.createDiv({ cls: "zz-hbar-list" });
      const maxYearCount = Math.max(1, ...stats.yearItems.map((item) => item.count));
      for (const item of stats.yearItems) {
        const pct = Math.max(8, Math.round((item.count / maxYearCount) * 100));
        const preview = bookTitlesText(item.bookNames.slice(0, 3));
        const tip = `${item.label}${t("center.stats.tipSeparator")}${bookShortCountText(item.count)}${t("center.stats.shareParens", { share: item.share })}`
          + (preview ? ` · ${preview}${item.bookNames.length > 3 ? "…" : ""}` : "");
        const row = list.createEl("button", {
          cls: `zz-hbar-row${item.isUnset ? " is-static" : ""}`,
          attr: { type: "button" }
        });
        this.applyTooltip(row, tip, "always");
        const label = row.createSpan({ cls: `zz-hbar-label${item.isUnset ? " is-muted" : ""}` });
        label.createSpan({ cls: "zz-hbar-label-text", text: item.label });
        const track = row.createSpan({ cls: "zz-hbar-track" });
        const fill = track.createSpan({ cls: `zz-hbar-fill${item.isUnset ? " is-unset" : ""}` });
        fill.style.width = `${pct}%`;
        const val = row.createSpan({ cls: "zz-hbar-val" });
        val.createEl("strong", { text: String(item.count) });
        val.createSpan({
          text: t(item.count === 1 ? "center.stats.year.valueOne" : "center.stats.year.valueMany", { share: item.share })
        });
        if (!item.isUnset) {
          row.addEventListener("click", () => this.goBooksWithSearch(item.year));
        }
      }
    }

    // 书籍分类分布
    const categoryPanel = grid.createDiv({ cls: "zz-chart-panel" });
    const categoryCount = stats.categoryItems.filter((item) => !item.isUnset).length;
    this.renderStatsChartHeader(
      categoryPanel,
      "layers",
      t("center.stats.category.title"),
      t("center.stats.category.subtitle", { count: categoryCount })
    );
    if (stats.categoryItems.length === 0) {
      categoryPanel.createDiv({ cls: "zz-inline-empty", text: t("center.stats.category.empty") });
    } else {
      const list = categoryPanel.createDiv({ cls: "zz-hbar-list" });
      const visibleItems = this.statsCategoriesExpanded
        ? stats.categoryItems
        : stats.categoryItems.slice(0, CATEGORY_TOP_LIMIT);
      const hiddenCount = stats.categoryItems.length - visibleItems.length;
      const maxCatCount = Math.max(1, ...stats.categoryItems.map((item) => item.count));
      for (const item of visibleItems) {
        const pct = Math.max(8, Math.round((item.count / maxCatCount) * 100));
        const tip = `${item.label}${t("center.stats.tipSeparator")}${bookCountText(item.count)}${t("center.stats.category.tipShare", { share: item.share })}${excerptCountText(item.excerptCount)}`
          + (!item.isUnset ? t("center.stats.category.tipClickable") : "");
        const row = list.createEl("button", {
          cls: `zz-hbar-row${item.isUnset ? " is-static" : ""}`,
          attr: { type: "button" }
        });
        this.applyTooltip(row, tip, "always");
        const label = row.createSpan({ cls: `zz-hbar-label${item.isUnset ? " is-muted" : ""}` });
        label.createSpan({ cls: "zz-hbar-label-text", text: item.label });
        const track = row.createSpan({ cls: "zz-hbar-track" });
        const fill = track.createSpan({ cls: "zz-hbar-fill" });
        fill.style.width = `${pct}%`;
        if (item.isUnset) fill.classList.add("is-unset");
        const val = row.createSpan({ cls: "zz-hbar-val" });
        val.createEl("strong", { text: String(item.count) });
        val.createSpan({
          text: t(item.count === 1 ? "center.stats.category.valueOne" : "center.stats.category.valueMany")
        });
        if (!item.isUnset) {
          row.addEventListener("click", () => this.goBooksWithSearch(item.category));
        }
      }
      if (hiddenCount > 0 || (this.statsCategoriesExpanded && stats.categoryItems.length > CATEGORY_TOP_LIMIT)) {
        const expandRow = list.createDiv({ cls: "zz-stats-expand-row" });
        const toggle = expandRow.createEl("button", {
          cls: "zz-subtle-link-btn",
          text: this.statsCategoriesExpanded
            ? t("center.stats.category.collapse")
            : t("center.stats.category.expand", { count: hiddenCount }),
          attr: { type: "button" }
        });
        toggle.addEventListener("click", () => {
          this.statsCategoriesExpanded = !this.statsCategoriesExpanded;
          this.rerenderPreservingStageScroll();
        });
      }
    }
  }

  private renderMoodThinkingGrid(
    container: HTMLElement,
    stats: ReadingStatsResult,
    notesInfo: StatsNotesReadiness
  ): void {
    const grid = container.createDiv({
      cls: "zz-dist-2grid",
      attr: { "aria-label": t("center.stats.moodThinkingGridAria") }
    });

    // 心情分布
    const moodPanel = grid.createDiv({ cls: "zz-chart-panel" });
    const moodHead = this.renderStatsChartHeader(
      moodPanel,
      "heart-pulse",
      t("center.stats.mood.title"),
      t("center.stats.mood.subtitle")
    );
    const exploreBtn = moodHead.createEl("button", {
      cls: "zz-subtle-link-btn",
      text: t("center.stats.mood.goExplore"),
      attr: { type: "button" }
    });
    exploreBtn.addEventListener("click", () => this.backToExploreOverview());
    if (stats.totalEx === 0) {
      moodPanel.createDiv({ cls: "zz-inline-empty", text: t("center.stats.mood.empty") });
    } else {
      const stack = moodPanel.createDiv({
        cls: "zz-mood-stack-bar",
        attr: { role: "img", "aria-label": t("center.stats.mood.stackAria") }
      });
      for (const row of stats.moodRows.filter((item) => item.count > 0)) {
        const seg = stack.createSpan({ cls: "zz-mood-stack-seg zz-mood-color-fill" });
        applyMoodDotColors(seg, row.dotColor, row.darkDotColor);
        seg.style.width = `${((row.count / stats.totalEx) * 100).toFixed(2)}%`;
        this.applyTooltip(seg, t("center.stats.mood.stackTip", { label: row.label, count: row.count, share: row.share }), "always");
      }
      const list = moodPanel.createDiv({ cls: "zz-hbar-list" });
      const maxMoodCount = Math.max(1, ...stats.moodRows.map((row) => row.count));
      for (const row of stats.moodRows) {
        const pct = row.count > 0 ? Math.max(6, Math.round((row.count / maxMoodCount) * 100)) : 0;
        const tip = `${row.label}${t("center.stats.tipSeparator")}${excerptCountText(row.count)}${t("center.stats.mood.tipShare", { share: row.share })}${acrossBooksText(row.bookCount)}${t("center.stats.mood.tipAction")}`;
        const btn = list.createEl("button", {
          cls: "zz-hbar-row",
          attr: { type: "button" }
        });
        this.applyTooltip(btn, tip, "always");
        const label = btn.createSpan({ cls: `zz-hbar-label${row.isUnset ? " is-muted" : ""}` });
        const dot = label.createSpan({ cls: "zz-legend-dot zz-mood-color-fill" });
        applyMoodDotColors(dot, row.dotColor, row.darkDotColor);
        label.createSpan({ cls: "zz-hbar-label-text", text: row.label });
        if (row.isCustom) label.createSpan({ cls: "zz-custom-tag-mini", text: t("center.stats.mood.customTag") });
        const track = btn.createSpan({ cls: "zz-hbar-track" });
        const fill = track.createSpan({ cls: "zz-hbar-fill zz-mood-color-fill" });
        applyMoodDotColors(fill, row.dotColor, row.darkDotColor);
        fill.style.width = `${pct}%`;
        const val = btn.createSpan({ cls: "zz-hbar-val" });
        val.createEl("strong", { text: String(row.count) });
        val.createSpan({
          text: t(row.count === 1 ? "center.stats.mood.valueOne" : "center.stats.mood.valueMany", { share: row.share })
        });
        btn.addEventListener("click", () => this.openExploreMood(row.key));
      }
    }

    // 思考卡与 AI 教练点评
    const thinkingPanel = grid.createDiv({
      cls: "zz-chart-panel",
      attr: { "aria-label": t("center.stats.thinking.panelAria") }
    });
    this.renderStatsChartHeader(
      thinkingPanel,
      "brain",
      t("center.stats.thinking.title"),
      t("center.stats.thinking.subtitle")
    );
    this.renderStatsThinkingBody(thinkingPanel, stats, notesInfo);
  }

  private renderStatsThinkingBody(
    parent: HTMLElement,
    stats: ReadingStatsResult,
    notesInfo: StatsNotesReadiness
  ): void {
    if (notesInfo.pendingCount > 0) {
      const pair = parent.createDiv({ cls: "zz-think-summary-pair" });
      const loadingBox1 = pair.createDiv({ cls: "zz-think-mini-box" });
      loadingBox1.createSpan({ cls: "zz-think-mini-label", text: t("center.stats.thinking.completionLabel") });
      const loadingVal1 = loadingBox1.createDiv({ cls: "zz-think-mini-val" });
      loadingVal1.createEl("strong", { text: "…" });
      loadingVal1.createSpan({ cls: "zz-think-mini-sub", text: t("center.stats.thinking.readingNotes") });
      loadingBox1.createSpan({ cls: "zz-think-mini-sub", text: t("center.stats.thinking.loadingSteps") });
      const loadingBox2 = pair.createDiv({ cls: "zz-think-mini-box" });
      loadingBox2.createSpan({ cls: "zz-think-mini-label", text: t("center.stats.thinking.reviewLabel") });
      const loadingVal2 = loadingBox2.createDiv({ cls: "zz-think-mini-val" });
      loadingVal2.createEl("strong", { text: "…" });
      loadingVal2.createSpan({ cls: "zz-think-mini-sub", text: t("center.stats.thinking.readingNotes") });
      loadingBox2.createSpan({ cls: "zz-think-mini-sub", text: t("center.stats.thinking.noReviews") });
      const placeholder = parent.createDiv({ cls: "zz-inline-empty zz-stats-placeholder" });
      const progressText = placeholder.createSpan({
        text: t("center.stats.readingNotesProgress", { done: notesInfo.loadedCount })
      });
      progressText.setAttribute("data-zz-stats-thinking-progress", "");
      return;
    }

    const pair = parent.createDiv({ cls: "zz-think-summary-pair" });
    const box1 = pair.createDiv({ cls: "zz-think-mini-box" });
    box1.createSpan({ cls: "zz-think-mini-label", text: t("center.stats.thinking.completionLabel") });
    const val1 = box1.createDiv({ cls: "zz-think-mini-val" });
    val1.createEl("strong", { text: `${stats.thinkingRate}%` });
    box1.createSpan({
      cls: "zz-think-mini-sub",
      text: t("center.stats.thinking.stepsSub", {
        full: stats.thinkingFullCount,
        partial: stats.thinkingPartialCount
      })
    });

    const box2 = pair.createDiv({ cls: "zz-think-mini-box" });
    box2.createSpan({ cls: "zz-think-mini-label", text: t("center.stats.thinking.reviewLabel") });
    const val2 = box2.createDiv({ cls: "zz-think-mini-val" });
    val2.createEl("strong", { text: String(stats.reviewedCount) });
    val2.createSpan({ cls: "zz-think-mini-sub", text: t("center.stats.thinking.reviewRate", { rate: stats.reviewRate }) });
    const avgLine = box2.createDiv({ cls: "zz-think-mini-sub zz-think-avg-line" });
    if (stats.avgCoachScore !== null) {
      this.renderStarScore(avgLine, stats.avgCoachScore);
      avgLine.createSpan({ text: t("center.stats.thinking.avgScore", { score: stats.avgCoachScore }) });
    } else if (stats.reviewedCount > 0) {
      avgLine.createSpan({ text: t("center.stats.thinking.reviewNoStar") });
    } else {
      avgLine.createSpan({ text: t("center.stats.thinking.noReviews") });
    }

    const subgrid = parent.createDiv({ cls: "zz-think-subgrid" });
    const stepsCol = subgrid.createDiv();
    const stepsTitle = stepsCol.createDiv({ cls: "zz-subblock-title" });
    stepsTitle.createSpan({ text: t("center.stats.thinking.stepsTitle") });
    stepsTitle.createSpan({ cls: "zz-subblock-foot", text: t("center.stats.thinking.share") });
    const stepsList = stepsCol.createDiv({ cls: "zz-hbar-list zz-hbar-list-compact" });
    for (const field of THINKING_FIELDS) {
      const count = stats.stepFilledCounts[field.key] ?? 0;
      const pct = stats.totalEx > 0 ? Math.round((count / stats.totalEx) * 100) : 0;
      const stepLabel = thinkingFieldLabel(field.key);
      const stepTip = t("center.stats.thinking.stepTip", {
        label: stepLabel,
        title: field.title,
        pct,
        count
      });
      const row = stepsList.createDiv({
        cls: "zz-hbar-row is-static zz-think-step-row",
        attr: { tabindex: "0", "aria-label": stepTip }
      });
      this.applyTooltip(row, stepTip, "always");
      row.createSpan({ cls: "zz-hbar-label zz-think-step-label", text: stepLabel });
      const track = row.createSpan({ cls: "zz-hbar-track zz-think-step-track" });
      const fill = track.createSpan({ cls: "zz-hbar-fill" });
      fill.style.width = `${count > 0 ? Math.max(5, pct) : 0}%`;
      row.createSpan({ cls: "zz-hbar-val zz-think-step-val", text: `${pct}%` });
    }

    const scoreCol = subgrid.createDiv();
    const scoreTitle = scoreCol.createDiv({ cls: "zz-subblock-title" });
    scoreTitle.createSpan({ text: t("center.stats.thinking.scoreTitle") });
    scoreTitle.createSpan({ cls: "zz-subblock-foot", text: t("center.stats.thinking.scoreRange") });
    if (stats.reviewedCount === 0) {
      const empty = scoreCol.createDiv({ cls: "zz-inline-empty zz-inline-empty-sm" });
      empty.createDiv({ text: t("center.stats.thinking.noReviewRecords") });
      empty.createDiv({ text: t("center.stats.thinking.noReviewHint") });
    } else {
      const maxBucket = Math.max(1, ...stats.scoreBuckets.map((bucket) => bucket.count));
      const scoreList = scoreCol.createDiv({ cls: "zz-hbar-list zz-hbar-list-compact" });
      for (const bucket of stats.scoreBuckets) {
        const pct = bucket.count > 0 ? Math.max(8, Math.round((bucket.count / maxBucket) * 100)) : 0;
        const scoreTip = t("center.stats.thinking.scoreTip", { label: bucket.label, count: bucket.count });
        const row = scoreList.createDiv({
          cls: "zz-hbar-row is-static zz-score-row",
          attr: { tabindex: "0", "aria-label": scoreTip }
        });
        this.applyTooltip(row, scoreTip, "always");
        row.createSpan({ cls: "zz-hbar-label zz-score-label", text: bucket.label });
        const track = row.createSpan({ cls: "zz-hbar-track zz-score-track" });
        const fill = track.createSpan({ cls: "zz-hbar-fill zz-score-fill" });
        fill.style.width = `${pct}%`;
        const val = row.createSpan({ cls: "zz-hbar-val zz-score-val" });
        val.createEl("strong", { text: String(bucket.count) });
        val.createSpan({ text: t("center.stats.thinking.countSuffix") });
      }
    }

    if (notesInfo.errorCount > 0) {
      const errorBox = parent.createDiv({ cls: "zz-stats-notes-error" });
      errorBox.createSpan({
        text: t("center.stats.notesError", {
          errors: notesInfo.errorCount,
          rest: Math.max(0, stats.totalEx - notesInfo.errorCount)
        })
      });
      const retry = errorBox.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: t("center.common.retry"),
        attr: { type: "button" }
      });
      retry.addEventListener("click", () => this.retryStatsNotes());
    }
  }

  private renderTopTagsPanel(container: HTMLElement, stats: ReadingStatsResult): void {
    const panel = container.createDiv({
      cls: "zz-chart-panel",
      attr: { "aria-label": t("center.stats.topTags.panelAria") }
    });
    const head = this.renderStatsChartHeader(
      panel,
      "tags",
      t("center.stats.topTags.title", { count: stats.topTags.length }),
      t("center.stats.topTags.subtitle")
    );
    const allBtn = head.createEl("button", {
      cls: "zz-subtle-link-btn",
      text: t("center.stats.topTags.viewAll", { count: stats.totalTagsCount }),
      attr: { type: "button" }
    });
    allBtn.addEventListener("click", () => this.backToExploreOverview());
    if (stats.topTags.length === 0) {
      panel.createDiv({ cls: "zz-inline-empty", text: t("center.stats.topTags.empty") });
      return;
    }
    const row = panel.createDiv({ cls: "zz-top-tags-row" });
    const maxTagCount = Math.max(1, ...stats.topTags.map((tag) => tag.count));
    stats.topTags.forEach((tag, index) => {
      const tip = `${tag.tag}${t("center.stats.tipSeparator")}${excerptCountText(tag.count)}${t("center.stats.topTags.tipShare", { share: tag.share })}${acrossBooksText(tag.bookCount)}${t("center.stats.topTags.tipAction")}`;
      const pill = row.createEl("button", {
        cls: "zz-top-tag-pill",
        attr: { type: "button" }
      });
      this.applyTooltip(pill, tip, "always");
      pill.createSpan({ cls: "zz-top-tag-rank", text: String(index + 1) });
      pill.createSpan({ text: tag.tag });
      const bar = pill.createSpan({ cls: "zz-top-tag-bar", attr: { "aria-hidden": "true" } });
      const inner = bar.createSpan();
      inner.style.width = `${Math.max(16, Math.round((tag.count / maxTagCount) * 100))}%`;
      pill.createSpan({ cls: "zz-top-tag-count", text: String(tag.count) });
      pill.addEventListener("click", () => this.openExploreTag(tag.tag));
    });
  }

  private goBooksWithStatusFilter(status: string): void {
    this.bookStatusFilter = status;
    this.bookSearch = "";
    this.mode = "books";
    this.resetTransientState();
    this.render();
  }

  private goBooksWithSearch(query: string): void {
    this.bookSearch = query;
    this.bookStatusFilter = "all";
    this.mode = "books";
    this.resetTransientState();
    this.render();
  }

  // ============ 通用 ============

  private renderCrumbLink(parent: HTMLElement, label: string, icon: string, onClick: () => void): void {
    const btn = parent.createEl("button", { cls: "zz-crumb-link", attr: { title: t("center.common.backTo", { label }) } });
    const iconEl = btn.createSpan();
    setIcon(iconEl, icon);
    btn.createSpan({ text: label });
    btn.addEventListener("click", onClick);
  }

  private renderStorageBadge(parent: HTMLElement, path: string, title: string): void {
    const badge = parent.createSpan({ cls: "zz-storage-badge", attr: { title } });
    inlineIconSpan(badge, "database");
    badge.createSpan({ text: path });
  }

  private renderSearchInput(
    parent: HTMLElement,
    focusKey: string,
    placeholder: string,
    value: string,
    onChange: (value: string) => void,
    wrapClass = ""
  ): HTMLInputElement {
    const wrap = parent.createDiv({ cls: `zz-search-wrap ${wrapClass}`.trim() });
    const icon = wrap.createSpan({ cls: "zz-search-icon" });
    setIcon(icon, "search");
    const input = wrap.createEl("input", {
      cls: "zz-input",
      attr: { placeholder, "data-zz-focus": focusKey }
    });
    input.value = value;
    this.bindTextInput(input, onChange);
    return input;
  }

  /**
   * 绑定过滤输入：输入法（IME）组合期间只更新输入框、不触发重渲染，
   * 组合结束后再提交并刷新视图。
   */
  private bindTextInput(input: HTMLInputElement | HTMLTextAreaElement, onCommit: (value: string) => void): void {
    let composing = false;
    input.addEventListener("compositionstart", () => {
      composing = true;
    });
    input.addEventListener("compositionend", () => {
      composing = false;
      onCommit(input.value);
    });
    input.addEventListener("input", () => {
      if (!composing) {
        onCommit(input.value);
      }
    });
  }

  // ============ 轻量悬停 Tooltip（长书名 / 长作者完整展示） ============

  private applyTooltip(el: HTMLElement, text: string, mode: "always" | "truncated"): void {
    el.title = text;
    el.dataset.zzTip = text;
    el.dataset.zzTipMode = mode;
  }

  private isElementTruncated(el: HTMLElement): boolean {
    return (el.scrollWidth > el.clientWidth + 1) || (el.scrollHeight > el.clientHeight + 1);
  }

  private ensureTooltipEl(): HTMLElement {
    if (this.tooltipEl && this.tooltipEl.isConnected) return this.tooltipEl;
    const el = document.body.createDiv({ cls: "zz-tooltip", attr: { role: "tooltip" } });
    this.tooltipEl = el;
    return el;
  }

  private showTooltip(target: HTMLElement, text: string): void {
    if (!text) return;
    const tip = this.ensureTooltipEl();
    tip.textContent = text;
    tip.classList.add("is-visible");
    const rect = target.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    let left = rect.left + (rect.width - tipRect.width) / 2;
    left = Math.max(10, Math.min(window.innerWidth - tipRect.width - 10, left));
    let top = rect.top - tipRect.height - 8;
    if (top < 44) top = rect.bottom + 8;
    if (top + tipRect.height > window.innerHeight - 10) {
      top = Math.max(10, window.innerHeight - tipRect.height - 10);
    }
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  private hideTooltip(): void {
    if (this.tooltipTimer !== null) {
      window.clearTimeout(this.tooltipTimer);
      this.tooltipTimer = null;
    }
    if (this.tooltipEl) {
      this.tooltipEl.classList.remove("is-visible");
    }
  }

  private bindTooltips(root: HTMLElement): void {
    const targets = Array.from(root.querySelectorAll<HTMLElement>("[data-zz-tip]"));
    for (const el of targets) {
      const text = el.dataset.zzTip ?? "";
      if (!text) continue;
      const onlyIfTruncated = el.dataset.zzTipMode === "truncated";
      el.addEventListener("mouseenter", () => {
        if (onlyIfTruncated && !this.isElementTruncated(el)) return;
        if (this.tooltipTimer !== null) window.clearTimeout(this.tooltipTimer);
        this.tooltipTimer = window.setTimeout(() => {
          this.tooltipTimer = null;
          if (!this.closed) this.showTooltip(el, text);
        }, 140);
      });
      el.addEventListener("mouseleave", () => this.hideTooltip());
      el.addEventListener("focus", () => {
        if (onlyIfTruncated && !this.isElementTruncated(el)) return;
        this.hideTooltip();
        if (!this.closed) this.showTooltip(el, text);
      });
      el.addEventListener("blur", () => this.hideTooltip());
    }
  }

  /** 记录输入框 / textarea 的焦点与选区，供重建 DOM 后恢复。 */
  private focusByKey(key: string): void {
    const candidates = Array.from(this.containerEl.querySelectorAll<HTMLElement>("[data-zz-focus]"));
    const el = candidates.find((candidate) => candidate.dataset.zzFocus === key);
    if (!el) return;
    el.focus();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        // 某些 input type 不支持选区，忽略即可
      }
    }
  }

  private captureFocus(root: HTMLElement): void {
    const active = document.activeElement;
    if (!active || !(active instanceof HTMLElement) || !root.contains(active)) return;
    const key = active.dataset.zzFocus;
    if (!key) return;
    if (!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) return;
    this.focusState = {
      key,
      start: active.selectionStart,
      end: active.selectionEnd
    };
  }

  private restoreFocus(root: HTMLElement): void {
    const state = this.focusState;
    this.focusState = null;
    if (!state) return;
    const candidates = Array.from(root.querySelectorAll<HTMLElement>("[data-zz-focus]"));
    const el = candidates.find((candidate) => candidate.dataset.zzFocus === state.key);
    if (!el) return;
    el.focus();
    if (state.start !== null && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
      try {
        el.setSelectionRange(state.start, state.end ?? state.start);
      } catch {
        // 某些 input type 不支持选区，忽略即可
      }
    }
  }

  /** 供测试 / 外部查询当前布局档位（与 CSS @container 断点一致）。 */
  getLayoutTier(): LayoutTier {
    const workspace = this.containerEl.querySelector<HTMLElement>(".zz-workspace");
    return resolveLayoutTier(workspace?.clientWidth ?? WIDE_LAYOUT_MIN_WIDTH);
  }
}
