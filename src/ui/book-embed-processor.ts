/**
 * 拾墨卡片块渲染器：注册 ```zhaizhai-book 代码块处理器，并用 MarkdownRenderChild
 * 托管生命周期（自动注销 vault / metadataCache 事件、200ms 防抖、设置保存刷新）。
 *
 * 数据读取全部走 app.metadataCache（BookService / ExcerptService 同步内存缓存）；
 * DOM 全部用 Obsidian DOM API 与 textContent 构建，不拼接 HTML。
 */
import { MarkdownRenderChild, TFile, normalizePath, setIcon } from "obsidian";
import type { MarkdownPostProcessorContext } from "obsidian";
import type { App } from "obsidian";
import type { Book, Excerpt, ZhaiZhaiSettings } from "../types";
import {
  BOOK_EMBED_COPY,
  BOOK_EMBED_DEBOUNCE_MS,
  BOOK_EMBED_LANGUAGE,
  buildEmbedCardAriaLabel,
  buildEmbedMoodCssVars,
  buildEmbedMoodPaletteMap,
  buildEmbedWorkspaceLabel,
  deriveBookEmbedEmptyState,
  filterEmbedExcerpts,
  formatEmbedCountLabel,
  formatEmbedExcerptDate,
  formatEmbedExpandLabel,
  formatEmbedFooterSummary,
  formatEmbedTags,
  lockRandomOrder,
  paginateEmbedExcerpts,
  parseBookEmbedParams,
  resolveBookEmbedSource,
  sortEmbedExcerpts,
  type BookEmbedEmptyState,
  type BookEmbedParams,
  type BookEmbedSort,
  type BookEmbedSourceResolution
} from "../utils/book-embed-logic";
import { normalizeBookKey } from "../utils/book-key";
import type { MoodPalettePair } from "../utils/mood-colors";
import { renderInsightCompact } from "../utils/insight-markdown";
import { excerptPlaceLabel } from "../utils/view-logic";
import { getCurrentLocale, t } from "../i18n";

/** 卡片块渲染需要的最小插件宿主（真实 ZhaiZhaiPlugin 与测试替身均满足）。 */
export interface BookEmbedPluginHost {
  app: App;
  books: {
    getBookByKey(bookKey: string): Book | null;
    getBookByPath(path: string): Book | null;
  };
  excerpts: {
    listExcerptsForBookRecord(book: Book): Excerpt[];
    listExcerptsForBook(bookKey: string): Excerpt[];
  };
  settings: ZhaiZhaiSettings;
  registerMarkdownCodeBlockProcessor?(
    language: string,
    handler: (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => Promise<unknown> | void,
    sortOrder?: number
  ): unknown;
  registerBookEmbedRefresh?(listener: () => void): () => void;
  showExcerptInWorkspace?(
    path: string,
    options?: { returnTo?: "book-detail" | "excerpts" | "explore"; bookKey?: string }
  ): Promise<void>;
  showBookInWorkspace?(target: { key?: string; path?: string }): Promise<void>;
  openNewExcerptForBook?(book: Book): void;
}

/** 注册 ```zhaizhai-book 代码块处理器；每个块由 ctx.addChild 托管的 RenderChild 负责。 */
export function registerBookEmbedProcessor(plugin: BookEmbedPluginHost): void {
  if (typeof plugin.registerMarkdownCodeBlockProcessor !== "function") return;
  plugin.registerMarkdownCodeBlockProcessor(BOOK_EMBED_LANGUAGE, (source, el, ctx) => {
    const child = new BookEmbedRenderChild(el, source, ctx, plugin);
    ctx.addChild(child);
  });
}

const SORT_BUTTONS: readonly BookEmbedSort[] = ["random", "newest", "chapter"];

export class BookEmbedRenderChild extends MarkdownRenderChild {
  readonly source: string;
  private readonly plugin: BookEmbedPluginHost;
  private readonly ctx: MarkdownPostProcessorContext;
  private readonly params: BookEmbedParams;

