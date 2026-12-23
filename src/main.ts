import { Plugin, normalizePath } from "obsidian";
import { ExcerptService } from "./services/excerpt-service";
import { BookService } from "./services/book-service";
import { ThinkingAi } from "./services/ai/thinking-ai";
import { ZhaiZhaiSettingTab, normalizeSettings } from "./settings";
import { ZHAIZHAI_VIEW_TYPE, type Book, type ZhaiZhaiSettings } from "./types";
import { BookFormModal } from "./ui/book-form-modal";
import { ExcerptFormModal } from "./ui/excerpt-form-modal";
import { ZhaiZhaiView } from "./ui/center-view";

export default class ZhaiZhaiPlugin extends Plugin {
  settings: ZhaiZhaiSettings;
  books: BookService;
  excerpts: ExcerptService;
  thinkingAi: ThinkingAi;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.books = new BookService(this.app, () => this.settings);
    this.excerpts = new ExcerptService(this.app, () => this.settings);
    this.thinkingAi = new ThinkingAi();

    this.registerView(ZHAIZHAI_VIEW_TYPE, (leaf) => new ZhaiZhaiView(leaf, this));

    this.addRibbonIcon("book-open", "打开摘摘", () => void this.activateView());

    this.addCommand({
      id: "open-sidebar",
      name: "打开摘摘工作台",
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

    this.addSettingTab(new ZhaiZhaiSettingTab(this.app, this));

    this.registerEvent(this.app.vault.on("create", (file) => this.refreshViews(file.path)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.refreshViews(file.path)));
    this.registerEvent(this.app.vault.on("rename", (file) => this.refreshViews(file.path)));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => this.refreshViews(file.path)));
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(ZHAIZHAI_VIEW_TYPE);
  }

  /**
   * 当前活动文件若是书籍笔记则返回该书（兼容在普通笔记里触发「新建摘抄」）。
   * 若当前正停留在摘摘工作台，则优先返回工作台内正在查看的书。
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
   * 在中间主工作区打开摘摘单例标签页：
   * 已有 ZHAIZHAI_VIEW_TYPE leaf 则 revealLeaf 并设为活动标签；
   * 否则用 getLeaf("tab") 新建标签页。绝不再挂载到左右侧栏。
   */
  async activateView(): Promise<ZhaiZhaiView | null> {
    const existing = this.app.workspace.getLeavesOfType(ZHAIZHAI_VIEW_TYPE)[0];
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      if (existing.view instanceof ZhaiZhaiView) {
        existing.view.render();
        return existing.view;
      }
      return null;
    }

    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: ZHAIZHAI_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    return leaf.view instanceof ZhaiZhaiView ? leaf.view : null;
  }

  /** 表单保存后：在摘摘工作台内打开书籍详情（不跳转原 Markdown 笔记）。 */
  async showBookInWorkspace(target: { key?: string; path?: string }): Promise<void> {
    const view = await this.activateView();
    view?.openBook(target);
  }

  /** 表单保存后：在摘摘工作台内打开摘抄详情（不跳转原 Markdown 笔记）。 */
  async showExcerptInWorkspace(
    path: string,
    options: { returnTo?: "book-detail" | "excerpts"; bookKey?: string } = {}
  ): Promise<void> {
    const view = await this.activateView();
    view?.openExcerpt(path, options);
  }

  refreshViews(path?: string): void {
    if (path !== undefined && !this.isRelevantPath(path)) return;
    for (const leaf of this.app.workspace.getLeavesOfType(ZHAIZHAI_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof ZhaiZhaiView) {
        view.render();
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
  }
}
