import { App, Notice, TFile, normalizePath } from "obsidian";
import dataviewTemplate from "../assets/book-cards.dataview.txt";
import { BOOK_CARDS_HEADING, DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "../constants";
import type { Book, BookInput, ZhaiZhaiSettings } from "../types";
import { todaySlash } from "../utils/date";
import { buildBookEmbedCodeBlock, resolveBookCardsMode } from "../utils/book-embed-logic";
import { appendFrontmatterSource, serializeFrontmatter, toStringList, updateFrontmatterFields } from "../utils/frontmatter";
import { normalizeFolderSetting } from "../utils/folder-path";
import { ensureVaultFolder } from "../utils/vault-folders";
import { t } from "../i18n";
import {
  excerptBelongsToBook,
  generateBookKey,
  isLegacyMatchKey,
  normalizeBookKey,
  readBookKeyFromContent,
  setBookKeyInContent
} from "../utils/book-key";

const BOOK_FIELD_ORDER = ["start", "book_key", "cover", "name", "author", "description", "score", "category", "source", "status"] as const;

export interface BookKeyResult {
  file: TFile;
  bookKey: string;
  generated: boolean;
}

export interface BookUpdateResult extends BookKeyResult {}

/** 书籍笔记的读写：扫描 Books/、新建、编辑 frontmatter。 */
export class BookService {
  constructor(
    private app: App,
    private getSettings: () => ZhaiZhaiSettings
  ) {}

  /** 扫描书籍目录下的所有书籍，附带每本书的摘抄数量。 */
  listBooks(): Book[] {
    const settings = this.getSettings();
    const folderPath = this.booksFolderPath();
    const books: Book[] = [];
    for (const file of this.app.vault.getFiles()) {
      if (!file.path.startsWith(`${folderPath}/`) || file.extension !== "md") continue;
      const book = this.parseBook(file);
      if (book) books.push(book);
    }
    const excerpts = this.app.vault.getFiles()
      .filter((file) => this.isExcerptPath(file.path))
      .map((file) => {
        const cache = this.app.metadataCache.getFileCache(file);
        const fm = cache?.frontmatter ?? {};
        return {
          bookKey: normalizeBookKey(fm.book_key),
          book: fm.book
        };
      });
    for (const book of books) {
      book.excerptCount = excerpts.filter((excerpt) => excerptBelongsToBook(excerpt, book)).length;
    }
    return books.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  }

  getBookByKey(bookKey: string): Book | null {
    const key = normalizeBookKey(bookKey);
    if (!key) return null;
    return this.listBooks().find((book) => book.bookKey === key) ?? null;
  }

  getBookByPath(path: string): Book | null {
    return this.listBooks().find((book) => book.path === path) ?? null;
  }

  /** 路径是否位于配置的书籍目录（含子目录）。 */
  isBookPath(path: string): boolean {
    const folderPath = this.booksFolderPath();
    return path.startsWith(`${folderPath}/`) && path.endsWith(".md");
  }

  /** 摘抄文件是否位于配置的摘抄目录。 */
  isExcerptPath(path: string): boolean {
    const folderPath = this.excerptsFolderPath();
    return path.startsWith(`${folderPath}/`) && path.endsWith(".md");
  }

  /** 新建书籍笔记，返回创建的 TFile；若同名书籍已存在则返回 null 并提示。 */
  async createBook(input: BookInput): Promise<TFile | null> {
    const settings = this.getSettings();
    const name = input.name.trim();
    if (!name) {
      new Notice(t("service.book.nameRequired"));
      return null;
    }
    const fileName = this.buildFileName(name);
    const folderPath = this.booksFolderPath();
    const targetPath = `${folderPath}/${fileName}`;
    const existing = this.app.vault.getAbstractFileByPath(targetPath);
    if (existing instanceof TFile) {
      new Notice(t("service.book.alreadyExists", { fileName }));
      return null;
    }

    const requestedKey = normalizeBookKey(input.bookKey);
    const bookKey = requestedKey && !isLegacyMatchKey(requestedKey)
      ? requestedKey
      : this.generateUniqueBookKey();
    const fields: Record<string, unknown> = {
      start: input.start.trim() || todaySlash(),
      book_key: bookKey,
      cover: input.cover.trim(),
      name,
      author: input.author,
      description: input.description.trim(),
      score: toNumberOrUndefined(input.score),
      category: input.category.trim(),
      source: input.source,
      status: input.status.trim() || settings.defaultStatus
    };
    const frontmatter = serializeFrontmatter(orderedFields(fields));
    const bookCardsMode = resolveBookCardsMode(settings);
    const body = bookCardsMode === "embed"
      ? `\n\n${BOOK_CARDS_HEADING}\n\n${buildBookEmbedCodeBlock()}`
      : bookCardsMode === "dataviewjs"
        ? `\n\n${BOOK_CARDS_HEADING}\n\n\`\`\`dataviewjs\n${this.dataviewBlock()}\n\`\`\`\n`
        : "\n";
    await ensureVaultFolder(this.app, folderPath);
    return this.app.vault.create(targetPath, `${frontmatter}${body}`);
  }

  /**
   * 更新既有书籍笔记的 frontmatter（保留未知字段 / 原始 YAML 行 / 注释 / 正文）。
   * 原书缺少或为空 book_key 时自动生成合法 32 位 hex 并写回。
   */
  async updateBook(file: TFile, input: BookInput): Promise<BookUpdateResult> {
    const settings = this.getSettings();
    const name = input.name.trim() || file.basename;
    const requestedKey = normalizeBookKey(input.bookKey);
    const requestedPersistedKey = requestedKey && !isLegacyMatchKey(requestedKey) ? requestedKey : "";
    const fallbackGeneratedKey = this.generateUniqueBookKey();
    let finalKey = "";
    let generated = false;
    await this.app.vault.process(file, (data) => {
      const existingKey = readBookKeyFromContent(data);
      const bookKey = requestedPersistedKey || existingKey || fallbackGeneratedKey;
      if (!existingKey && !requestedPersistedKey) generated = true;
      finalKey = bookKey;
      const fields: Record<string, unknown> = {
        start: input.start.trim() || todaySlash(),
        book_key: bookKey,
        cover: input.cover.trim(),
        name,
        author: input.author,
        description: input.description.trim(),
        score: toNumberOrUndefined(input.score),
        category: input.category.trim(),
        source: input.source,
        status: input.status.trim() || settings.defaultStatus
      };
      return updateFrontmatterFields(data, BOOK_FIELD_ORDER, fields);
    });
    return { file, bookKey: finalKey, generated };
  }

  /**
   * 确保书籍笔记拥有非空 book_key：已有则原样返回；缺失/为空时生成 32 位 hex
   * 并只写入 book_key 字段（保留未知字段、其余原始 YAML 行、注释与正文）。
   */
  async ensureBookKey(target: TFile | { file?: TFile }): Promise<BookKeyResult> {
    const file = target instanceof TFile ? target : target.file;
    if (!(file instanceof TFile)) {
      throw new Error(t("service.book.targetMissing"));
    }
    const content = await this.app.vault.read(file);
    const existing = readBookKeyFromContent(content);
    if (existing) return { file, bookKey: existing, generated: false };
    const nextKey = this.generateUniqueBookKey();
    let finalKey = nextKey;
    let generated = true;
    await this.app.vault.process(file, (data) => {
      const liveExisting = readBookKeyFromContent(data);
      if (liveExisting) {
        finalKey = liveExisting;
        generated = false;
        return data;
      }
      return setBookKeyInContent(data, nextKey);
    });
    return { file, bookKey: finalKey, generated };
  }

  /** 向既有书籍笔记 frontmatter 的 source 列表安全追加来源标记（去重、不覆盖其他字段与正文）。 */
  async appendBookSource(file: TFile, sourceTag: string): Promise<boolean> {
    let changed = false;
    await this.app.vault.process(file, (data) => {
      const result = appendFrontmatterSource(data, sourceTag);
      changed = result.changed;
      return result.content;
    });
    return changed;
  }

  /** 生成摘抄卡片的书签 wikilink，如 [[《书名》]]。 */
  bookLink(book: Book): string {
    return `[[${book.file.basename}]]`;
  }

  private buildFileName(name: string): string {
    const settings = this.getSettings();
    if (settings.wrapNameInBookBrackets && !/^《.+》$/.test(name)) {
      return `《${name}》.md`;
    }
    return `${name}.md`;
  }

  private dataviewBlock(): string {
    const folder = this.excerptsFolderPath();
    return dataviewTemplate.split("{{EXCERPTS_FOLDER}}").join(folder);
  }

  private parseBook(file: TFile): Book | null {
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter ?? {};
    const name = fm.name !== undefined && fm.name !== null ? String(fm.name) : file.basename.replace(/^《|》$/g, "");
    if (!name) return null;
    return {
      file,
      path: file.path,
      bookKey: normalizeBookKey(fm.book_key),
      bookKeyMissing: normalizeBookKey(fm.book_key) === "",
      name,
      author: toStringList(fm.author) ?? [],
      description: fm.description !== undefined && fm.description !== null ? String(fm.description) : undefined,
      score: typeof fm.score === "number" ? fm.score : undefined,
      category: fm.category !== undefined && fm.category !== null ? String(fm.category) : undefined,
      source: toStringList(fm.source) ?? [],
      status: normalizeStatus(fm.status),
      rawStatus: fm.status,
      start: fm.start !== undefined && fm.start !== null ? String(fm.start) : undefined,
      cover: fm.cover !== undefined && fm.cover !== null ? String(fm.cover) : undefined,
      excerptCount: 0
    };
  }

  private booksFolderPath(): string {
    return normalizePath(normalizeFolderSetting(this.getSettings().booksFolder, DEFAULT_BOOKS_FOLDER));
  }

  private excerptsFolderPath(): string {
    return normalizePath(normalizeFolderSetting(this.getSettings().excerptsFolder, DEFAULT_EXCERPTS_FOLDER));
  }

  private generateUniqueBookKey(): string {
    const existing = new Set(
      this.listBooks().map((book) => normalizeBookKey(book.bookKey)).filter(Boolean)
    );
    let key = generateBookKey();
    let attempts = 0;
    while (existing.has(key) && attempts < 20) {
      key = generateBookKey();
      attempts += 1;
    }
    return key;
  }
}

function orderedFields(fields: Record<string, unknown>): Record<string, unknown> {
  const ordered: Record<string, unknown> = {};
  for (const key of BOOK_FIELD_ORDER) {
    if (key in fields) ordered[key] = fields[key];
  }
  return ordered;
}

function toNumberOrUndefined(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeStatus(value: unknown): string | undefined {
  if (typeof value === "boolean") return value ? "读完" : "在读";
  if (typeof value === "string" && value.trim()) return value.trim();
  return undefined;
}