  private currentSort: BookEmbedSort;
  private expanded = false;
  private shuffledPaths: string[] | null = null;
  private forceShuffleRequested = false;
  private shuffleSpinVisible = false;

  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private spinTimer: ReturnType<typeof setTimeout> | null = null;
  private settingsUnsubscribe: (() => void) | null = null;

  private started = false;
  private unloaded = false;
  private listenersRegistered = false;
  private cacheResolved = false;
  private waitingForCache = false;
  private currentBookPath: string | null = null;
  private renderCount = 0;

  constructor(
    containerEl: HTMLElement,
    source: string,
    ctx: MarkdownPostProcessorContext,
    plugin: BookEmbedPluginHost
  ) {
    super(containerEl);
    this.source = source;
    this.ctx = ctx;
    this.plugin = plugin;
    this.params = parseBookEmbedParams(source);
    this.currentSort = this.params.sort;
  }

  /** 测试与诊断用：累计完整重绘次数。 */
  getRenderCount(): number {
    return this.renderCount;
  }

  onload(): void {
    if (this.started || this.unloaded) return;
    this.started = true;
    this.registerListeners();
    this.subscribeSettings();
    this.renderNow();
  }

  onunload(): void {
    if (this.unloaded) return;
    this.unloaded = true;
    this.waitingForCache = false;
    if (this.renderTimer !== null) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    if (this.spinTimer !== null) {
      clearTimeout(this.spinTimer);
      this.spinTimer = null;
    }
    if (this.settingsUnsubscribe) {
      try {
        this.settingsUnsubscribe();
      } catch {
        // 忽略取消订阅异常，保证卸载继续。
      }
      this.settingsUnsubscribe = null;
    }
  }

  private registerListeners(): void {
    if (this.listenersRegistered) return;
    this.listenersRegistered = true;
    const metadataCache = this.plugin.app?.metadataCache;
    if (metadataCache && typeof metadataCache.on === "function") {
      this.registerEvent(metadataCache.on("changed", (file: TFile) => {
        this.handlePathChanged(file?.path ?? "");
      }));
      this.registerEvent(metadataCache.on("resolved", () => {
        this.handleMetadataResolved();
      }));
    }
    const vault = this.plugin.app?.vault;
    if (vault && typeof vault.on === "function") {
      this.registerEvent(vault.on("create", (file: TFile) => {
        this.handlePathChanged(file?.path ?? "");
      }));
      this.registerEvent(vault.on("delete", (file: TFile) => {
        this.handlePathChanged(file?.path ?? "");
      }));
      this.registerEvent(vault.on("rename", (file: TFile, oldPath: string) => {
        this.handlePathChanged(oldPath);
        this.handlePathChanged(file?.path ?? "");
      }));
    }
    const workspace = this.plugin.app?.workspace;
    if (workspace && typeof workspace.on === "function") {
      this.registerEvent(workspace.on("layout-change", () => {
        if (!this.unloaded && this.waitingForCache) this.renderNow();
      }));
    }
  }

  private subscribeSettings(): void {
    if (typeof this.plugin.registerBookEmbedRefresh !== "function") return;
    try {
      const unsubscribe = this.plugin.registerBookEmbedRefresh(() => {
        if (this.unloaded) return;
        this.renderNow();
      });
      if (typeof unsubscribe === "function") this.settingsUnsubscribe = unsubscribe;
    } catch {
      this.settingsUnsubscribe = null;
    }
  }

  private isRelevantPath(path: string): boolean {
    const raw = String(path ?? "").trim();
    if (!raw) return false;
    const normalized = normalizePath(raw);
    const sourcePath = normalizePath(String(this.ctx.sourcePath ?? ""));
    if (sourcePath && normalized === sourcePath) return true;
    if (this.currentBookPath && normalized === normalizePath(this.currentBookPath)) return true;
    const excerptsFolder = normalizePath(String(this.plugin.settings.excerptsFolder ?? ""));
    if (!excerptsFolder) return false;
    return normalized === excerptsFolder || normalized.startsWith(`${excerptsFolder}/`);
  }

  private handlePathChanged(path: string): void {
    if (this.unloaded) return;
    if (!this.isRelevantPath(path)) return;
    this.scheduleRender();
  }

