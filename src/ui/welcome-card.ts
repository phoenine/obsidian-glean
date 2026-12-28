import { setIcon } from "obsidian";
import { DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "../constants";
import { normalizeFolderSetting } from "../utils/folder-path";

export interface WelcomeCardOptions {
  booksFolder: string;
  excerptsFolder: string;
  onImport: () => void;
  onNewBook: () => void;
  onOpenSettings: () => void;
}

function folderWithSlash(value: string, fallback: string): string {
  return `${normalizeFolderSetting(value, fallback)}/`;
}

/**
 * 空库首屏「欢迎起步卡」：存储位置 + 两个起步行动 + 本地纯 Markdown 信任说明。
 * 不包含任何示例书/示例数据入口；所有路径读取当前设置值。
 */
export function renderWelcomeCard(parent: HTMLElement, options: WelcomeCardOptions): HTMLElement {
  const wrap = parent.createDiv({ cls: "zz-welcome-wrap" });
  const card = wrap.createEl("article", {
    cls: "zz-welcome-card",
    attr: { "aria-labelledby": "zz-welcome-heading" }
  });

  const head = card.createDiv({ cls: "zz-welcome-head" });
  const emblem = head.createDiv({ cls: "zz-welcome-emblem", attr: { "aria-hidden": "true" } });
  setIcon(emblem, "book-open");
  const heading = head.createDiv({ cls: "zz-welcome-heading" });
  heading.createEl("h1", {
    cls: "zz-welcome-title",
    text: "欢迎使用拾墨 Glean",
    attr: { id: "zz-welcome-heading" }
  });
  heading.createEl("p", {
    cls: "zz-welcome-subtitle",
    text: "把书摘沉淀为本地 Markdown 卡片，用费曼六步与 AI 教练深化思考。"
  });

  const storage = card.createDiv({ cls: "zz-welcome-storage" });
  const storageMain = storage.createDiv({ cls: "zz-welcome-storage-main" });
  storageMain.createSpan({ cls: "zz-welcome-storage-label", text: "存储位置" });
  const paths = storageMain.createSpan({ cls: "zz-welcome-storage-paths" });
  const booksPath = folderWithSlash(options.booksFolder, DEFAULT_BOOKS_FOLDER);
  const excerptsPath = folderWithSlash(options.excerptsFolder, DEFAULT_EXCERPTS_FOLDER);
  paths.createSpan({
    cls: "zz-welcome-path-chip zz-welcome-path-books",
    text: booksPath
  });
  paths.createSpan({ cls: "zz-welcome-path-sep", text: "与" });
  paths.createSpan({
    cls: "zz-welcome-path-chip zz-welcome-path-excerpts",
    text: excerptsPath
  });
  storageMain.createSpan({
    cls: "zz-welcome-storage-note",
    text: "目录不存在时将自动创建"
  });
  const changeBtn = storage.createEl("button", {
    cls: "zz-welcome-change-btn",
    attr: { type: "button", "aria-label": "更改目录" }
  });
  changeBtn.createSpan({ cls: "zz-welcome-change-label", text: "更改目录" });
  const changeChevron = changeBtn.createSpan({
    cls: "zz-welcome-change-chevron",
    attr: { "aria-hidden": "true" }
  });
  setIcon(changeChevron, "chevron-right");
  changeBtn.addEventListener("click", () => options.onOpenSettings());

  const actions = card.createDiv({ cls: "zz-welcome-actions" });
  const importBtn = actions.createEl("button", {
    cls: "zz-welcome-action is-primary",
    attr: { type: "button", "data-welcome-action": "import" }
  });
  const importTop = importBtn.createSpan({ cls: "zz-welcome-action-top" });
  const importIcon = importTop.createSpan({ cls: "zz-welcome-action-icon", attr: { "aria-hidden": "true" } });
  setIcon(importIcon, "download");
  importTop.createSpan({ text: "导入 Kindle / Apple Books 高亮" });
  importBtn.createSpan({
    cls: "zz-welcome-action-desc",
    text: "一键批量导入本地划线，自动去重且不覆盖笔记修改"
  });
  importBtn.addEventListener("click", () => options.onImport());

  const newBookBtn = actions.createEl("button", {
    cls: "zz-welcome-action",
    attr: { type: "button", "data-welcome-action": "new-book" }
  });
  const newBookTop = newBookBtn.createSpan({ cls: "zz-welcome-action-top" });
  const newBookIcon = newBookTop.createSpan({ cls: "zz-welcome-action-icon", attr: { "aria-hidden": "true" } });
  setIcon(newBookIcon, "plus");
  newBookTop.createSpan({ text: "新建第一本书" });
  newBookBtn.createSpan({
    cls: "zz-welcome-action-desc",
    text: "手动添加正在读的书，立即开始整理摘抄"
  });
  newBookBtn.addEventListener("click", () => options.onNewBook());

  const footer = card.createDiv({ cls: "zz-welcome-footer" });
  const shield = footer.createSpan({ cls: "zz-welcome-footer-icon", attr: { "aria-hidden": "true" } });
  setIcon(shield, "shield");
  footer.createSpan({
    text: "全部数据保存为你库中的本地纯 Markdown 笔记，不绑定云端；AI 教练可选且默认关闭。"
  });

  return wrap;
}
