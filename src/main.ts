import { Notice, Plugin, normalizePath } from "obsidian";
import { ExcerptService } from "./services/excerpt-service";
import { BookService } from "./services/book-service";
import { ImportService } from "./services/import-service";
import { openBookCardMigrationFlow } from "./services/book-card-migration-service";
import { ThinkingAi } from "./services/ai/thinking-ai";
import { ZhaiZhaiSettingTab, normalizeSettings, type FolderFocusField } from "./settings";
import { ZHAIZHAI_VIEW_TYPE, type Book, type ZhaiZhaiSettings } from "./types";
import { BookFormModal } from "./ui/book-form-modal";
import { registerBookEmbedProcessor } from "./ui/book-embed-processor";
import { ExcerptFormModal } from "./ui/excerpt-form-modal";
import { ZhaiZhaiView } from "./ui/center-view";
import { classifyZhaiZhaiLeaves, isMainAreaLeaf, type ExcerptReturnTo } from "./utils/view-logic";
import { MoodThemeStyleController, createMoodThemeDocumentHost } from "./utils/mood-theme";
import { getCurrentLocale, setLanguageFromSettings, t, type TranslationKey } from "./i18n";
import { scheduleTimeout } from "./utils/timers";

interface LocalizedCommandDefinition {
  id: string;
  nameKey: TranslationKey;
  callback: () => void | Promise<void>;
}

export default class ZhaiZhaiPlugin extends Plugin {
  settings: ZhaiZhaiSettings;
  books: BookService;
  excerpts: ExcerptService;
  thinkingAi: ThinkingAi;
  imports: ImportService;
  private unloaded = false;
  private settingTab: ZhaiZhaiSettingTab | null = null;
  private moodThemeStyle: MoodThemeStyleController | null = null;
  private moodThemePopoutDocuments = new Set<Document>();
  private bookEmbedRefreshListeners = new Set<() => void>();
  private ribbonEl: HTMLElement | null = null;
  private commandsRegistered = false;

  async onload(): Promise<void> {
    this.unloaded = false;
    await this.loadSettings();

    this.books = new BookService(this.app, () => this.settings);
    this.excerpts = new ExcerptService(this.app, () => this.settings, this.books);
    this.imports = new ImportService(this.app, () => this.settings, this.books, this.excerpts, {
      pluginId: this.manifest.id,
      pluginDir: this.manifest.dir
    });
    await this.imports.init();
    const importLoadError = this.imports.getLoadError();
    if (importLoadError) {
      new Notice(t("main.notice.importLedgerLoadError", { error: importLoadError }));
    }
    this.thinkingAi = new ThinkingAi();

    // 笔记阅读视图 x-card 卡片跟随心情配色：把 CSS 变量直接应用到卡片，并在设置 / 摘抄刷新时重建。
    this.moodThemeStyle = new MoodThemeStyleController(
      createMoodThemeDocumentHost(() => this.collectMoodThemeDocuments())
    );
    this.refreshMoodTheme();

    this.registerView(ZHAIZHAI_VIEW_TYPE, (leaf) => new ZhaiZhaiView(leaf, this));
    registerBookEmbedProcessor(this);

    this.ribbonEl = this.addRibbonIcon("book-open", t("main.ribbon.open"), () => void this.activateView());
    this.registerLocalizedCommands();

    this.settingTab = new ZhaiZhaiSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);

