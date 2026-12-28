import { setIcon } from "obsidian";
import { DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "../constants";
import { normalizeFolderSetting } from "../utils/folder-path";
import { t } from "../i18n";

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
    text: t("welcome.title"),
    attr: { id: "zz-welcome-heading" }
  });
  heading.createEl("p", {
    cls: "zz-welcome-subtitle",
    text: t("welcome.subtitle")
  });

  const storage = card.createDiv({ cls: "zz-welcome-storage" });
  const storageMain = storage.createDiv({ cls: "zz-welcome-storage-main" });
  storageMain.createSpan({ cls: "zz-welcome-storage-label", text: t("welcome.storage.label") });
  const paths = storageMain.createSpan({ cls: "zz-welcome-storage-paths" });
  const booksPath = folderWithSlash(options.booksFolder, DEFAULT_BOOKS_FOLDER);
  const excerptsPath = folderWithSlash(options.excerptsFolder, DEFAULT_EXCERPTS_FOLDER);
  paths.createSpan({
    cls: "zz-welcome-path-chip zz-welcome-path-books",
    text: booksPath
  });
  paths.createSpan({ cls: "zz-welcome-path-sep", text: t("welcome.storage.and") });
  paths.createSpan({
    cls: "zz-welcome-path-chip zz-welcome-path-excerpts",
    text: excerptsPath
  });
  storageMain.createSpan({
    cls: "zz-welcome-storage-note",
    text: t("welcome.storage.note")
  });
  const changeBtn = storage.createEl("button", {
    cls: "zz-welcome-change-btn",
    attr: { type: "button", "aria-label": t("welcome.changeFolder") }
  });
  changeBtn.createSpan({ cls: "zz-welcome-change-label", text: t("welcome.changeFolder") });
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
  importTop.createSpan({ text: t("welcome.import.title") });
  importBtn.createSpan({
    cls: "zz-welcome-action-desc",
    text: t("welcome.import.desc")
  });
  importBtn.addEventListener("click", () => options.onImport());

  const newBookBtn = actions.createEl("button", {
    cls: "zz-welcome-action",
    attr: { type: "button", "data-welcome-action": "new-book" }
  });
  const newBookTop = newBookBtn.createSpan({ cls: "zz-welcome-action-top" });
  const newBookIcon = newBookTop.createSpan({ cls: "zz-welcome-action-icon", attr: { "aria-hidden": "true" } });
  setIcon(newBookIcon, "plus");
  newBookTop.createSpan({ text: t("welcome.newBook.title") });
  newBookBtn.createSpan({
    cls: "zz-welcome-action-desc",
    text: t("welcome.newBook.desc")
  });
  newBookBtn.addEventListener("click", () => options.onNewBook());

  const footer = card.createDiv({ cls: "zz-welcome-footer" });
  const shield = footer.createSpan({ cls: "zz-welcome-footer-icon", attr: { "aria-hidden": "true" } });
  setIcon(shield, "shield");
  footer.createSpan({
    text: t("welcome.footer")
  });

  return wrap;
}
