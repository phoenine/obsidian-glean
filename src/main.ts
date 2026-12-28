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
import { MoodThemeStyleController, createMoodThemeStyleHost } from "./utils/mood-theme";

export default class ZhaiZhaiPlugin extends Plugin {
  settings: ZhaiZhaiSettings;
  books: BookService;
  excerpts: ExcerptService;
  thinkingAi: ThinkingAi;
  imports: ImportService;
  private unloaded = false;
  private settingTab: ZhaiZhaiSettingTab | null = null;
  private moodThemeStyle: MoodThemeStyleController | null = null;
  private bookEmbedRefreshListeners = new Set<() => void>();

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
    if (this.imports.getLoadError()) {
      new Notice(`拾墨导入账本读取失败：${this.imports.getLoadError()}`);
    }
    this.thinkingAi = new ThinkingAi();

    // 笔记阅读视图 x-card 卡片跟随心情配色：注入全局样式，并在设置 / 摘抄刷新时重建。
    this.moodThemeStyle = new MoodThemeStyleController(createMoodThemeStyleHost(document));
    this.refreshMoodTheme();

    this.registerView(ZHAIZHAI_VIEW_TYPE, (leaf) => new ZhaiZhaiView(leaf, this));
    registerBookEmbedProcessor(this);

    this.addRibbonIcon("book-open", "打开拾墨", () => void this.activateView());

    this.addCommand({
      id: "open-sidebar",
      name: "打开拾墨工作台",
      callback: () => void this.activateView()
    });

    this.addCommand({
      id: "new-book",
      name: "新建书籍",
      callback: () => new BookFormModal(this).open()
    });

    this.addCommand({
      id: "new-excerpt",
      name: "新建摘抄",
      callback: () => new ExcerptFormModal(this, this.getActiveBook()).open()
    });

    this.addCommand({
      id: "convert-legacy-book-card-walls",
      name: "拾墨：转换旧版卡片墙",
      callback: () => openBookCardMigrationFlow(this)
    });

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
    this.bookEmbedRefreshListeners.clear();
    this.moodThemeStyle?.remove();
    this.moodThemeStyle = null;
    this.app.workspace.detachLeavesOfType(ZHAIZHAI_VIEW_TYPE);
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
      if (reusable.isDeferred && typeof reusable.loadIfDeferred === "function") {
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
    if (leaf.isDeferred && typeof leaf.loadIfDeferred === "function") {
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
    new Notice("无法打开拾墨设置，请在 Obsidian 设置 → 第三方插件 → 拾墨 中查看。");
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
      } else if (typeof setTimeout === "function") {
        setTimeout(attempt, 0);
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
    new Notice(`拾墨导入账本更新失败：${error instanceof Error ? error.message : String(error)}`);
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
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.refreshViews();
    this.notifyBookEmbeds();
  }
}
