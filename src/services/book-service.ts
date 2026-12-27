import { App, Notice, TFile, normalizePath } from "obsidian";
import dataviewTemplate from "../assets/book-cards.dataview.txt";
import { BOOK_CARDS_HEADING } from "../constants";
import type { Book, BookInput, ZhaiZhaiSettings } from "../types";
import { todaySlash } from "../utils/date";
import { appendFrontmatterSource, replaceFrontmatter, serializeFrontmatter, toStringList } from "../utils/frontmatter";

const BOOK_FIELD_ORDER = ["start", "book_key", "cover", "name", "author", "description", "score", "category", "source", "status"] as const;

/** 书籍笔记的读写：扫描 Books/、新建、编辑 frontmatter。 */
export class BookService {
  constructor(
    private app: App,
    private getSettings: () => ZhaiZhaiSettings
  ) {}

  /** 扫描书籍目录下的所有书籍，附带每本书的摘抄数量。 */
  listBooks(): Book[] {
    const settings = this.getSettings();
    const folderPath = normalizePath(settings.booksFolder);
    const books: Book[] = [];
    for (const file of this.app.vault.getFiles()) {
      if (!file.path.startsWith(`${folderPath}/`) || file.extension !== "md") continue;
      const book = this.parseBook(file);
      if (book) books.push(book);
    }
    const excerpts = this.app.vault.getFiles().filter((file) => this.isExcerptPath(file.path));
    for (const book of books) {
      book.excerptCount = excerpts.filter((file) => {
        const cache = this.app.metadataCache.getFileCache(file);
        const key = cache?.frontmatter?.book_key;
        return key !== undefined && key !== null && String(key) === book.bookKey;
      }).length;
    }
    return books.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  }

  getBookByKey(bookKey: string): Book | null {
    return this.listBooks().find((book) => book.bookKey === bookKey) ?? null;
  }

  getBookByPath(path: string): Book | null {
    return this.listBooks().find((book) => book.path === path) ?? null;
  }

  /** 路径是否位于配置的书籍目录（含子目录）。 */
  isBookPath(path: string): boolean {
    const folderPath = normalizePath(this.getSettings().booksFolder);
    return path.startsWith(`${folderPath}/`) && path.endsWith(".md");
  }

  /** 摘抄文件是否位于配置的摘抄目录。 */
  isExcerptPath(path: string): boolean {
    const folderPath = normalizePath(this.getSettings().excerptsFolder);
    return path.startsWith(`${folderPath}/`) && path.endsWith(".md");
  }

  /** 新建书籍笔记，返回创建的 TFile；若同名书籍已存在则返回 null 并提示。 */
  async createBook(input: BookInput): Promise<TFile | null> {
    const settings = this.getSettings();
    const name = input.name.trim();
    if (!name) {
      new Notice("书名不能为空");
      return null;
    }
    const fileName = this.buildFileName(name);
    const folderPath = normalizePath(settings.booksFolder);
    const targetPath = `${folderPath}/${fileName}`;
    const existing = this.app.vault.getAbstractFileByPath(targetPath);
    if (existing instanceof TFile) {
      new Notice(`书籍已存在：${fileName}`);
      return null;
    }

    const bookKey = input.bookKey.trim() || generateBookKey();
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
    const body = settings.includeDataviewSection
      ? `\n\n${BOOK_CARDS_HEADING}\n\n\`\`\`dataviewjs\n${this.dataviewBlock()}\n\`\`\`\n`
      : "\n";
    return this.app.vault.create(targetPath, `${frontmatter}${body}`);
  }

  /** 更新既有书籍笔记的 frontmatter（保留正文）。 */
  async updateBook(file: TFile, input: BookInput): Promise<void> {
    const settings = this.getSettings();
    const name = input.name.trim() || file.basename;
    const existingKey = this.parseBook(file)?.bookKey ?? "";
    const fields: Record<string, unknown> = {
      start: input.start.trim() || todaySlash(),
      book_key: input.bookKey.trim() || existingKey,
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
    await this.app.vault.process(file, (data) => replaceFrontmatter(data, frontmatter));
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
    const folder = this.getSettings().excerptsFolder;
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
      bookKey: fm.book_key !== undefined && fm.book_key !== null ? String(fm.book_key) : "",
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

/** 生成 32 位大写十六进制 book_key（与现有 MD5 风格键一致）。 */
function generateBookKey(): string {
  const hex = "0123456789ABCDEF";
  let key = "";
  for (let i = 0; i < 32; i++) {
    key += hex[Math.floor(Math.random() * 16)];
  }
  return key;
}