  private scheduleRender(delay = BOOK_EMBED_DEBOUNCE_MS): void {
    if (this.unloaded) return;
    if (this.renderTimer !== null) clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      if (!this.unloaded) this.renderNow();
    }, delay);
  }

  private handleMetadataResolved(): void {
    if (this.unloaded) return;
    this.cacheResolved = true;
    if (this.waitingForCache) {
      this.waitingForCache = false;
      this.renderNow();
    }
  }

  private lookupBookByKey(bookKey: string): Book | null {
    try {
      return this.plugin.books.getBookByKey(bookKey);
    } catch {
      return null;
    }
  }

  private lookupBookByPath(path: string): Book | null {
    try {
      return this.plugin.books.getBookByPath(path);
    } catch {
      return null;
    }
  }

  private lookupExcerpts(resolution: BookEmbedSourceResolution): Excerpt[] {
    try {
      if (resolution.book) return this.plugin.excerpts.listExcerptsForBookRecord(resolution.book);
      if (resolution.fallbackLookupKey) return this.plugin.excerpts.listExcerptsForBook(resolution.fallbackLookupKey);
      return [];
    } catch {
      return [];
    }
  }

  renderNow(): void {
    if (this.unloaded) return;
    const container = this.containerEl;
    if (!container) return;
    if (this.renderTimer !== null) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.renderCount += 1;
    container.empty();

    const app = this.plugin.app;
    const sourcePath = String(this.ctx.sourcePath ?? "");
    const workspace = app?.workspace;
    const layoutReady = workspace ? workspace.layoutReady !== false : true;

    let sourceFile: TFile | null = null;
    if (sourcePath && app?.vault && typeof app.vault.getAbstractFileByPath === "function") {
      const abstract = app.vault.getAbstractFileByPath(sourcePath);
      if (abstract instanceof TFile) sourceFile = abstract;
    }
    const cache = sourceFile && app?.metadataCache && typeof app.metadataCache.getFileCache === "function"
      ? app.metadataCache.getFileCache(sourceFile)
      : null;
    const cacheFrontmatter = (cache?.frontmatter ?? null) as Record<string, unknown> | null;
    const ctxFrontmatter = (this.ctx.frontmatter ?? null) as Record<string, unknown> | null;
    // metadataCache 的 frontmatter.book_key 优先；缓存缺失/尚未就绪时回退 ctx.frontmatter.book_key。
    const cachedFrontmatterKey = normalizeBookKey(cacheFrontmatter?.book_key);
    const frontmatterKey = cachedFrontmatterKey || normalizeBookKey(ctxFrontmatter?.book_key);
    const cacheUnavailable = Boolean(sourceFile) && !cache;
    if (!layoutReady || (cacheUnavailable && !this.cacheResolved)) {
      this.waitingForCache = true;
      const root = container.createDiv({ cls: "zz-book-embed" });
      root.createDiv({
        cls: "zz-be-loading",
        text: BOOK_EMBED_COPY.loading,
        attr: { role: "status", "aria-live": "polite" }
      });
      return;
    }
    this.waitingForCache = false;

    let bookByKey: Book | null = null;
    if (this.params.bookKey) bookByKey = this.lookupBookByKey(this.params.bookKey);
    else if (frontmatterKey) bookByKey = this.lookupBookByKey(frontmatterKey);
    const bookByPath = this.params.bookKey ? null : this.lookupBookByPath(sourcePath);
    const resolution = resolveBookEmbedSource({
      explicitBookKey: this.params.bookKey,
      frontmatterBookKey: frontmatterKey,
      sourcePath,
      bookByKey,
      bookByPath
    });
    this.currentBookPath = resolution.book?.path ?? null;

    if (resolution.via === "none") {
      const root = container.createDiv({ cls: "zz-book-embed" });
      root.createDiv({ cls: "zz-be-hint", text: BOOK_EMBED_COPY.missingBookKey });
      return;
    }

    const bookExcerpts = this.lookupExcerpts(resolution);
    const filtered = filterEmbedExcerpts(bookExcerpts, this.params);
    const ordered = this.orderExcerpts(filtered);
    const pagination = paginateEmbedExcerpts(ordered, this.params.limit, this.expanded);
    const paletteMap = buildEmbedMoodPaletteMap(
      this.plugin.settings.moods ?? [],
      bookExcerpts,
      this.plugin.settings.moodColors
    );
    const empty = deriveBookEmbedEmptyState({
      hasBook: true,
      bookName: resolution.bookName,
      bookExcerptCount: bookExcerpts.length,
      filteredCount: filtered.length
    });

    const root = container.createDiv({
      cls: "zz-book-embed",
      attr: {
        "data-book-key": resolution.bookKey || resolution.book?.bookKey || "",
        "data-sort": this.currentSort
      }
    });
    this.renderToolbar(root, resolution, filtered.length);
    if (empty) {
      this.renderEmpty(root, empty, resolution);
      return;
    }

    const grid = root.createDiv({ cls: "zz-be-grid" });
    for (const excerpt of pagination.visible) {
      this.renderCard(grid, excerpt, resolution, paletteMap);
    }
    if (pagination.total > 0) {
      const footerBar = root.createDiv({ cls: "zz-be-footer-bar" });
      footerBar.createSpan({
        cls: "zz-be-footer-summary",
        text: formatEmbedFooterSummary(pagination.visible.length, pagination.total)
      });
      if (pagination.hiddenCount > 0) {
        const expandBtn = footerBar.createEl("button", {
          cls: "zz-be-expand-btn",
          text: formatEmbedExpandLabel(pagination.hiddenCount),
          attr: { type: "button" }
        });
        expandBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.expanded = true;
          this.renderNow();
        });
      }
    }
  }

  private orderExcerpts(filtered: Excerpt[]): Excerpt[] {
    if (this.currentSort !== "random") {
      return sortEmbedExcerpts(filtered, this.currentSort);
    }
    const force = this.forceShuffleRequested;
    this.forceShuffleRequested = false;
    const ordered = lockRandomOrder(filtered, this.shuffledPaths, { forceReshuffle: force });
    this.shuffledPaths = ordered.map((excerpt) => excerpt.path);
    return ordered;
  }

  private renderToolbar(root: HTMLElement, resolution: BookEmbedSourceResolution, totalCount: number): void {
    const toolbar = root.createDiv({ cls: "zz-be-toolbar" });
    if (resolution.book) {
      const openBookBtn = toolbar.createEl("button", {
        cls: "zz-be-open-book",
        attr: { type: "button", title: BOOK_EMBED_COPY.openBookButton }
      });
      const iconEl = openBookBtn.createSpan({ cls: "zz-be-btn-icon", attr: { "aria-hidden": "true" } });
      setIcon(iconEl, "book-open");
      openBookBtn.createSpan({ text: BOOK_EMBED_COPY.openBookButton });
      openBookBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        this.openBook(resolution);
      });
    }
    const right = toolbar.createDiv({ cls: "zz-be-toolbar-right" });
    if (totalCount > 0) {
      const sortGroup = right.createDiv({
        cls: "zz-be-sort-group",
        attr: { role: "group", "aria-label": t("embed.sortGroupAria") }
      });
      for (const sort of SORT_BUTTONS) {
        const btn = sortGroup.createEl("button", {
          cls: "zz-be-sort-btn",
          text: BOOK_EMBED_COPY.sortLabels[sort],
          attr: {
            type: "button",
            "data-sort": sort,
            "aria-pressed": this.currentSort === sort ? "true" : "false"
          }
        });
        btn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.setSort(sort);
        });
      }
      right.createSpan({ cls: "zz-be-toolbar-sep", attr: { "aria-hidden": "true" } });
      const shuffleBtn = right.createEl("button", {
        cls: `zz-be-shuffle-btn${this.shuffleSpinVisible ? " is-spinning" : ""}`,
        attr: {
          type: "button",
          title: BOOK_EMBED_COPY.shuffleButton,
          "aria-label": t("embed.shuffleAria", { label: BOOK_EMBED_COPY.shuffleButton })
        }
      });
      setIcon(shuffleBtn, "shuffle");
      shuffleBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        this.shuffle();
      });
    }
    right.createSpan({ cls: "zz-be-count", text: formatEmbedCountLabel(totalCount) });
  }

  private renderEmpty(root: HTMLElement, empty: BookEmbedEmptyState, resolution: BookEmbedSourceResolution): void {
    const wrap = root.createDiv({ cls: "zz-be-empty" });
    wrap.createEl("p", { cls: "zz-be-empty-text", text: empty.message });
    if (empty.showNewExcerptButton && resolution.book) {
      const book = resolution.book;
      const btn = wrap.createEl("button", {
        cls: "zz-be-new-excerpt",
        text: BOOK_EMBED_COPY.newExcerptButton,
        attr: { type: "button" }
      });
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        this.openNewExcerpt(book);
      });
    }
  }

  private renderCard(
    parent: HTMLElement,
    excerpt: Excerpt,
    resolution: BookEmbedSourceResolution,
    paletteMap: Readonly<Record<string, MoodPalettePair>>
  ): void {
    const mood = String(excerpt.mood ?? "").trim();
    const moodVars = mood ? buildEmbedMoodCssVars(mood, paletteMap) : null;
    const bookKey = resolution.bookKey || resolution.book?.bookKey || "";
    const card = parent.createEl("article", {
      cls: `zz-be-card${moodVars ? " zz-mood-themed" : ""}`,
      attr: {
        "data-mood": moodVars ? mood : "none",
        role: "button",
        tabindex: "0",
        "aria-label": buildEmbedCardAriaLabel(excerpt)
      }
    });
    if (moodVars) {
      for (const [name, value] of Object.entries(moodVars.light)) card.style.setProperty(name, value);
      for (const [name, value] of Object.entries(moodVars.dark)) card.style.setProperty(name, value);
    }

    card.createDiv({ cls: "zz-be-card-bar", attr: { "aria-hidden": "true" } });
    const openNoteBtn = card.createEl("button", {
      cls: "zz-be-open-note",
      attr: {
        type: "button",
        title: BOOK_EMBED_COPY.openWorkspaceButton,
        "aria-label": buildEmbedWorkspaceLabel(excerpt.path)
      }
    });
    setIcon(openNoteBtn, "layout-grid");
    openNoteBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openExcerptDetail(excerpt, bookKey);
    });

    const inner = card.createDiv({ cls: "zz-be-card-inner" });
    const tagsData = formatEmbedTags(excerpt.tags);
    if (tagsData.visible.length > 0) {
      const top = inner.createDiv({ cls: "zz-be-card-top" });
      const tagsWrap = top.createDiv({ cls: "zz-be-tags" });
      for (const label of tagsData.visible) {
        tagsWrap.createSpan({ cls: "zz-be-tag", text: label, attr: { title: label } });
      }
      if (tagsData.hiddenCount > 0) {
        tagsWrap.createSpan({
          cls: "zz-be-tag zz-be-tag--more",
          text: `+${tagsData.hiddenCount}`,
          attr: {
            title: t("embed.allTagsTitle", {
              tags: tagsData.all.join(t("common.listSeparator"))
            })
          }
        });
      }
    }

    inner.createEl("p", { cls: "zz-be-excerpt", text: excerpt.quote ?? "" });

    const insightText = String(excerpt.insight ?? "").trim();
    if (insightText) {
      const insightWrap = inner.createDiv({ cls: "zz-be-insight" });
      const insightBody = insightWrap.createDiv({ cls: "zz-be-insight-body" });
      renderInsightCompact(insightBody, insightText, {
        cls: "zz-be-insight-line",
        prefix: "✦",
        prefixClass: "zz-be-insight-mark"
      });
    }

    const footer = inner.createDiv({ cls: "zz-be-card-footer" });
    const place = localizedPlaceLabel(excerpt);
    if (place) footer.createSpan({ cls: "zz-be-chapter", text: place });
    const dateLabel = formatEmbedExcerptDate(excerpt.created);
    if (dateLabel) footer.createSpan({ cls: "zz-be-date", text: dateLabel });

    card.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openOriginalNote(excerpt.path, Boolean(event.metaKey || event.ctrlKey));
    });
    card.addEventListener("keydown", (event) => {
      if (event.target !== card) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      this.openOriginalNote(excerpt.path, Boolean(event.metaKey || event.ctrlKey));
    });
  }

  private setSort(sort: BookEmbedSort): void {
    if (this.currentSort === sort) return;
    this.currentSort = sort;
    this.renderNow();
  }

  private shuffle(): void {
    this.currentSort = "random";
    this.forceShuffleRequested = true;
    this.shuffleSpinVisible = true;
    this.renderNow();
    if (this.spinTimer !== null) clearTimeout(this.spinTimer);
    this.spinTimer = setTimeout(() => {
      this.spinTimer = null;
      this.shuffleSpinVisible = false;
      if (this.unloaded) return;
      const btn = this.containerEl.querySelector(".zz-be-shuffle-btn");
      btn?.classList.remove("is-spinning");
    }, 360);
  }

  private openExcerptDetail(excerpt: Excerpt, bookKey: string): void {
    const handler = this.plugin.showExcerptInWorkspace;
    if (typeof handler === "function") {
      try {
        const result = handler.call(this.plugin, excerpt.path, {
          returnTo: "book-detail",
          bookKey: bookKey || undefined
        });
        if (result && typeof (result as Promise<void>).catch === "function") {
          (result as Promise<void>).catch(() => undefined);
        }
      } catch {
        // 打开工作台失败时不阻断卡片交互。
      }
      return;
    }
    this.openOriginalNote(excerpt.path, false);
  }

  private openOriginalNote(path: string, newLeaf: boolean): void {
    const workspace = this.plugin.app?.workspace;
    if (!workspace || typeof workspace.openLinkText !== "function") return;
    const linkPath = String(path ?? "").trim();
    if (!linkPath) return;
    try {
      const sourcePath = String(this.ctx.sourcePath ?? "");
      const result = workspace.openLinkText(linkPath, sourcePath, newLeaf) as unknown;
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => undefined);
      }
    } catch {
      // 忽略打开原笔记异常。
    }
  }

  private openBook(resolution: BookEmbedSourceResolution): void {
    const handler = this.plugin.showBookInWorkspace;
    if (typeof handler !== "function") return;
    const target = resolution.book
      ? { key: resolution.book.bookKey || resolution.bookKey || undefined, path: resolution.book.path }
      : { key: resolution.bookKey || undefined };
    try {
      const result = handler.call(this.plugin, target);
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => undefined);
      }
    } catch {
      // 忽略打开书籍异常。
    }
  }

  private openNewExcerpt(book: Book): void {
    const handler = this.plugin.openNewExcerptForBook;
    if (typeof handler === "function") {
      try {
        handler.call(this.plugin, book);
      } catch {
        // 忽略打开表单异常。
      }
      return;
    }
    const showBook = this.plugin.showBookInWorkspace;
    if (typeof showBook === "function") {
      try {
        const result = showBook.call(this.plugin, { key: book.bookKey || undefined, path: book.path });
        if (result && typeof (result as Promise<void>).catch === "function") {
          (result as Promise<void>).catch(() => undefined);
        }
      } catch {
        // 忽略回退跳转异常。
      }
    }
  }
}

/** 卡片底部章节/页码：中文沿用既有 excerptPlaceLabel，英文按当前语言拼接。 */
function localizedPlaceLabel(excerpt: Pick<Excerpt, "chapter" | "page">): string {
  if (getCurrentLocale() === "zh") return excerptPlaceLabel(excerpt);
  const chapter = excerpt.chapter !== undefined && excerpt.chapter !== null && excerpt.chapter !== 0
    ? t("common.placeChapter", { chapter: excerpt.chapter })
    : "";
  const page = excerpt.page !== undefined && excerpt.page !== null
    ? t("common.placePage", { page: excerpt.page })
    : "";
  return [chapter, page].filter(Boolean).join(t("common.inlineSeparator"));
}
