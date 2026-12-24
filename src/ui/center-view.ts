import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import { BOOK_STATUS_OPTIONS } from "../constants";
import { ZHAIZHAI_VIEW_TYPE, type Book, type Excerpt, type ZhaiZhaiViewMode } from "../types";
import { iconButton, iconTextButton, inlineIconSpan, section, text } from "../utils/dom";
import { THINKING_FIELDS, type ThinkingCard } from "../utils/thinking-card";
import type { CoachReview } from "../utils/coach-review";
import {
  activeTopTab,
  buildExcerptNavigation,
  canStartCoachReview,
  collectMoodOptions,
  computeStarRatings,
  countReadingBooks,
  coverPaletteIndex,
  decideExcerptNotesLoad,
  excerptPlaceLabel,
  extractReadingYear,
  filterBookExcerpts,
  filterBooks,
  filterExcerpts,
  hasExcerptDraftConflict,
  hasThinkingContent,
  isExcerptNotesReady,
  isThinkingDraftDirty,
  planExcerptDeletion,
  readFileMtime,
  resolveActiveExcerpt,
  resolveLayoutTier,
  WIDE_LAYOUT_MIN_WIDTH,
  type ExcerptDeletionPlan,
  type ExcerptReturnTo,
  type LayoutTier,
  type NotesLoadStatus
} from "../utils/view-logic";
import { normalizeTagLabels } from "../utils/tags";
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
  filterExploreExcerpts,
  getMoodTone,
  hasExploreSubFilters,
  moodBarPercent,
  removeIntersectTag,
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
import { BookFormModal } from "./book-form-modal";
import { DeleteExcerptModal } from "./delete-excerpt-modal";
import { ExcerptFormModal } from "./excerpt-form-modal";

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

interface FocusState {
  key: string;
  start: number | null;
  end: number | null;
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

/**
 * 拾墨中间主工作区视图（单标签页，无内部左侧栏）：
 * 顶部横向导航 + 书架 / 书籍详情 / 全部摘抄（宽屏 Master-Detail）/ 摘抄详情。
 * 所有浏览、编辑与导航都在拾墨工作台内完成，不跳转原 Markdown 笔记。
 */
export class ZhaiZhaiView extends ItemView {
  private mode: ZhaiZhaiViewMode = "books";
  private selectedBookKey: string | null = null;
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

  /** 列表里展开「就地编辑摘抄」的摘抄路径。 */
  private inlineEditExcerptPath: string | null = null;
  /** 摘抄详情信息卡是否处于站内编辑态。 */
  private detailEditExcerptInfo = false;
  private detailDraft: { path: string; quote: string; insight: string } | null = null;
  /** 正以编辑态展示思考卡片的摘抄路径。 */
  private editingThinkingPath: string | null = null;
  /** 思考面板未保存草稿（仅编辑态存在，保存/取消后清除）。 */
  private thinkingDrafts = new Map<string, ThinkingCard>();
  /** 摘抄正文（思考卡 + 教练点评）加载状态，按路径记录 loading / loaded / error 与 mtime。 */
  private notesStates = new Map<string, ExcerptNotesLoadEntry>();
  /** 已从磁盘读取的摘抄正文缓存（只有 loaded 状态才可被编辑与 AI 使用）。 */
  private notesData = new Map<string, ExcerptNotesData>();
  private notesLoadSeq = 0;
  /** 列表就地编辑（quote / insight）的草稿。 */
  private excerptDrafts = new Map<string, { quote: string; insight: string }>();
  /** AI 教练建议状态（关联到具体摘抄路径）。 */
  private ai = {
    excerptPath: null as string | null,
    analogyBusy: false,
    analogies: null as string[] | null,
    analogyError: null as string | null
  };
  /** AI 教练点评按目标路径记录进行中请求与最近错误，支持切换摘抄后仍写回原目标。 */
  private reviewInFlight = new Map<string, number>();
  private reviewErrors = new Map<string, string>();
  private reviewRequestSeq = 0;
  private focusState: FocusState | null = null;
  private tooltipEl: HTMLElement | null = null;
  private tooltipTimer: number | null = null;
  private closed = false;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: ZhaiZhaiPlugin
  ) {
    super(leaf);
  }