    this.registerEvent(this.app.vault.on("create", (file) => this.refreshViews(file.path)));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      this.invalidateViews(file.path);
      this.refreshViews(file.path);
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      this.invalidateViews(file.path);
      this.refreshViews(file.path);
      void this.imports.handleVaultFileDeleted(file.path).catch((error) => this.notifyImportLedgerError(error));
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      this.renameInViews(oldPath, file.path);
      this.invalidateViews(oldPath);
      this.invalidateViews(file.path);
      if (this.isRelevantPath(oldPath) || this.isRelevantPath(file.path)) {
        this.refreshViews();
      }
      void this.imports.handleVaultFileRenamed(oldPath, file.path).catch((error) => this.notifyImportLedgerError(error));
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => this.refreshViews(file.path)));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.moodThemeStyle?.sync()));
    this.registerEvent(this.app.workspace.on("window-open", (_win, popoutWindow) => {
      if (popoutWindow?.document) this.moodThemePopoutDocuments.add(popoutWindow.document);
      this.moodThemeStyle?.sync();
    }));
    this.registerEvent(this.app.workspace.on("window-close", (_win, popoutWindow) => {
      if (popoutWindow?.document) this.moodThemePopoutDocuments.delete(popoutWindow.document);
      this.moodThemeStyle?.sync();
    }));

    // 旧版本把拾墨挂在左右侧栏；布局恢复后清理这些遗留 leaf，必要时在中间主区重新打开。
    this.app.workspace.onLayoutReady(() => {
      if (!this.unloaded) {
        this.refreshMoodTheme();
        this.migrateLegacyLeaves();
      }
    });
  }

  onunload(): void {
    this.unloaded = true;
    this.settingTab = null;
    this.ribbonEl = null;
    this.commandsRegistered = false;
    this.bookEmbedRefreshListeners.clear();
    this.moodThemePopoutDocuments.clear();
    this.moodThemeStyle?.remove();
    this.moodThemeStyle = null;
  }

  /** 命令定义（name 按当前 locale 惰性取文案；命令 ID 与回调保持不变）。 */
  private commandDefinitions(): LocalizedCommandDefinition[] {
    return [
      {
        id: "open-sidebar",
        nameKey: "main.command.openWorkspace",
        callback: () => void this.activateView()
      },
      {
        id: "new-book",
        nameKey: "main.command.newBook",
        callback: () => new BookFormModal(this).open()
      },
      {
        id: "new-excerpt",
        nameKey: "main.command.newExcerpt",
        callback: () => new ExcerptFormModal(this, this.getActiveBook()).open()
      },
      {
        id: "convert-legacy-book-card-walls",
        nameKey: "main.command.convertLegacyCards",
        callback: () => openBookCardMigrationFlow(this)
      }
    ];
  }

  private registerLocalizedCommands(): void {
    for (const definition of this.commandDefinitions()) {
      this.addCommand({
        id: definition.id,
        name: t(definition.nameKey),
        callback: definition.callback
      });
    }
    this.commandsRegistered = true;
  }

  /**
   * 语言切换后即时更新命令面板名称与丝带 tooltip：
   * - 命令：通过 1.7.2+ 的 removeCommand 按同一 ID / 回调重新注册新名称；
   * - 丝带：更新返回图标元素的 aria-label（Obsidian tooltip 来源）。
   */
  private updateLocalizedRegistrations(): void {
    if (this.commandsRegistered) {
      for (const definition of this.commandDefinitions()) {
        try {
          this.removeCommand(definition.id);
        } catch (error) {
          console.error("拾墨移除命令失败", error);
        }
      }
      this.commandsRegistered = false;
      this.registerLocalizedCommands();
    }
    if (this.ribbonEl && typeof this.ribbonEl.setAttribute === "function") {
      this.ribbonEl.setAttribute("aria-label", t("main.ribbon.open"));
    }
  }

  /**
   * 当前活动文件若是书籍笔记则返回该书（兼容在普通笔记里触发「新建摘抄」）。
   * 若当前正停留在拾墨工作台，则优先返回工作台内正在查看的书。
   */
  getActiveBook(): Book | null {
    const activeView = this.app.workspace.getActiveViewOfType(ZhaiZhaiView);
    if (activeView) {
      return activeView.getPreferredBookForNewExcerpt();
    }
    const file = this.app.workspace.getActiveFile();
    if (!file) return null;
    return this.books.getBookByPath(file.path);
  }

  /**
   * 在中间主工作区打开拾墨单例标签页：
   * 仅复用挂在主工作区（rootSplit）里的 leaf；左右侧栏等旧 leaf 先 detach 清理，
   * 再通过 getLeaf("tab") 在中间主区新建并设为活动标签。
   */
  async activateView(): Promise<ZhaiZhaiView | null> {
    const workspace = this.app.workspace;
    const { reusable, stale } = classifyZhaiZhaiLeaves(
      workspace.getLeavesOfType(ZHAIZHAI_VIEW_TYPE),
      workspace.rootSplit
    );
    for (const leaf of stale) {
      leaf.detach();
    }

    if (reusable) {
      await workspace.revealLeaf(reusable);
      workspace.setActiveLeaf(reusable, { focus: true });
      if (reusable.isDeferred) {
        await reusable.loadIfDeferred();
      }
      if (!(reusable.view instanceof ZhaiZhaiView)) {
        await reusable.setViewState({ type: ZHAIZHAI_VIEW_TYPE, active: true });
        await workspace.revealLeaf(reusable);
        workspace.setActiveLeaf(reusable, { focus: true });
      }
      if (reusable.view instanceof ZhaiZhaiView) {
        reusable.view.render();
        return reusable.view;
      }
      return null;
    }

    const leaf = workspace.getLeaf("tab");
    await leaf.setViewState({ type: ZHAIZHAI_VIEW_TYPE, active: true });
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    if (leaf.isDeferred) {
      await leaf.loadIfDeferred();
    }
    return leaf.view instanceof ZhaiZhaiView ? leaf.view : null;
  }

  /** 表单保存后：在拾墨工作台内打开书籍详情（不跳转原 Markdown 笔记）。 */
  async showBookInWorkspace(target: { key?: string; path?: string }): Promise<void> {
    const view = await this.activateView();
    view?.openBook(target);
  }

  /** 表单保存后：在拾墨工作台内打开摘抄详情（不跳转原 Markdown 笔记）。 */
  async showExcerptInWorkspace(
    path: string,
    options: { returnTo?: ExcerptReturnTo; bookKey?: string } = {}
  ): Promise<void> {
    const view = await this.activateView();
    view?.openExcerpt(path, options);
  }

  /** 在给定书籍下打开「新建摘抄」表单（卡片块空态入口复用）。 */
  openNewExcerptForBook(book: Book): void {
    if (!book) return;
    new ExcerptFormModal(this, book).open();
  }

  /**
   * 打开拾墨插件设置页（欢迎卡「更改目录」与顶栏设置图标共用）。
   * 通过 Obsidian 设置页 API 定位到本插件 tab；失败时以 Notice 降级提示。
   */
  async openSettings(focusField?: FolderFocusField): Promise<void> {
    const setting = (this.app as unknown as {
      setting?: { open?: () => void; openTabById?: (id: string) => unknown };
    }).setting;
    try {
      if (setting && typeof setting.open === "function" && typeof setting.openTabById === "function") {
        setting.open();
        setting.openTabById(this.manifest.id);
        if (focusField) this.scheduleSettingsFocus(focusField);
        return;
      }
    } catch (error) {
      console.error("拾墨打开设置页失败", error);
    }
    new Notice(t("main.notice.openSettingsFailed"));
  }

  private scheduleSettingsFocus(focusField: FolderFocusField): void {
    const tab = this.settingTab;
    if (!tab) return;
    let attempts = 0;
    const attempt = (): void => {
      attempts += 1;
      if (tab.focusFolderInput(focusField)) return;
      if (attempts >= 4) return;
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(attempt);
      } else {
        scheduleTimeout(attempt, 0);
      }
    };
    attempt();
  }

  /** 已挂载的卡片块订阅设置保存刷新；返回取消订阅函数。 */
  registerBookEmbedRefresh(listener: () => void): () => void {
    this.bookEmbedRefreshListeners.add(listener);
    return () => {
      this.bookEmbedRefreshListeners.delete(listener);
    };
  }

  /** 设置保存后通知所有已挂载的卡片块即时重绘。 */
  notifyBookEmbeds(): void {
    for (const listener of [...this.bookEmbedRefreshListeners]) {
      try {
        listener();
      } catch (error) {
        console.error("拾墨卡片块刷新失败", error);
      }
    }
  }

  private notifyImportLedgerError(error: unknown): void {
    new Notice(t("main.notice.importLedgerUpdateError", {
      error: error instanceof Error ? error.message : String(error)
    }));
  }

  refreshViews(path?: string): void {
    if (path !== undefined && !this.isRelevantPath(path)) return;
    this.refreshMoodTheme();
    for (const leaf of this.app.workspace.getLeavesOfType(ZHAIZHAI_VIEW_TYPE)) {
      if (!isMainAreaLeaf(leaf, this.app.workspace.rootSplit)) continue;
      const view = leaf.view;
      if (view instanceof ZhaiZhaiView) {
        view.render();
      }
    }
  }

  /** 重建笔记卡片心情配色样式：设置心情 ∪ 已加载摘抄数据中的遗留自定义心情。 */
  refreshMoodTheme(): void {
    if (!this.moodThemeStyle || !this.excerpts) return;
    const excerpts = this.excerpts.listExcerpts();
    this.moodThemeStyle.update(this.settings.moods, excerpts, this.settings.moodColors);
  }

  /** 收集需要应用 x-card 心情配色的文档：主文档、popout 窗口与工作区各 leaf 所属文档。 */
  private collectMoodThemeDocuments(): Document[] {
    const documents: Document[] = [];
    const add = (doc: Document | null | undefined): void => {
      if (doc && !documents.includes(doc)) documents.push(doc);
    };
    if (typeof activeDocument !== "undefined") add(activeDocument);
    for (const doc of this.moodThemePopoutDocuments) add(doc);
    const workspace = this.app.workspace;
    if (workspace && typeof workspace.iterateAllLeaves === "function") {
      workspace.iterateAllLeaves((leaf) => {
        const containerEl = leaf?.view?.containerEl;
        if (containerEl) add(containerEl.ownerDocument ?? null);
      });
    }
    return documents;
  }

  /** 清理旧版本遗留在左右侧栏 / 非主区的拾墨 leaf，必要时迁移到中间主区。 */
  private migrateLegacyLeaves(): void {
    const workspace = this.app.workspace;
    const { reusable, stale } = classifyZhaiZhaiLeaves(
      workspace.getLeavesOfType(ZHAIZHAI_VIEW_TYPE),
      workspace.rootSplit
    );
    if (stale.length === 0) return;
    for (const leaf of stale) {
      leaf.detach();
    }
    if (!reusable) {
      void this.activateView();
    }
  }

  private invalidateViews(path: string): void {
    for (const leaf of this.app.workspace.getLeavesOfType(ZHAIZHAI_VIEW_TYPE)) {
      if (!isMainAreaLeaf(leaf, this.app.workspace.rootSplit)) continue;
      if (leaf.view instanceof ZhaiZhaiView) {
        leaf.view.invalidateExcerptCache(path);
      }
    }
  }

  private renameInViews(oldPath: string, newPath: string): void {
    for (const leaf of this.app.workspace.getLeavesOfType(ZHAIZHAI_VIEW_TYPE)) {
      if (!isMainAreaLeaf(leaf, this.app.workspace.rootSplit)) continue;
      if (leaf.view instanceof ZhaiZhaiView) {
        leaf.view.handleVaultRename(oldPath, newPath);
      }
    }
  }

  private isRelevantPath(path: string): boolean {
    const booksFolder = normalizePath(this.settings.booksFolder);
    const excerptsFolder = normalizePath(this.settings.excerptsFolder);
    return path.startsWith(`${booksFolder}/`) || path.startsWith(`${excerptsFolder}/`);
  }

  async loadSettings(): Promise<void> {
    this.settings = normalizeSettings(await this.loadData());
    setLanguageFromSettings(this.settings);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.refreshViews();
    if (this.syncLanguageFromSettings()) {
      this.updateLocalizedRegistrations();
      this.refreshViews();
    }
    this.notifyBookEmbeds();
  }

  /** 同步当前设置的语言到 i18n；返回解析后的界面 locale 是否发生变化。 */
  private syncLanguageFromSettings(): boolean {
    const previousLocale = getCurrentLocale();
    setLanguageFromSettings(this.settings);
    return getCurrentLocale() !== previousLocale;
  }
}
