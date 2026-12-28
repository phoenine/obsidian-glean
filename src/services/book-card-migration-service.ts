import { App, Notice, TFile, normalizePath } from "obsidian";
import { DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "../constants";
import type { ZhaiZhaiSettings } from "../types";
import { convertLegacyCardBlock } from "../utils/book-card-migration";
import { normalizeFolderSetting } from "../utils/folder-path";
import { BookCardMigrationModal } from "../ui/book-card-migration-modal";
import { t } from "../i18n";

export interface CardMigrationTarget {
  file: TFile;
  path: string;
  name: string;
  basename: string;
}

export interface CardMigrationPlan {
  convertible: CardMigrationTarget[];
  alreadyConverted: number;
  customDataviewjs: number;
  noLegacyBlock: number;
  scanned: number;
  readErrors: string[];
}

export interface CardMigrationFailure {
  path: string;
  message: string;
}

export interface CardMigrationExecutionResult {
  converted: number;
  failed: CardMigrationFailure[];
  skipped: number;
}

export interface BookCardMigrationHost {
  app: App;
  settings: ZhaiZhaiSettings;
}

function resolveFolder(raw: unknown, fallback: string): string {
  return normalizePath(normalizeFolderSetting(raw, fallback)).replace(/^\/+|\/+$/g, "");
}

function isInsideFolder(filePath: string, folderPath: string): boolean {
  return folderPath !== "" && filePath.startsWith(`${folderPath}/`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 列出配置的书籍目录下的 Markdown 文件（排除摘抄目录与其他笔记，含子目录）。 */
export function listBookMarkdownFiles(app: App, settings: ZhaiZhaiSettings): TFile[] {
  const vault = app.vault;
  const markdownFiles = typeof vault.getMarkdownFiles === "function"
    ? vault.getMarkdownFiles()
    : vault.getFiles().filter((file) => file.extension === "md");
  const booksFolder = resolveFolder(settings.booksFolder, DEFAULT_BOOKS_FOLDER);
  const excerptsFolder = resolveFolder(settings.excerptsFolder, DEFAULT_EXCERPTS_FOLDER);
  return markdownFiles
    .filter((file) => {
      const path = normalizePath(file.path);
      if (file.extension !== "md") return false;
      if (!isInsideFolder(path, booksFolder)) return false;
      if (isInsideFolder(path, excerptsFolder)) return false;
      return true;
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** 只读扫描书籍目录并生成转换预览计划（不写任何文件）。 */
export async function scanBookCardMigration(app: App, settings: ZhaiZhaiSettings): Promise<CardMigrationPlan> {
  const files = listBookMarkdownFiles(app, settings);
  const plan: CardMigrationPlan = {
    convertible: [],
    alreadyConverted: 0,
    customDataviewjs: 0,
    noLegacyBlock: 0,
    scanned: files.length,
    readErrors: []
  };
  for (const file of files) {
    let content: string;
    try {
      content = await app.vault.read(file);
    } catch (error) {
      plan.readErrors.push(`${file.path}: ${errorMessage(error)}`);
      continue;
    }
    const result = convertLegacyCardBlock(content);
    if (result.status === "converted") {
      plan.convertible.push({ file, path: file.path, name: file.name, basename: file.basename });
    } else if (result.status === "already-converted") {
      plan.alreadyConverted += 1;
    } else if (result.status === "custom-dataviewjs") {
      plan.customDataviewjs += 1;
    } else {
      plan.noLegacyBlock += 1;
    }
  }
  return plan;
}

/** 按预览计划逐文件转换：单个文件失败不影响其余文件，失败文件保持原样并记录错误。 */
export async function executeBookCardMigration(
  app: App,
  plan: CardMigrationPlan
): Promise<CardMigrationExecutionResult> {
  let converted = 0;
  const failed: CardMigrationFailure[] = [];
  let skipped = plan.alreadyConverted + plan.customDataviewjs + plan.noLegacyBlock;
  for (const target of plan.convertible) {
    let didConvert = false;
    let didSkip = false;
    try {
      await app.vault.process(target.file, (data) => {
        const result = convertLegacyCardBlock(data);
        if (result.status === "converted") {
          didConvert = true;
          return result.content;
        }
        didSkip = true;
        return data;
      });
      if (didConvert) converted += 1;
      else if (didSkip) skipped += 1;
    } catch (error) {
      const message = errorMessage(error);
      failed.push({ path: target.path, message });
      console.error(`拾墨旧版卡片墙转换失败：${target.path}：${message}`);
    }
  }
  return { converted, failed, skipped };
}

/** 转换结果人话摘要（失败与跳过按需显示）。 */
export function formatCardMigrationNotice(result: CardMigrationExecutionResult): string {
  const vars = { converted: result.converted, failed: result.failed.length, skipped: result.skipped };
  return result.skipped > 0
    ? t("migration.noticeResultSkipped", vars)
    : t("migration.noticeResult", vars);
}

/** 命令入口：扫描 → 无可转换直接 Notice → 否则打开确认弹窗（确认前零写入）。 */
export async function openBookCardMigrationFlow(host: BookCardMigrationHost): Promise<void> {
  const plan = await scanBookCardMigration(host.app, host.settings);
  if (plan.convertible.length === 0) {
    new Notice(t("migration.noticeNone"));
    return;
  }
  const modal = new BookCardMigrationModal(host.app, {
    plan,
    onConfirm: async () => {
      const result = await executeBookCardMigration(host.app, plan);
      new Notice(formatCardMigrationNotice(result));
    }
  });
  modal.open();
}