  getViewType(): string {
    return ZHAIZHAI_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "拾墨";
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
    this.thinkingDrafts.clear();
    this.excerptDrafts.clear();
    this.reviewInFlight.clear();
    this.reviewErrors.clear();
    this.detailDraft = null;
    this.detailEditExcerptInfo = false;
    this.editingThinkingPath = null;
    this.inlineEditExcerptPath = null;
    this.focusState = null;
    this.ai.excerptPath = null;
    this.ai.analogyBusy = false;
    this.ai.analogies = null;
    this.ai.analogyError = null;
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
    this.pendingBookPath = target.path ?? null;
    this.selectedBookKey = target.key ?? null;
    if (!this.selectedBookKey && target.path) {
      this.selectedBookKey = this.plugin.books.getBookByPath(target.path)?.bookKey ?? null;
    }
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

  /** vault modify / delete 时由插件调用：使该路径的摘抄正文缓存失效（保留未保存草稿）。 */
  invalidateExcerptCache(path: string): void {
    this.notesStates.delete(path);
    this.notesData.delete(path);
    this.reviewErrors.delete(path);
  }

  /** vault rename 时由插件调用：迁移当前选中路径、缓存与编辑草稿的 key。 */
  handleVaultRename(oldPath: string, newPath: string): void {
    this.invalidateExcerptCache(oldPath);
    this.invalidateExcerptCache(newPath);
    if (this.selectedExcerptPath === oldPath) this.selectedExcerptPath = newPath;
    if (this.pendingExcerptPath === oldPath) this.pendingExcerptPath = newPath;
    if (this.editingThinkingPath === oldPath) this.editingThinkingPath = newPath;
    if (this.inlineEditExcerptPath === oldPath) this.inlineEditExcerptPath = newPath;
    if (this.detailDraft?.path === oldPath) {
      this.detailDraft = { ...this.detailDraft, path: newPath };
    }
    const thinkingDraft = this.thinkingDrafts.get(oldPath);
    if (thinkingDraft) {
      this.thinkingDrafts.delete(oldPath);
      this.thinkingDrafts.set(newPath, thinkingDraft);
    }
    const excerptDraft = this.excerptDrafts.get(oldPath);
    if (excerptDraft) {
      this.excerptDrafts.delete(oldPath);
      this.excerptDrafts.set(newPath, excerptDraft);
    }
  }

  private resetTransientState(): void {
    this.exploreIntersectOpen = false;
    this.inlineEditExcerptPath = null;
    this.detailEditExcerptInfo = false;
    this.detailDraft = null;
    this.editingThinkingPath = null;
    this.ai.analogies = null;
    this.ai.analogyError = null;
    this.ai.analogyBusy = false;
  }

  // ============ 渲染入口 ============

  render(): void {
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
      if (book) return book;
    }
    if (this.pendingBookPath) {
      const book = this.plugin.books.getBookByPath(this.pendingBookPath);
      if (book) {
        this.selectedBookKey = book.bookKey;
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
    text(empty, "摘抄加载中…", "zz-muted");
  }

  // ============ 顶部横向导航栏 ============

  private renderTopbar(topbar: HTMLElement): void {
    const books = this.plugin.books.listBooks();
    const excerpts = this.plugin.excerpts.listExcerpts();
    const activeTab = activeTopTab(this.mode, this.excerptReturnTo);

    const left = topbar.createDiv({ cls: "zz-topbar-left" });
    const brand = left.createEl("button", {
      cls: "zz-brand",
      attr: { title: "回到书架", type: "button", "aria-label": "回到书架" }
    });
    const logo = brand.createSpan({ cls: "zz-brand-logo" });
    setIcon(logo, "book-open");
    const brandText = brand.createSpan({ cls: "zz-brand-text" });
    brandText.createSpan({ cls: "zz-brand-title", text: "拾墨" });
    brandText.createSpan({ cls: "zz-brand-sub", text: "阅读 · 摘抄 · 思考" });
    brand.addEventListener("click", () => this.goBooks());

    const nav = left.createEl("nav", { cls: "zz-nav-tabs", attr: { "aria-label": "拾墨主导航" } });
    this.renderNavTab(nav, "books", "书架", "library", books.length, activeTab === "books", () => this.goBooks());
    this.renderNavTab(nav, "excerpts", "全部摘抄", "quote", excerpts.length, activeTab === "excerpts", () => this.goExcerpts());
    this.renderNavTab(
      nav,
      "explore",
      "心情与标签",
      "tags",
      null,
      activeTab === "explore",
      () => this.goExploreTab()
    );

    const actions = topbar.createDiv({ cls: "zz-topbar-actions" });
    iconTextButton(actions, "新建书籍", "plus", () => new BookFormModal(this.plugin).open());
    iconTextButton(actions, "新建摘抄", "plus", () => {
      this.openNewExcerptModal();
    }, { primary: true });
  }

  private renderNavTab(
    parent: HTMLElement,
    tab: "books" | "excerpts" | "explore",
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
    const filtered = filterBooks(books, this.bookSearch, this.bookStatusFilter);

    const container = stage.createDiv({ cls: "zz-container" });

    const topRow = container.createDiv({ cls: "zz-home-top-row" });
    const statsCard = topRow.createDiv({ cls: "zz-stats-card", attr: { "aria-label": "阅读统计" } });
    this.renderStat(statsCard, "library", "藏书", String(books.length));
    this.renderStat(statsCard, "book-open", "在读", String(countReadingBooks(books)));
    this.renderStat(statsCard, "quote", "摘抄", String(excerpts.length));

    const filterBar = topRow.createDiv({ cls: "zz-filter-bar" });
    this.renderSearchInput(
      filterBar,
      "book-search",
      "搜索书名 / 作者 / 分类 / 年份…",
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
    title.createSpan({ text: `我的书架 · ${filtered.length}` });

    const pills = header.createDiv({ cls: "zz-status-pills", attr: { role: "group", "aria-label": "按阅读状态筛选" } });
    const statuses = ["all", ...BOOK_STATUS_OPTIONS];
    for (const status of statuses) {
      const chip = pills.createEl("button", {
        cls: `zz-chip-btn${this.bookStatusFilter === status ? " is-active" : ""}`,
        text: status === "all" ? "全部" : status,
        attr: { "data-status-filter": status }
      });
      chip.addEventListener("click", () => {
        this.bookStatusFilter = status;
        this.render();
      });
    }

    if (filtered.length === 0) {
      const empty = panel.createDiv({ cls: "zz-empty-state" });
      const hasFilter = this.bookSearch.trim() !== "" || this.bookStatusFilter !== "all";
      empty.createDiv({
        text: hasFilter
          ? "没有匹配的书籍。"
          : "还没有书籍，点击右上角「新建书籍」开始记录。"
      });
      if (hasFilter) {
        const reset = empty.createEl("button", { cls: "zz-btn zz-btn-sm", text: "重置筛选" });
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

  private renderBookCard(parent: HTMLElement, book: Book): void {
    const card = parent.createEl("article", { cls: "zz-book-card" });
    card.addEventListener("click", () => {
      this.selectedBookKey = book.bookKey;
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

    const authorText = book.author.join("、") || "—";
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
          attr: { title: `开始阅读于 ${book.start ?? ""}` }
        });
        const yearIcon = yearBadge.createSpan();
        setIcon(yearIcon, "calendar");
        yearBadge.createSpan({ text: year });
      }
    }

    const bottom = mid.createDiv({ cls: "zz-book-bottom-line" });
    this.renderBookRating(bottom, book.score);
    bottom.createSpan({ cls: "zz-excerpt-count", text: `${book.excerptCount} 摘抄` });
  }

  private renderStatusPill(parent: HTMLElement, status: string | undefined): void {
    const trimmed = (status ?? "").trim();
    if (!trimmed) {
      parent.createSpan({
        cls: "zz-pill zz-status-empty",
        text: "未设状态",
        attr: { title: "尚未设置阅读状态" }
      });
      return;
    }
    parent.createSpan({ cls: `zz-pill zz-status-${trimmed}`, text: trimmed });
  }

  /** 5 颗星可视化评分（0.5 步进；半星左半边填充，右半边空底）。 */
  private renderBookRating(
    parent: HTMLElement,
    score: unknown,
    options: { large?: boolean; showDenom?: boolean } = {}
  ): void {
    const rating = computeStarRatings(score);
    if (!rating.hasScore) {
      parent.createSpan({ cls: "zz-rating-empty", text: "未评分" });
      return;
    }
    const wrap = parent.createSpan({
      cls: `zz-rating${options.large ? " is-lg" : ""}`,
      attr: {
        title: `评分 ${rating.displayScore} / 5（0.5 步进显示 ${rating.effective} 星）`,
        "aria-label": `评分 ${rating.displayScore} 分`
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
      cls: className,
      attr: {
        viewBox: "0 0 24 24",
        fill: "currentColor",
        stroke: "currentColor",
        "stroke-width": "1.4",
        "stroke-linejoin": "round"
      }
    });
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
    const allBookExcerpts = this.plugin.excerpts.listExcerptsForBook(book.bookKey);
    const filtered = filterBookExcerpts(allBookExcerpts, this.bookDetailExcerptSearch);

    const container = stage.createDiv({ cls: "zz-container" });

    const subbar = container.createDiv({ cls: "zz-subbar" });
    const breadcrumb = subbar.createDiv({ cls: "zz-breadcrumb" });
    this.renderCrumbLink(breadcrumb, "书架", "arrow-left", () => this.goBooks());
    breadcrumb.createSpan({ cls: "zz-crumb-sep", text: "/" });
    const current = breadcrumb.createSpan({ cls: "zz-crumb-current", text: book.name });
    this.applyTooltip(current, book.name, "truncated");
    this.renderStatusPill(breadcrumb, book.status);

    const actions = subbar.createDiv({ cls: "zz-subbar-actions" });
    this.renderStorageBadge(actions, book.path, "原笔记仅作数据层，修改实时写回");
    iconTextButton(actions, "编辑书籍", "pencil", () => new BookFormModal(this.plugin, book).open(), { small: true });
    iconTextButton(actions, "新建摘抄", "plus", () => new ExcerptFormModal(this.plugin, book).open(), { primary: true, small: true });

    const layout = container.createDiv({ cls: "zz-book-detail-layout" });
    const infoCard = layout.createEl("aside", { cls: "zz-book-info-card" });
    this.renderBookInfoCard(infoCard, book);

    const pane = layout.createDiv({ cls: "zz-book-excerpts-pane" });
    const sectionHead = pane.createDiv({ cls: "zz-section-head" });
    const sectionTitle = sectionHead.createDiv({ cls: "zz-section-title" });
    const sectionIcon = sectionTitle.createSpan();
    setIcon(sectionIcon, "quote");
    sectionTitle.createSpan({ text: `摘抄（${allBookExcerpts.length}）` });

    if (allBookExcerpts.length > 0) {
      const searchWrap = sectionHead.createDiv({ cls: "zz-search-wrap zz-search-wrap-sm" });
      const searchIcon = searchWrap.createSpan({ cls: "zz-search-icon" });
      setIcon(searchIcon, "search");
      const input = searchWrap.createEl("input", {
        cls: "zz-input zz-input-sm",
        attr: { placeholder: "在书内搜索摘抄…", "data-zz-focus": "book-excerpt-search" }
      });
      input.value = this.bookDetailExcerptSearch;
      this.bindTextInput(input, (value) => {
        this.bookDetailExcerptSearch = value;
        this.render();
      });
    }

    if (allBookExcerpts.length === 0) {
      const empty = pane.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({ text: "这本书还没有摘抄，点击「新建摘抄」开始记录。" });
      iconTextButton(empty, "新建摘抄", "plus", () => new ExcerptFormModal(this.plugin, book).open(), { primary: true, small: true });
      return;
    }

    if (filtered.length === 0) {
      const empty = pane.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({ text: "这本书下没有匹配的摘抄。" });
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
    this.renderMetaRow(metaTable, "作者", book.author.join("、") || "—");
    this.renderMetaRow(metaTable, "分类", book.category || "—");
    this.renderMetaRow(metaTable, "来源", book.source.join("、") || "—");
    this.renderMetaRow(metaTable, "开始阅读", book.start || "—");

    if (book.description) {
      const descBox = parent.createDiv({ cls: "zz-book-desc-box" });
      descBox.createDiv({ cls: "zz-book-desc-label", text: "简介" });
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
    if (this.inlineEditExcerptPath) this.excerptDrafts.delete(this.inlineEditExcerptPath);
    this.inlineEditExcerptPath = null;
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
    this.detailEditExcerptInfo = false;
    this.detailDraft = null;
    this.editingThinkingPath = null;
    this.ai.analogies = null;
    this.ai.analogyError = null;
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

  private renderExploreOverview(stage: HTMLElement): void {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const moodAgg = aggregateMoods(this.plugin.settings.moods, excerpts);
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
      attr: { "aria-label": "跨书聚合概览" }
    });
    const summaryHead = summary.createDiv({ cls: "zz-explore-summary-head" });
    const summaryTitle = summaryHead.createDiv({ cls: "zz-explore-summary-title" });
    const summaryIcon = summaryTitle.createSpan();
    setIcon(summaryIcon, "layers");
    summaryTitle.createSpan({ text: "按心情与标签聚合浏览" });
    summaryHead.createDiv({
      cls: "zz-explore-summary-sub",
      text: "跳出单本书籍边界，按阅读心境或主题关键词跨书复盘摘抄"
    });
    const metrics = summary.createDiv({ cls: "zz-explore-metrics" });
    this.renderExploreMetric(metrics, excerpts.length, "条摘抄");
    this.renderExploreMetric(metrics, coveredBooks, "本书");
    this.renderExploreMetric(metrics, activeMoodCount, "种心情");
    this.renderExploreMetric(metrics, tagAgg.items.length, "个标签");

    const moodPanel = container.createDiv({
      cls: "zz-library-panel",
      attr: { "aria-label": "按心情分布" }
    });
    const moodHeader = moodPanel.createDiv({ cls: "zz-library-header" });
    const moodTitle = moodHeader.createDiv({ cls: "zz-library-title" });
    const moodTitleIcon = moodTitle.createSpan();
    setIcon(moodTitleIcon, "heart-pulse");
    moodTitle.createSpan({ text: "按心情浏览" });
    const moodHeaderRight = moodHeader.createDiv({ cls: "zz-explore-header-right" });
    moodHeaderRight.createSpan({
      cls: "zz-explore-header-hint",
      text: "点击任意心情卡片，跨书查看对应摘抄"
    });
    if (moodAgg.unset.count > 0) {
      const unsetBtn = moodHeaderRight.createEl("button", {
        cls: "zz-subtle-link-btn",
        text: `未设心情 · ${moodAgg.unset.count}`,
        attr: { type: "button", title: "查看尚未设置心情的摘抄" }
      });
      unsetBtn.addEventListener("click", () => this.openExploreMood(MOOD_UNSET_KEY));
    }
    const moodGrid = moodPanel.createDiv({ cls: "zz-mood-grid" });
    for (const item of moodAgg.items) this.renderExploreMoodCard(moodGrid, item);

    const tagPanel = container.createDiv({
      cls: "zz-library-panel",
      attr: { "aria-label": "按标签聚合" }
    });
    const tagHeader = tagPanel.createDiv({ cls: "zz-library-header" });
    const tagTitle = tagHeader.createDiv({ cls: "zz-library-title" });
    const tagTitleIcon = tagTitle.createSpan();
    setIcon(tagTitleIcon, "tags");
    tagTitle.createSpan({ text: `按标签浏览 · ${tagAgg.items.length}` });
    if (tagAgg.untagged.count > 0) {
      const untaggedBtn = tagTitle.createEl("button", {
        cls: "zz-subtle-link-btn",
        text: `无标签 · ${tagAgg.untagged.count}`,
        attr: { type: "button", title: "查看没有标签的摘抄" }
      });
      untaggedBtn.addEventListener("click", () => this.openExploreUntagged());
    }
    const tagToolbar = tagHeader.createDiv({ cls: "zz-tags-toolbar" });
    this.renderSearchInput(
      tagToolbar,
      "explore-tag-search",
      "搜索标签…",
      this.exploreTagSearch,
      (value) => {
        this.exploreTagSearch = value;
        this.render();
      },
      "zz-explore-tag-search"
    );
    const sortControl = tagToolbar.createDiv({
      cls: "zz-seg-control",
      attr: { role: "group", "aria-label": "标签排序方式" }
    });
    const sortOptions: Array<[ExploreTagSort, string]> = [["count", "按频次"], ["name", "按名称"]];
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
      empty.createDiv({ cls: "zz-empty-title", text: "还没有带标签的摘抄" });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: "在新建摘抄时填入 1–3 个关键词（如「边界感」「精力管理」），这里会自动形成跨书主题索引。"
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      if (tagAgg.untagged.count > 0) {
        const viewUntagged = actions.createEl("button", {
          cls: "zz-btn zz-btn-sm",
          text: `查看无标签摘抄（${tagAgg.untagged.count}）`,
          attr: { type: "button" }
        });
        viewUntagged.addEventListener("click", () => this.openExploreUntagged());
      }
      iconTextButton(actions, "新建摘抄", "plus", () => this.openNewExcerptModal(), {
        primary: true,
        small: true
      });
    } else if (tagOverview.matched.length === 0) {
      const empty = tagPanel.createDiv({ cls: "zz-empty-state" });
      empty.createDiv({
        cls: "zz-empty-title",
        text: `没有匹配「${tagQuery}」的标签`
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      const resetSearch = actions.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: "清空标签搜索",
        attr: { type: "button" }
      });
      resetSearch.addEventListener("click", () => {
        this.exploreTagSearch = "";
        this.render();
      });
    } else {
      const cloud = tagPanel.createDiv({
        cls: "zz-tag-cloud",
        attr: { role: "list", "aria-label": "全部标签" }
      });
      for (const item of tagOverview.visible) this.renderExploreTagChip(cloud, item);
      if (!tagQuery && tagOverview.matched.length > TAG_COLLAPSE_LIMIT) {
        const footer = tagPanel.createDiv({ cls: "zz-tag-cloud-footer" });
        footer.createSpan({
          text: tagOverview.shouldCollapse
            ? `已优先展示前 ${TAG_COLLAPSE_LIMIT} 个高频标签，其余 ${tagOverview.hiddenTailCount} 个长尾标签已折叠`
            : `已展示全部 ${tagOverview.matched.length} 个标签`
        });
        const toggle = footer.createEl("button", {
          cls: "zz-btn zz-btn-sm",
          text: tagOverview.shouldCollapse
            ? `展开其余 ${tagOverview.hiddenTailCount} 个长尾标签`
            : "收起长尾标签",
          attr: { type: "button" }
        });
        toggle.addEventListener("click", () => {
          this.exploreTagsExpanded = !this.exploreTagsExpanded;
          this.render();
        });
      } else if (tagQuery) {
        const footer = tagPanel.createDiv({ cls: "zz-tag-cloud-footer" });
        footer.createSpan({
          text: `匹配到 ${tagOverview.matched.length} 个标签（共 ${tagAgg.items.length} 个）`
        });
        const resetSearch = footer.createEl("button", {
          cls: "zz-btn zz-btn-sm",
          text: "清空搜索",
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
      cls: `zz-mood-card${item.count === 0 ? " is-empty" : ""}`,
      attr: { type: "button", "data-mood-tone": item.tone }
    });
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
    countWrap.createSpan({ text: "条摘抄" });
    nums.createSpan({
      cls: "zz-mood-card-books",
      text: item.bookCount > 0 ? `跨 ${item.bookCount} 本书` : "暂无"
    });
    const track = card.createDiv({
      cls: "zz-mood-bar-track",
      attr: { "aria-hidden": "true" }
    });
    const fill = track.createDiv({ cls: "zz-mood-bar-fill" });
    fill.style.width = `${moodBarPercent(item)}%`;
    card.createDiv({
      cls: "zz-mood-card-preview",
      text: item.latestQuote ? item.latestQuote : "暂无该心情下的摘抄"
    });
  }

  private renderExploreTagChip(parent: HTMLElement, item: TagStatItem): void {
    const tier = tagTier(item.count);
    const cls = `zz-tag-chip${tier === "hot" ? " is-hot" : tier === "tail" ? " is-tail" : ""}`;
    const chip = parent.createEl("button", {
      cls,
      attr: { type: "button", role: "listitem" }
    });
    this.applyTooltip(chip, `${item.count} 条摘抄 · 跨 ${item.bookCount} 本书`, "always");
    chip.createSpan({ text: item.tag });
    chip.createSpan({ cls: "zz-tag-chip-count", text: String(item.count) });
    chip.addEventListener("click", () => this.openExploreTag(item.tag));
  }

  private renderExploreDrilldown(stage: HTMLElement): void {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const books = this.plugin.books.listBooks();
    const bookByKey = new Map(books.map((book) => [book.bookKey, book]));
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

    const shell = stage.createDiv({ cls: "zz-excerpts-shell" });

    const contextBar = shell.createDiv({ cls: "zz-explore-context-bar" });
    const contextTop = contextBar.createDiv({ cls: "zz-explore-context-top" });
    const contextLeft = contextTop.createDiv({ cls: "zz-explore-context-left" });
    this.renderCrumbLink(contextLeft, "聚合总览", "arrow-left", () => this.backToExploreOverview());
    contextLeft.createSpan({ cls: "zz-crumb-sep", text: "/" });

    if (isMoodMode) {
      if (selection.mood === MOOD_UNSET_KEY) {
        contextLeft.createSpan({ cls: "zz-explore-active-title", text: "未设心情" });
      } else {
        const tone = getMoodTone(selection.mood);
        const title = contextLeft.createSpan({ cls: "zz-explore-active-title" });
        title.style.color = `var(--mood-${tone}-text, var(--zz-accent))`;
        const dot = title.createSpan({ cls: "zz-mood-dot" });
        dot.style.background = `var(--mood-${tone}-dot, var(--zz-accent))`;
        title.createSpan({ text: selection.mood ?? "" });
      }
    } else if (selection.untagged) {
      const title = contextLeft.createSpan({ cls: "zz-explore-active-title" });
      const titleIcon = title.createSpan();
      setIcon(titleIcon, "tag");
      title.createSpan({ text: "无标签" });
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
            attr: { type: "button", title: "移除该标签交集", "aria-label": `移除 ${tag}` }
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
      text: `${base.length} 条摘抄 · 跨 ${baseBookCount} 本书`
    });

    const railWrap = contextBar.createDiv({ cls: "zz-explore-rail-wrap" });
    if (isMoodMode) {
      const moodAgg = aggregateMoods(this.plugin.settings.moods, excerpts);
      const rail = railWrap.createDiv({
        cls: "zz-explore-rail",
        attr: { role: "tablist", "aria-label": "快速切换心情" }
      });
      for (const item of moodAgg.items) {
        const active = selection.mood === item.mood;
        const chip = rail.createEl("button", {
          cls: `zz-rail-chip${active ? " is-active" : ""}`,
          attr: {
            type: "button",
            role: "tab",
            "aria-selected": active ? "true" : "false",
            "data-mood-tone": item.tone
          }
        });
        const dot = chip.createSpan({ cls: "zz-mood-dot" });
        dot.style.width = "7px";
        dot.style.height = "7px";
        dot.style.background = `var(--mood-${item.tone}-dot, var(--zz-accent))`;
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
        chip.createSpan({ text: "未设心情" });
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
          attr: { type: "button", title: "叠加共现标签查看交集" }
        });
        const plusIcon = trigger.createSpan();
        setIcon(plusIcon, "plus");
        trigger.createSpan({ text: "叠加标签" });
        trigger.addEventListener("click", (event) => {
          event.stopPropagation();
          this.exploreIntersectOpen = !this.exploreIntersectOpen;
          this.render();
        });
        if (this.exploreIntersectOpen) {
          const popover = wrap.createDiv({
            cls: "zz-intersect-popover",
            attr: { role: "dialog", "aria-label": "叠加共现标签" }
          });
          const popTitle = popover.createDiv({ cls: "zz-intersect-popover-title" });
          popTitle.createSpan({ text: "与当前结果共现的标签（交集）" });
          const closeBtn = popTitle.createEl("button", {
            cls: "zz-icon-btn",
            attr: { type: "button", title: "关闭", "aria-label": "关闭" }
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
        attr: { role: "tablist", "aria-label": "快速切换标签" }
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
        chip.createSpan({ text: "无标签" });
        chip.createSpan({ cls: "zz-rail-chip-count", text: String(tagAgg.untagged.count) });
        chip.addEventListener("click", () => this.openExploreUntagged());
      }
    }

    const filterbar = shell.createDiv({ cls: "zz-excerpts-filterbar zz-explore-filterbar" });
    this.renderSearchInput(
      filterbar,
      "explore-detail-search",
      "在当前聚合内搜索原文 / 感悟 / 书名…",
      this.exploreDetailSearch,
      (value) => {
        this.exploreDetailSearch = value;
        this.render();
      },
      "zz-explore-detail-search"
    );

    const bookSelect = filterbar.createEl("select", {
      cls: "zz-select",
      attr: { "aria-label": "按书筛选" }
    });
    bookSelect.add(new Option(`全部书籍（${bookOptions.length} 本）`, "all"));
    for (const option of bookOptions) {
      bookSelect.add(new Option(`${option.name}（${option.count}）`, option.bookKey));
    }
    bookSelect.value = this.exploreDetailBookFilter;
    bookSelect.addEventListener("change", () => {
      this.exploreDetailBookFilter = bookSelect.value;
      this.render();
    });

    const crossSelect = filterbar.createEl("select", {
      cls: "zz-select",
      attr: { "aria-label": isMoodMode ? "按标签二次筛选" : "按心情二次筛选" }
    });
    if (isMoodMode) {
      crossSelect.add(new Option("全部标签", "all"));
      for (const option of tagCross.options) {
        crossSelect.add(new Option(`${option.tag}（${option.count}）`, option.tag));
      }
      if (tagCross.untaggedCount > 0) {
        crossSelect.add(new Option(`无标签（${tagCross.untaggedCount}）`, TAG_UNSET_KEY));
      }
    } else {
      crossSelect.add(new Option("全部心情", "all"));
      for (const option of moodCross.options) {
        crossSelect.add(new Option(`${option.mood}（${option.count}）`, option.mood));
      }
      if (moodCross.unsetCount > 0) {
        crossSelect.add(new Option(`未设心情（${moodCross.unsetCount}）`, MOOD_UNSET_KEY));
      }
    }
    crossSelect.value = this.exploreDetailCrossFilter;
    crossSelect.addEventListener("change", () => {
      this.exploreDetailCrossFilter = crossSelect.value;
      this.render();
    });

    const sortSelect = filterbar.createEl("select", {
      cls: "zz-select",
      attr: { "aria-label": "排序方式" }
    });
    sortSelect.add(new Option("最新创建", "newest"));
    sortSelect.add(new Option("最早创建", "oldest"));
    sortSelect.add(new Option("按书名排序", "book"));
    sortSelect.value = this.exploreDetailSort;
    sortSelect.addEventListener("change", () => {
      this.exploreDetailSort = sortSelect.value as ExploreDetailSort;
      this.render();
    });

    if (hasExploreSubFilters(filters)) {
      const clearBtn = filterbar.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: "清空筛选",
        attr: { type: "button" }
      });
      clearBtn.addEventListener("click", () => {
        this.resetExploreDetailFilters();
        this.render();
      });
    }
    filterbar.createSpan({ cls: "zz-filter-count", text: `${filtered.length} 张卡片` });

    const masterDetail = shell.createDiv({ cls: "zz-master-detail" });
    const masterPane = masterDetail.createDiv({ cls: "zz-master-pane" });
    const detailPane = masterDetail.createDiv({ cls: "zz-detail-pane" });

    if (base.length === 0) {
      const empty = masterPane.createDiv({ cls: "zz-empty-state zz-empty-span" });
      empty.createDiv({
        cls: "zz-empty-title",
        text: `「${exploreGroupName(selection)}」下暂无摘抄卡片`
      });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: "该分组的摘抄已清空或尚未录入，你可以返回聚合总览切换其他心情与标签，或立即新建一条。"
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      const backBtn = actions.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        attr: { type: "button" }
      });
      const backIcon = backBtn.createSpan({ cls: "zz-btn-icon" });
      setIcon(backIcon, "arrow-left");
      backBtn.createSpan({ cls: "zz-btn-label", text: "返回聚合总览" });
      backBtn.addEventListener("click", () => this.backToExploreOverview());
      iconTextButton(actions, "新建摘抄", "plus", () => this.openNewExcerptModal(), {
        primary: true,
        small: true
      });
    } else if (filtered.length === 0) {
      const empty = masterPane.createDiv({ cls: "zz-empty-state zz-empty-span" });
      empty.createDiv({
        cls: "zz-empty-title",
        text: "当前筛选条件下没有匹配的摘抄"
      });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: "可以放宽关键词或清除书名 / 交叉维度筛选。"
      });
      const actions = empty.createDiv({ cls: "zz-empty-actions" });
      const resetBtn = actions.createEl("button", {
        cls: "zz-btn zz-btn-sm",
        text: "清空筛选条件",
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
      backBtn.createSpan({ cls: "zz-btn-label", text: "返回聚合总览" });
      backBtn.addEventListener("click", () => this.backToExploreOverview());
      iconTextButton(actions, "新建摘抄", "plus", () => this.openNewExcerptModal(), {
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
        text: "跨书聚合详情 · 点击标签可直达对应标签聚合"
      });
      const detailActions = detailBar.createDiv({ cls: "zz-detail-pane-actions" });
      const masterDeleteBtn = iconTextButton(detailActions, "删除", "trash", () => {
        void this.openDeleteExcerptModal(activeExcerpt);
      }, { small: true, className: "zz-btn-danger-ghost" });
      masterDeleteBtn.title = "删除当前摘抄卡片";
      iconTextButton(detailActions, "双栏精读对照", "maximize", () => {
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
        text: base.length === 0 ? "当前分组已清空" : "没有可预览的摘抄"
      });
      empty.createDiv({
        cls: "zz-empty-sub",
        text: base.length === 0
          ? "所有计数与目录已同步更新，可点击上方快切条切换其他心情或标签。"
          : "调整筛选条件或从左侧选择一张卡片即可站内查看与思考。"
      });
    }
  }

  // ============ 视图三：全部摘抄（宽屏 Master-Detail） ============

  private renderAllExcerpts(stage: HTMLElement): void {
    const excerpts = this.plugin.excerpts.listExcerpts();
    const books = this.plugin.books.listBooks();
    const bookByKey = new Map(books.map((book) => [book.bookKey, book]));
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
    const moodOptions = collectMoodOptions(this.plugin.settings.moods, excerpts);

    const shell = stage.createDiv({ cls: "zz-excerpts-shell" });

    const filterbar = shell.createDiv({ cls: "zz-excerpts-filterbar" });
    this.renderSearchInput(
      filterbar,
      "excerpt-search",
      "搜索摘抄内容…",
      this.excerptSearch,
      (value) => {
        this.excerptSearch = value;
        this.render();
      },
      "zz-search-wrap-lg"
    );

    const bookSelect = filterbar.createEl("select", { cls: "zz-select", attr: { "aria-label": "按书籍筛选" } });
    bookSelect.add(new Option("全部书籍", "all"));
    for (const book of books) {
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

    const moodSelect = filterbar.createEl("select", { cls: "zz-select", attr: { "aria-label": "按心情筛选" } });
    moodSelect.add(new Option("全部心情", "all"));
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

    filterbar.createSpan({ cls: "zz-filter-count", text: `${filtered.length} 张卡片` });

    const masterDetail = shell.createDiv({ cls: "zz-master-detail" });
    const masterPane = masterDetail.createDiv({ cls: "zz-master-pane" });
    const detailPane = masterDetail.createDiv({ cls: "zz-detail-pane" });

    if (filtered.length === 0) {
      const empty = masterPane.createDiv({ cls: "zz-empty-state zz-empty-span" });
      if (excerpts.length === 0) {
        empty.createDiv({ text: "还没有摘抄卡片。先在书架里选一本书，点击「新建摘抄」。" });
        iconTextButton(empty, "新建摘抄", "plus", () => new ExcerptFormModal(this.plugin).open(), { primary: true, small: true });
      } else {
        empty.createDiv({ text: "没有匹配的摘抄。" });
        const reset = empty.createEl("button", { cls: "zz-btn zz-btn-sm", text: "重置筛选" });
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
      detailBar.createSpan({ cls: "zz-detail-hint", text: "站内详情 · 点击右侧可删除或进入双栏精读" });
      const detailActions = detailBar.createDiv({ cls: "zz-detail-pane-actions" });
      const masterDeleteBtn = iconTextButton(detailActions, "删除", "trash", () => {
        void this.openDeleteExcerptModal(activeExcerpt);
      }, { small: true, className: "zz-btn-danger-ghost" });
      masterDeleteBtn.title = "删除当前摘抄卡片";
      iconTextButton(detailActions, "双栏精读对照", "maximize", () => {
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
      empty.createDiv({ text: "在左侧选择一张摘抄卡片即可站内查看与思考。" });
    }
  }

  private handleMasterCardClick(excerpt: Excerpt): void {
    this.selectedExcerptPath = excerpt.path;
    this.selectedBookKey = excerpt.bookKey ?? this.selectedBookKey;
    this.detailEditExcerptInfo = false;
    this.detailDraft = null;
    this.editingThinkingPath = null;
    this.ai.analogies = null;
    this.ai.analogyError = null;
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
    let siblings: Excerpt[];
    if (this.excerptReturnTo === "explore") {
      // 从聚合进入详情：上一张 / 下一张严格限定在当前聚合结果集内
      siblings = this.exploreView === "overview"
        ? allExcerpts
        : filterExploreExcerpts(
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
        ? "全部摘抄"
        : sourceBook
          ? sourceBook.name
          : "书架";

    const container = stage.createDiv({ cls: "zz-container" });

    const subbar = container.createDiv({ cls: "zz-subbar" });
    const breadcrumb = subbar.createDiv({ cls: "zz-breadcrumb" });
    this.renderCrumbLink(breadcrumb, backLabel, "arrow-left", () => this.goBackFromExcerpt(excerpt, sourceBook));
    breadcrumb.createSpan({ cls: "zz-crumb-sep", text: "/" });
    breadcrumb.createSpan({ cls: "zz-crumb-current", text: "摘抄详情" });

    const actions = subbar.createDiv({ cls: "zz-subbar-actions" });
    this.renderStorageBadge(actions, excerpt.path, "站内保存后自动写回该 Markdown 文件");
    iconButton(actions, "上一张", "chevron-left", () => {
      if (nav.prev) this.stepExcerpt(nav.prev);
    });
    const prevBtn = actions.lastElementChild as HTMLButtonElement;
    prevBtn.disabled = !nav.prev;
    actions.createSpan({
      cls: "zz-nav-position",
      text: `${nav.index >= 0 ? nav.index + 1 : 0} / ${nav.total}`
    });
    iconButton(actions, "下一张", "chevron-right", () => {
      if (nav.next) this.stepExcerpt(nav.next);
    });
    const nextBtn = actions.lastElementChild as HTMLButtonElement;
    nextBtn.disabled = !nav.next;
    actions.createSpan({ cls: "zz-subbar-divider", attr: { "aria-hidden": "true" } });
    const deleteBtn = iconTextButton(actions, "删除", "trash", () => {
      void this.openDeleteExcerptModal(excerpt);
    }, { small: true, className: "zz-btn-danger-ghost" });
    deleteBtn.title = "删除当前摘抄卡片";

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
      this.selectedBookKey = sourceBook.bookKey;
      this.mode = "book-detail";
      this.render();
      return;
    }
    if (excerpt.bookKey) {
      const book = this.plugin.books.getBookByKey(excerpt.bookKey);
      if (book) {
        this.selectedBookKey = book.bookKey;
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
    this.detailEditExcerptInfo = false;
    this.detailDraft = null;
    this.editingThinkingPath = null;
    this.ai.analogies = null;
    this.ai.analogyError = null;
  }

  // ============ 摘抄卡片（共用） ============

  /** 可点击标签 pill：列表卡 / 详情 Hero / Master-Detail 详情点击直达对应标签聚合。 */
  private renderTagPill(parent: HTMLElement, tag: string, matched = false): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: `zz-tag${matched ? " is-tag-match" : ""}`,
      text: tag,
      attr: {
        type: "button",
        title: `查看「${tag}」标签下的全部摘抄`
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
    const editing = this.inlineEditExcerptPath === excerpt.path;
    const card = parent.createEl("article", {
      cls: `zz-excerpt-card${excerpt.mood ? ` zz-mood-${excerpt.mood}` : ""}${options.selected ? " is-selected" : ""}${editing ? " is-editing" : ""}`
    });
    card.addEventListener("click", () => {
      if (this.inlineEditExcerptPath === excerpt.path) return;
      if (this.inlineEditExcerptPath) {
        this.excerptDrafts.delete(this.inlineEditExcerptPath);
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
        tagsWrap.createSpan({ cls: "zz-mini-badge", text: "摘抄" });
      } else {
        for (const tag of tags) {
          this.renderTagPill(tagsWrap, tag, highlightTags.includes(tag));
        }
      }
    }

    const topRight = top.createDiv({ cls: "zz-excerpt-top-right" });
    if (editing) {
      topRight.createSpan({ cls: "zz-editing-pill", text: "编辑中" });
    }
    const actions = topRight.createDiv({
      cls: "zz-card-actions",
      attr: { role: "group", "aria-label": "摘抄卡片操作" }
    });
    const editBtn = iconButton(actions, editing ? "取消就地编辑" : "就地编辑原文与感悟", editing ? "x" : "pencil", (event) => {
      event.stopPropagation();
      this.toggleExcerptEditor(excerpt);
    });
    editBtn.addClass("zz-card-action-btn");
    if (editing) editBtn.addClass("is-active");
    if (!editing) {
      const deleteBtn = iconButton(actions, "删除摘抄卡片", "trash", (event) => {
        event.stopPropagation();
        void this.openDeleteExcerptModal(excerpt);
      });
      deleteBtn.addClass("zz-card-action-btn", "zz-icon-btn-danger");
    }

    if (editing) {
      this.renderExcerptEditor(card, excerpt);
      return;
    }

    text(card, excerpt.quote ?? "", "zz-quote-text zz-quote-clamp");
    if (excerpt.insight) {
      text(card, `✦ ${excerpt.insight}`, "zz-insight-line");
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
    const place = excerptPlaceLabel(excerpt);
    footer.createSpan({ text: [place, excerpt.created].filter(Boolean).join(" · ") || "—" });

    const indicators = footer.createSpan({ cls: "zz-card-indicators" });
    const saved = this.notesData.get(excerpt.path);
    const thinking = this.thinkingDrafts.get(excerpt.path) ?? saved?.thinking;
    if (hasThinkingContent(thinking)) {
      const badge = indicators.createSpan({ cls: "zz-mini-badge is-done" });
      const badgeIcon = badge.createSpan();
      setIcon(badgeIcon, "brain");
      badge.createSpan({ text: "已思考" });
    }
    const review = saved?.review;
    if (review) {
      indicators.createSpan({ cls: "zz-mini-badge is-done", text: `★ ${review.score}` });
    }
  }

  private toggleExcerptEditor(excerpt: Excerpt): void {
    if (this.inlineEditExcerptPath === excerpt.path) {
      this.inlineEditExcerptPath = null;
      this.excerptDrafts.delete(excerpt.path);
      this.render();
      return;
    }
    this.inlineEditExcerptPath = excerpt.path;
    if (!this.excerptDrafts.has(excerpt.path)) {
      this.excerptDrafts.set(excerpt.path, {
        quote: excerpt.quote ?? "",
        insight: excerpt.insight ?? ""
      });
    }
    this.render();
    this.focusByKey(`inline-quote:${excerpt.path}`);
  }

  private cancelExcerptEdit(excerpt: Excerpt): void {
    this.excerptDrafts.delete(excerpt.path);
    if (this.inlineEditExcerptPath === excerpt.path) {
      this.inlineEditExcerptPath = null;
    }
    this.render();
  }

  private renderExcerptEditor(card: HTMLElement, excerpt: Excerpt): void {
    const panel = card.createDiv({ cls: "zz-inline-editor" });
    panel.addEventListener("click", (event) => event.stopPropagation());
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.cancelExcerptEdit(excerpt);
      } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        void this.saveExcerptEdit(excerpt);
      }
    });
    const draft = this.excerptDrafts.get(excerpt.path)
      ?? { quote: excerpt.quote ?? "", insight: excerpt.insight ?? "" };

    const quoteField = panel.createDiv({ cls: "zz-field" });
    quoteField.createEl("label", { cls: "zz-field-label", text: "摘抄内容（原文）" });
    const quoteArea = quoteField.createEl("textarea", {
      cls: "zz-textarea",
      attr: { rows: "3", placeholder: "输入摘抄原文…", "data-zz-focus": `inline-quote:${excerpt.path}` }
    });
    quoteArea.value = draft.quote;
    quoteArea.addEventListener("input", () => {
      const current = this.excerptDrafts.get(excerpt.path) ?? { quote: "", insight: "" };
      current.quote = quoteArea.value;
      this.excerptDrafts.set(excerpt.path, current);
    });

    const insightField = panel.createDiv({ cls: "zz-field" });
    insightField.createEl("label", { cls: "zz-field-label", text: "个人感悟" });
    const insightArea = insightField.createEl("textarea", {
      cls: "zz-textarea",
      attr: { rows: "3", placeholder: "可选，写下此刻感悟…", "data-zz-focus": `inline-insight:${excerpt.path}` }
    });
    insightArea.value = draft.insight;
    insightArea.addEventListener("input", () => {
      const current = this.excerptDrafts.get(excerpt.path) ?? { quote: "", insight: "" };
      current.insight = insightArea.value;
      this.excerptDrafts.set(excerpt.path, current);
    });

    const foot = panel.createDiv({ cls: "zz-inline-editor-foot" });
    foot.createSpan({ cls: "zz-inline-hint", text: "Esc 取消 · ⌘/Ctrl+Enter 保存" });
    const actions = foot.createDiv({ cls: "zz-inline-actions" });
    const cancel = actions.createEl("button", { cls: "zz-btn zz-btn-sm", text: "取消" });
    cancel.addEventListener("click", (event) => {
      event.stopPropagation();
      this.cancelExcerptEdit(excerpt);
    });
    const save = actions.createEl("button", { cls: "zz-btn zz-btn-primary zz-btn-sm", text: "保存" });
    save.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.saveExcerptEdit(excerpt);
    });
  }

  private async saveExcerptEdit(excerpt: Excerpt): Promise<void> {
    const draft = this.excerptDrafts.get(excerpt.path);
    if (!draft) return;
    if (!draft.quote.trim()) {
      new Notice("摘抄内容不能为空");
      this.focusByKey(`inline-quote:${excerpt.path}`);
      return;
    }
    try {
      await this.plugin.excerpts.updateExcerptFields(excerpt.file, {
        quote: draft.quote.trim(),
        insight: draft.insight.trim()
      });
      this.excerptDrafts.delete(excerpt.path);
      this.inlineEditExcerptPath = null;
      new Notice("摘抄已保存");
      if (!this.closed) this.render();
    } catch (error) {
      new Notice(`摘抄保存失败：${error instanceof Error ? error.message : String(error)}`);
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
      ? filterExploreExcerpts(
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
    try {
      await this.plugin.excerpts.deleteExcerpt(excerpt.file);
    } catch (error) {
      new Notice(`删除失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    if (this.closed) return true;
    this.applyExcerptDeleted(path, plan, wasSelected);
    new Notice("已移至废纸篓");
    this.render();
    return true;
  }

  /** 删除后清理被删卡片自身的状态；编辑他卡的草稿与编辑态保持不变。 */
  private applyExcerptDeleted(deletedPath: string, plan: ExcerptDeletionPlan, wasSelected: boolean): void {
    this.invalidateExcerptCache(deletedPath);
    this.reviewInFlight.delete(deletedPath);
    if (this.inlineEditExcerptPath === deletedPath) this.inlineEditExcerptPath = null;
    this.excerptDrafts.delete(deletedPath);
    if (this.editingThinkingPath === deletedPath) this.editingThinkingPath = null;
    this.thinkingDrafts.delete(deletedPath);
    if (this.detailDraft?.path === deletedPath) {
      this.detailDraft = null;
      this.detailEditExcerptInfo = false;
    }
    if (wasSelected) {
      this.detailEditExcerptInfo = false;
      this.detailDraft = null;
      this.ai.analogies = null;
      this.ai.analogyError = null;
      this.ai.analogyBusy = false;
      this.ai.excerptPath = null;
      this.selectedExcerptPath = plan.selectedPath;
      this.pendingExcerptPath = null;
    } else if (this.selectedExcerptPath === deletedPath) {
      this.selectedExcerptPath = plan.selectedPath;
    } else if (this.ai.excerptPath === deletedPath) {
      this.ai.excerptPath = null;
      this.ai.analogies = null;
      this.ai.analogyError = null;
      this.ai.analogyBusy = false;
    }
    if (this.pendingExcerptPath === deletedPath) this.pendingExcerptPath = null;
    this.mode = plan.mode;
  }

  // ============ 摘抄详情：信息卡 / 思考卡片 / 教练点评 ============

  private renderExcerptInfoCard(parent: HTMLElement, excerpt: Excerpt): void {
    const sourceBook = excerpt.bookKey ? this.plugin.books.getBookByKey(excerpt.bookKey) : null;
    const card = section(parent, `zz-excerpt-hero-card${excerpt.mood ? ` zz-mood-${excerpt.mood}` : ""}`);
    const head = card.createDiv({ cls: "zz-card-head zz-excerpt-info-head" });

    if (sourceBook) {
      const link = head.createEl("button", {
        cls: "zz-book-link-btn",
        attr: { title: "站内切换到该书详情（不跳转原笔记）" }
      });
      const linkIcon = link.createSpan();
      setIcon(linkIcon, "book-open");
      link.createSpan({ text: sourceBook.name });
      link.addEventListener("click", () => {
        this.selectedBookKey = sourceBook.bookKey;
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
    const editBtn = iconButton(
      metaGroup,
      this.detailEditExcerptInfo ? "取消编辑" : "站内编辑原文与感悟",
      this.detailEditExcerptInfo ? "x" : "pencil",
      () => this.toggleDetailExcerptEdit(excerpt)
    );
    if (this.detailEditExcerptInfo) editBtn.addClass("is-active");

    const editing = this.detailEditExcerptInfo && this.detailDraft?.path === excerpt.path;
    if (editing && this.detailDraft) {
      const fields = card.createDiv({ cls: "zz-field-grid" });
      const quoteField = fields.createDiv({ cls: "zz-field" });
      quoteField.createEl("label", { cls: "zz-field-label", text: "摘抄内容（原文）" });
      const quoteInput = quoteField.createEl("textarea", {
        cls: "zz-textarea",
        attr: { rows: "4", placeholder: "输入摘抄原文…", "data-zz-focus": `detail-quote:${excerpt.path}` }
      });
      quoteInput.value = this.detailDraft.quote;
      quoteInput.addEventListener("input", () => {
        if (this.detailDraft?.path === excerpt.path) this.detailDraft.quote = quoteInput.value;
      });

      const insightField = fields.createDiv({ cls: "zz-field" });
      insightField.createEl("label", { cls: "zz-field-label", text: "个人感悟" });
      const insightInput = insightField.createEl("textarea", {
        cls: "zz-textarea",
        attr: { rows: "2", placeholder: "可选，写下此刻感悟…", "data-zz-focus": `detail-insight:${excerpt.path}` }
      });
      insightInput.value = this.detailDraft.insight;
      insightInput.addEventListener("input", () => {
        if (this.detailDraft?.path === excerpt.path) this.detailDraft.insight = insightInput.value;
      });

      const actions = card.createDiv({ cls: "zz-detail-actions" });
      const cancel = actions.createEl("button", { cls: "zz-btn zz-btn-sm", text: "取消" });
      cancel.addEventListener("click", () => {
        this.detailEditExcerptInfo = false;
        this.detailDraft = null;
        this.render();
      });
      const save = actions.createEl("button", { cls: "zz-btn zz-btn-primary zz-btn-sm", text: "保存" });
      save.addEventListener("click", () => void this.saveDetailExcerptEdit(excerpt));
      return;
    }

    card.createDiv({ cls: "zz-detail-divider" });
    text(card, excerpt.quote ?? "", "zz-hero-quote");
    const place = excerptPlaceLabel(excerpt);
    const metaLine = card.createDiv({ cls: "zz-excerpt-meta-line" });
    metaLine.createSpan({ text: place });
    metaLine.createSpan({ text: excerpt.created ?? "" });
    if (excerpt.insight) {
      text(card, `✦ ${excerpt.insight}`, "zz-insight-line");
    }
  }

  private toggleDetailExcerptEdit(excerpt: Excerpt): void {
    if (this.detailEditExcerptInfo) {
      this.detailEditExcerptInfo = false;
      this.detailDraft = null;
      this.render();
      return;
    }
    this.detailEditExcerptInfo = true;
    this.detailDraft = {
      path: excerpt.path,
      quote: excerpt.quote ?? "",
      insight: excerpt.insight ?? ""
    };
    this.render();
  }

  private async saveDetailExcerptEdit(excerpt: Excerpt): Promise<void> {
    const draft = this.detailDraft;
    if (!draft || draft.path !== excerpt.path) return;
    const quote = draft.quote.trim();
    if (!quote) {
      new Notice("摘抄内容不能为空");
      return;
    }
    try {
      await this.plugin.excerpts.updateExcerptFields(excerpt.file, {
        quote,
        insight: draft.insight.trim()
      });
      this.detailEditExcerptInfo = false;
      this.detailDraft = null;
      new Notice("摘抄已保存");
      if (!this.closed) this.render();
    } catch (error) {
      new Notice(`摘抄保存失败：${error instanceof Error ? error.message : String(error)}`);
    }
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
        new Notice("文件已在外部更新，已重新读取；未保存的思考草稿仍保留");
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
    box.createDiv({ cls: "zz-ai-error-text", text: `摘抄正文读取失败：${message}` });
    iconTextButton(box, "重试", "refresh-cw", () => {
      this.ensureExcerptNotes(excerpt, { retry: true });
      this.render();
    }, { small: true });
    if (this.thinkingDrafts.has(excerpt.path)) {
      box.createDiv({ cls: "zz-thinking-hint", text: "未保存的思考草稿已保留，重试成功后可继续编辑。" });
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

    const card = section(parent);
    const head = card.createDiv({ cls: "zz-card-head" });
    const titleGroup = head.createDiv({ cls: "zz-card-head-title" });
    const brain = titleGroup.createSpan();
    setIcon(brain, "brain");
    titleGroup.createSpan({ text: "思考卡片" });
    if (status === "loading") {
      titleGroup.createSpan({ cls: "zz-mini-badge", text: "加载中" });
    } else if (status === "error") {
      titleGroup.createSpan({ cls: "zz-mini-badge is-error", text: "读取失败" });
    } else {
      titleGroup.createSpan({
        cls: `zz-mini-badge${editing ? (draftDirty ? " is-warn" : " is-active") : " is-done"}`,
        text: editing ? (draftDirty ? "未保存草稿" : "编辑态") : "已保存"
      });
    }

    if (status === "loaded") {
      const editBtn = iconButton(head, editing ? "取消编辑" : "编辑思考卡片", editing ? "x" : "pen-line", () => {
        this.toggleThinkingEditing(excerpt);
      });
      if (editing) editBtn.addClass("is-active");
    }

    if (status === "loading") {
      card.createDiv({ cls: "zz-coach-loading", text: "正在读取摘抄正文…" });
      return;
    }
    if (status === "error" || !isExcerptNotesReady(status)) {
      this.renderNotesLoadError(card, excerpt, state?.error ?? "摘抄正文尚未就绪");
      return;
    }
    if (!data) {
      this.renderNotesLoadError(card, excerpt, "摘抄正文缓存缺失");
      return;
    }

    if (editing) {
      const editDraft = draft ?? { ...data.thinking };
      if (!draft) this.thinkingDrafts.set(path, editDraft);
      this.renderThinkingFields(card, excerpt, editDraft);
      const actions = card.createDiv({ cls: "zz-detail-actions" });
      const cancel = actions.createEl("button", { cls: "zz-btn zz-btn-sm", text: "取消" });
      cancel.addEventListener("click", () => {
        this.editingThinkingPath = null;
        this.thinkingDrafts.delete(path);
        this.render();
      });
      const save = actions.createEl("button", { cls: "zz-btn zz-btn-primary zz-btn-sm", text: "保存思考" });
      save.addEventListener("click", () => void this.saveThinking(excerpt));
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
      this.ai.analogies = null;
      this.ai.analogyError = null;
      this.render();
      return;
    }
    const data = this.notesData.get(path);
    if (!data) return;
    this.editingThinkingPath = path;
    if (!this.thinkingDrafts.has(path)) {
      this.thinkingDrafts.set(path, { ...data.thinking });
    }
    this.render();
  }

  /** 展示态：思考路径在前，最终解释落在最底；主题在标题旁。 */
  private renderThinkingDisplay(parent: HTMLElement, excerpt: Excerpt, draft: ThinkingCard): void {
    if (!hasThinkingContent(draft)) {
      const emptyRow = parent.createDiv({ cls: "zz-thinking-empty-row" });
      emptyRow.createSpan({
        cls: "zz-thinking-empty-text",
        text: "这张卡片还没有思考内容，点右侧开始写费曼六步。"
      });
      iconTextButton(emptyRow, "开始填写", "pencil", () => {
        this.toggleThinkingEditing(excerpt);
      }, { small: true });
      return;
    }

    const topic = draft.topic.trim();
    if (topic) {
      parent.createDiv({ cls: "zz-topic-caption", text: topic });
    }

    const steps = THINKING_FIELDS
      .filter((field) => field.key !== "topic" && field.key !== "final")
      .map((field) => ({ label: field.label, value: draft[field.key].trim() }))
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
      label.createSpan({ text: "最终解释" });
      finalBox.createDiv({ cls: "zz-final-text", text: finalText });
    } else {
      text(parent, "还没写下最终解释，点右上角铅笔补充。", "zz-thinking-hint");
    }
  }

  /** 六个思考字段（编辑态），类比字段带 AI「推荐类比」。 */
  private renderThinkingFields(parent: HTMLElement, excerpt: Excerpt, draft: ThinkingCard): void {
    const fields = parent.createDiv({ cls: "zz-field-grid" });
    for (const field of THINKING_FIELDS) {
      const fieldEl = fields.createDiv({ cls: "zz-field" });
      this.renderThinkingField(fieldEl, excerpt, draft, field.key);
    }
  }

  private renderThinkingField(
    fieldEl: HTMLElement,
    excerpt: Excerpt,
    draft: ThinkingCard,
    key: keyof ThinkingCard
  ): void {
    const field = THINKING_FIELDS.find((item) => item.key === key);
    if (!field) return;
    const head = fieldEl.createDiv({ cls: "zz-field-head" });
    const label = head.createEl("label", { cls: "zz-field-label" });
    label.createSpan({ text: field.label });
    label.createSpan({ cls: "zz-field-en", text: `· ${field.title}` });

    const activeAi = this.ai.excerptPath === excerpt.path;
    if (field.key === "analogy") {
      const aiBtn = iconTextButton(head, "推荐类比", "sparkles", () => {
        void this.requestAnalogies(excerpt, { ...draft });
      }, { small: true, className: "zz-ai-inline-btn" });
      aiBtn.disabled = activeAi && this.ai.analogyBusy;
      this.renderAiSuggestion(fieldEl, excerpt);
    }

    const textarea = fieldEl.createEl("textarea", {
      cls: "zz-textarea",
      attr: {
        rows: "2",
        placeholder: field.hint,
        "data-field": field.key,
        "data-zz-focus": `thinking:${excerpt.path}:${field.key}`
      }
    });
    textarea.value = draft[field.key];
    textarea.addEventListener("input", () => {
      const current = this.thinkingDrafts.get(excerpt.path);
      if (!current) return;
      current[field.key] = textarea.value;
      this.thinkingDrafts.set(excerpt.path, current);
    });
  }

  /** 渲染类比候选建议区（编辑态，类比字段下方）。 */
  private renderAiSuggestion(parent: HTMLElement, excerpt: Excerpt): void {
    if (this.ai.excerptPath !== excerpt.path) return;

    if (this.ai.analogyBusy) {
      const loading = parent.createDiv({ cls: "zz-ai-suggestions" });
      loading.createSpan({ cls: "zz-muted", text: "AI 思考中…" });
      return;
    }
    if (this.ai.analogyError) {
      const err = parent.createDiv({ cls: "zz-ai-suggestions zz-ai-error" });
      err.createDiv({ cls: "zz-ai-error-text", text: this.ai.analogyError });
      return;
    }
    if (this.ai.analogies && this.ai.analogies.length > 0) {
      const panel = parent.createDiv({ cls: "zz-ai-suggestions" });
      const panelHead = panel.createDiv({ cls: "zz-ai-sug-label" });
      panelHead.createSpan({ text: "候选类比 · 点击填入" });
      const closeBtn = iconButton(panelHead, "关闭候选类比", "x", () => {
        this.ai.analogies = null;
        this.render();
      });
      closeBtn.addClass("zz-icon-btn-sm");
      for (const analogy of this.ai.analogies) {
        const item = panel.createEl("button", { cls: "zz-analogy-option", text: analogy });
        item.addEventListener("click", () => {
          const current = this.thinkingDrafts.get(excerpt.path);
          if (!current) return;
          current.analogy = analogy;
          this.thinkingDrafts.set(excerpt.path, current);
          this.ai.analogies = null;
          new Notice("已填入「类比」字段");
          this.render();
        });
      }
    }
  }

  private renderCoachReviewCard(parent: HTMLElement, excerpt: Excerpt): void {
    this.ensureExcerptNotes(excerpt);
    const path = excerpt.path;
    const state = this.notesStates.get(path);
    const status = state?.status ?? "loading";

    const card = parent.createDiv({ cls: "zz-coach-card" });
    const head = card.createDiv({ cls: "zz-card-head" });
    const title = head.createDiv({ cls: "zz-card-head-title" });
    const iconEl = title.createSpan();
    setIcon(iconEl, "sparkles");
    title.createSpan({ text: "教练点评" });

    if (status === "loading") {
      card.createDiv({ cls: "zz-coach-loading", text: "正在读取摘抄正文…" });
      return;
    }
    if (status === "error" || !isExcerptNotesReady(status)) {
      this.renderNotesLoadError(card, excerpt, state?.error ?? "摘抄正文尚未就绪");
      return;
    }

    const persisted = this.notesData.get(path)?.review ?? null;
    const busy = this.reviewInFlight.has(path);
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
      iconButton(headRight, "重新生成 AI 点评", "wand-sparkles", () => runCoach());
    } else {
      iconTextButton(head, "AI 点评", "wand-sparkles", () => runCoach(), { small: true });
    }

    if (busy) {
      card.createDiv({ cls: "zz-coach-loading", text: "AI 思考中…" });
      return;
    }
    if (error) {
      card.createDiv({ cls: "zz-ai-error-text", text: error });
    }
    if (persisted) {
      this.renderCoachReviewBody(card, persisted);
      this.renderCoachFootnote(card, "苏格拉底式引导 · 不代写", "编辑时可实时对照");
    } else {
      card.createDiv({
        cls: "zz-coach-empty-text",
        text: "点击右上角魔杖，AI 教练会围绕你的六步思考给出「亮点 / 可再深挖 / 可以想想」与星标评分（苏格拉底式提问，不代写）。"
      });
      this.renderCoachFootnote(card, "写入文末 quote callout", "宽屏右侧对照");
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
      attr: { "aria-label": `评分 ${score} 分` }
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
      block.createSpan({ cls: "zz-review-tag", text: "亮点" });
      block.createDiv({ cls: "zz-review-text", text: review.praise });
    }
    if (review.gaps) {
      const block = parent.createDiv({ cls: "zz-review-section" });
      block.createSpan({ cls: "zz-review-tag", text: "可再深挖" });
      block.createDiv({ cls: "zz-review-text", text: review.gaps });
    }
    if (review.questions.length > 0) {
      const block = parent.createDiv({ cls: "zz-review-section" });
      block.createSpan({ cls: "zz-review-tag", text: "可以想想" });
      const list = block.createEl("ul", { cls: "zz-review-list" });
      for (const question of review.questions) {
        list.createEl("li", { text: question });
      }
    }
  }

  private async requestAnalogies(excerpt: Excerpt, draft: ThinkingCard): Promise<void> {
    const bookName = this.plugin.books.getBookByKey(excerpt.bookKey ?? "")?.name ?? "";
    const targetPath = excerpt.path;
    const thinkingSnapshot: ThinkingCard = { ...draft };
    const quoteSnapshot = excerpt.quote ?? "";
    this.ai.excerptPath = targetPath;
    this.ai.analogyBusy = true;
    this.ai.analogies = null;
    this.ai.analogyError = null;
    if (!this.closed) this.render();
    try {
      const analogies = await this.plugin.thinkingAi.recommendAnalogies(
        this.plugin.settings.aiModel, bookName, quoteSnapshot, thinkingSnapshot
      );
      if (this.ai.excerptPath === targetPath) {
        this.ai.analogies = analogies;
      }
    } catch (error) {
      if (this.ai.excerptPath === targetPath) {
        this.ai.analogyError = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (this.ai.excerptPath === targetPath) {
        this.ai.analogyBusy = false;
      }
      if (!this.closed) this.render();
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
      failureMessage = error instanceof Error ? error.message : String(error);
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
          new Notice("点评已写入笔记");
        } else {
          new Notice(`AI 点评已写回${bookName ? `《${bookName}》` : ""}对应笔记`);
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
      new Notice("摘抄正文尚未加载完成，无法保存思考卡片");
      return;
    }
    const draft = this.thinkingDrafts.get(path);
    if (!draft) {
      new Notice("没有可保存的内容");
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
      this.ai.analogies = null;
      new Notice("思考卡片已保存");
      if (!this.closed) this.render();
    } catch (error) {
      new Notice(`思考卡片保存失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ============ 通用 ============

  private renderCrumbLink(parent: HTMLElement, label: string, icon: string, onClick: () => void): void {
    const btn = parent.createEl("button", { cls: "zz-crumb-link", attr: { title: `返回${label}` } });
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
    const el = document.createElement("div");
    el.className = "zz-tooltip";
    el.setAttribute("role", "tooltip");
    document.body.appendChild(el);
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
