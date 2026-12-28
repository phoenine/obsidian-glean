import { App, TFile, normalizePath } from "obsidian";
import { DEFAULT_EXCERPT_FILE_PREFIX, DEFAULT_EXCERPTS_FOLDER } from "../constants";
import { BookService } from "./book-service";
import type { Book, Excerpt, ExcerptEditSnapshot, ExcerptFieldUpdates, ExcerptInput, ZhaiZhaiSettings } from "../types";
import { timestampForFilename, todaySlash } from "../utils/date";
import { formatSlashDateLocal } from "../utils/import-normalize";
import { serializeFrontmatter, setFrontmatterFieldPreservingOrder, toStringList } from "../utils/frontmatter";
import { normalizeTagLabels } from "../utils/tags";
import { excerptBelongsToBook, isLegacyMatchKey, normalizeBookKey, readBookKeyFromContent } from "../utils/book-key";
import { normalizeFolderSetting } from "../utils/folder-path";
import { ensureVaultFolder } from "../utils/vault-folders";
import { t } from "../i18n";
import {
  EXCERPT_FIELD_ORDER,
  parseExcerptEditSnapshot,
  updateExcerptContent,
  type ExcerptUpdateOptions
} from "../utils/excerpt-frontmatter";
import {
  EMPTY_THINKING_CARD,
  THINKING_FIELDS,
  parseThinkingCard,
  replaceThinkingCard,
  serializeThinkingCard,
  type ThinkingCard
} from "../utils/thinking-card";
import { parseCoachReview, replaceCoachReview, type CoachReview } from "../utils/coach-review";

/** 摘抄卡片的读写：扫描配置的摘抄目录、新建卡片。 */
export class ExcerptService {
  private books: BookService;

  constructor(
    private app: App,
    private getSettings: () => ZhaiZhaiSettings,
    books?: BookService
  ) {
    this.books = books ?? new BookService(app, getSettings);
  }

  /** 全部摘抄卡片，按创建时间倒序（新在前）。 */
  listExcerpts(): Excerpt[] {
    const folderPath = this.excerptsFolderPath();
    const excerpts: Excerpt[] = [];
    for (const file of this.app.vault.getFiles()) {
      if (!file.path.startsWith(`${folderPath}/`) || file.extension !== "md") continue;
      const excerpt = this.parseExcerpt(file);
      if (excerpt) excerpts.push(excerpt);
    }
    return excerpts.sort((a, b) => {
      const ka = a.created ?? "";
      const kb = b.created ?? "";
      if (ka !== kb) return ka < kb ? 1 : -1;
      return a.path.localeCompare(b.path);
    });
  }

  /** 某本书的全部摘抄，按创建时间倒序。 */
  listExcerptsForBook(bookKey: string): Excerpt[] {
    const key = normalizeBookKey(bookKey);
    if (!key) return [];
    return this.listExcerpts().filter((excerpt) => normalizeBookKey(excerpt.bookKey) === key);
  }

  /**
   * 某本书的全部摘抄（含无 key 旧书按 book wikilink 回退归属）：
   * - 有 key 的书籍按非空 book_key 精确匹配；
   * - 无 key 旧书只匹配同样无 key 且链接指向该书的旧摘抄，避免空 key 串书。
   */
  listExcerptsForBookRecord(book: Book): Excerpt[] {
    return this.listExcerpts().filter((excerpt) => excerptBelongsToBook(excerpt, book));
  }

  /** 路径是否位于配置的摘抄目录。 */
  isExcerptPath(path: string): boolean {
    const folderPath = this.excerptsFolderPath();
    return path.startsWith(`${folderPath}/`) && path.endsWith(".md");
  }

  /** 解析单个摘抄文件；非摘抄目录返回 null。 */
  getExcerptByFile(file: TFile): Excerpt | null {
    if (!this.isExcerptPath(file.path)) return null;
    return this.parseExcerpt(file);
  }

  /** 新建摘抄卡片，返回创建的 TFile。 */
  async createExcerpt(input: ExcerptInput, thinking: ThinkingCard | null = null): Promise<TFile> {
    const quote = input.quote.trim();
    const bookKey = await this.ensureBookKeyFor(input.book);
    input.book.bookKey = bookKey;
    input.book.bookKeyMissing = false;
    const fields: Record<string, unknown> = {
      created: todaySlash(),
      book_key: bookKey,
      quote,
      book: this.bookLink(input.book),
      insight: input.insight.trim(),
      chapter: toNumberOrUndefined(input.chapter),
      page: toNumberOrUndefined(input.page),
      tags: input.tags,
      mood: input.mood.trim()
    };
    const frontmatter = serializeFrontmatter(orderedFields(fields));
    const card = thinking ?? EMPTY_THINKING_CARD;
    const body = hasThinkingCardContent(card) ? `\n\n${serializeThinkingCard(card)}\n` : "\n";
    const folderPath = this.excerptsFolderPath();
    const targetPath = this.uniquePath(folderPath);
    await ensureVaultFolder(this.app, folderPath);
    return this.app.vault.create(targetPath, `${frontmatter}${body}`);
  }

  /**
   * 按导入口径新建摘抄卡片（一条来源高亮 = 一张卡）：
   * - created / 文件名时间戳均使用来源本地时间（不随导入时刻变化）
   * - quote/insight/created/book_key/book 按现有 KnowledgeOS 字段顺序写入，零 schema 变更
   * - tags / mood 留空；默认不预写空的思考卡片，待用户在摘抄详情填写并保存时按需写入
   * - 同秒冲突沿用 uniquePath 的 -1 后缀，不跳过、不覆盖已有文件
   */
  async createImportedExcerpt(input: {
    bookKey: string;
    bookBasename: string;
    quote: string;
    insight: string;
    created: Date;
    page?: number;
  }): Promise<TFile> {
    const bookKey = normalizeBookKey(input.bookKey);
    if (!bookKey || isLegacyMatchKey(bookKey)) {
      throw new Error(t("service.excerpt.bookKeyMissing"));
    }
    const fields: Record<string, unknown> = {
      created: formatSlashDateLocal(input.created),
      book_key: bookKey,
      quote: input.quote.trim(),
      book: `[[${input.bookBasename}]]`,
      insight: input.insight.trim(),
      chapter: undefined,
      page: input.page,
      tags: [],
      mood: ""
    };
    const frontmatter = serializeFrontmatter(orderedFields(fields));
    const body = "\n";
    const folderPath = this.excerptsFolderPath();
    const targetPath = this.uniquePath(folderPath, timestampForFilename(input.created));
    await ensureVaultFolder(this.app, folderPath);
    return this.app.vault.create(targetPath, `${frontmatter}${body}`);
  }

  /** 预览某来源时间对应的预计落盘路径（当前磁盘状态下的唯一路径）。 */
  previewImportedExcerptPath(created: Date): string {
    const folderPath = this.excerptsFolderPath();
    return this.uniquePath(folderPath, timestampForFilename(created));
  }

  /** 读取摘抄笔记正文中的思考卡片（未填写任何区块返回空卡）。 */
  async readThinkingCard(file: TFile): Promise<ThinkingCard> {
    const { thinking } = await this.readExcerptNotes(file);
    return thinking;
  }

  /** 一次读出思考卡片与文末教练点评。 */
  async readExcerptNotes(file: TFile): Promise<{ thinking: ThinkingCard; review: CoachReview | null }> {
    const content = await this.app.vault.read(file);
    return {
      thinking: parseThinkingCard(content) ?? { ...EMPTY_THINKING_CARD },
      review: parseCoachReview(content)
    };
  }

  /**
   * 把思考卡片写回摘抄笔记正文（保留 frontmatter 与文末教练点评）：
   * 按需写入 —— 思考卡没有任何内容且旧笔记本来就没有思考卡片区块时保持正文不变，
   * 避免重新引入空骨架；已有思考卡的旧笔记仍按原逻辑整块替换（不做破坏性改动）。
   */
  async writeThinkingCard(file: TFile, card: ThinkingCard): Promise<void> {
    await this.app.vault.process(file, (data) => {
      if (!hasThinkingCardContent(card)) {
        const hasExistingBlock = parseThinkingCard(data) !== null || /^## 思考卡片[ \t]*$/m.test(data);
        if (!hasExistingBlock) return data;
      }
      return replaceThinkingCard(data, card);
    });
  }

  /** 把教练点评写到摘抄笔记最下方的 quote callout（已有则替换）。 */
  async writeCoachReview(file: TFile, review: CoachReview): Promise<void> {
    await this.app.vault.process(file, (data) => replaceCoachReview(data, review));
  }

  /**
   * 更新摘抄 frontmatter 中的已知字段（quote / insight / chapter / page / tags / mood）。
   * 在 vault.process 回调内从实时正文解析 frontmatter 并合并改动，不依赖 metadataCache；
   * 只修改 updates 中出现的字段，保留未编辑字段原始 YAML、其他字段与正文；支持初始快照冲突检测。
   */
  async updateExcerptFields(
    file: TFile,
    updates: ExcerptFieldUpdates,
    options: ExcerptUpdateOptions = {}
  ): Promise<void> {
    await this.app.vault.process(file, (data) => updateExcerptContent(data, updates, options));
  }

  /**
   * 为无 book_key 的旧摘抄补齐 book_key（保留其余字段原始行/未知字段/正文）。
   * 已有非空 book_key 时原样返回不改写。
   */
  async ensureExcerptBookKey(file: TFile, bookKey: string): Promise<{ bookKey: string; changed: boolean }> {
    const key = normalizeBookKey(bookKey);
    if (!key || isLegacyMatchKey(key)) {
      throw new Error(t("service.excerpt.bookKeyBackfillMissing"));
    }
    const content = await this.app.vault.read(file);
    const existing = readBookKeyFromContent(content);
    if (existing) return { bookKey: existing, changed: false };
    let finalKey = key;
    let changed = true;
    await this.app.vault.process(file, (data) => {
      const liveExisting = readBookKeyFromContent(data);
      if (liveExisting) {
        finalKey = liveExisting;
        changed = false;
        return data;
      }
      return setFrontmatterFieldPreservingOrder(data, "book_key", key, { after: ["created"] });
    });
    return { bookKey: finalKey, changed };
  }

  /** 从实时正文读取摘抄可编辑字段的原始快照（解析失败抛出错误）。 */
  async readExcerptEditSnapshot(file: TFile): Promise<ExcerptEditSnapshot> {
    const content = await this.app.vault.read(file);
    const parsed = parseExcerptEditSnapshot(content);
    if (!parsed.ok || !parsed.snapshot) {
      throw new Error(t("service.excerpt.frontmatterParseFailed", {
        error: parsed.error ?? t("service.excerpt.frontmatterParseInvalid")
      }));
    }
    return parsed.snapshot;
  }

  /**
   * 删除整张摘抄笔记（原文、感悟、思考卡片与教练点评都写在同一 Markdown 文件中）。
   * 使用 Obsidian FileManager.trashFile 遵循用户「删除的文件」设置（系统废纸篓 / 库内 .trash）。
   */
  async deleteExcerpt(file: TFile): Promise<void> {
    if (!this.isExcerptPath(file.path)) {
      throw new Error(t("service.excerpt.onlyExcerptsFolder", { path: file.path }));
    }
    const current = this.app.vault.getAbstractFileByPath(file.path);
    if (!(current instanceof TFile)) {
      throw new Error(t("service.excerpt.fileMissing", { path: file.path }));
    }
    // 确认弹窗持有的是原摘抄的 TFile；同一路径可能已被同步或外部操作替换。
    // 不要把原摘抄的删除确认转移到新文件上。
    if (current !== file) {
      throw new Error(t("service.excerpt.replaced"));
    }
    await this.app.fileManager.trashFile(current);
  }

  /** 生成唯一的摘抄文件名：摘抄_YYYY-MM-DD-HH-mm-ss.md（同秒冲突追加 -1 后缀）。 */
  private uniquePath(folderPath: string, stamp: string = timestampForFilename()): string {
    const base = `${DEFAULT_EXCERPT_FILE_PREFIX}_${stamp}`;
    let candidate = `${folderPath}/${base}.md`;
    let suffix = 1;
    while (this.app.vault.getAbstractFileByPath(candidate) instanceof TFile) {
      candidate = `${folderPath}/${base}-${suffix}.md`;
      suffix += 1;
    }
    return candidate;
  }

  /** 摘抄卡片的书签 wikilink，如 [[《书名》]]。 */
  bookLink(book: { file: TFile }): string {
    return `[[${book.file.basename}]]`;
  }

  private parseExcerpt(file: TFile): Excerpt | null {
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter ?? {};
    const quote = fm.quote !== undefined && fm.quote !== null ? String(fm.quote) : undefined;
    const rawEditSnapshot: ExcerptEditSnapshot = {
      quote: toRawScalarText(fm.quote),
      insight: toRawScalarText(fm.insight),
      chapter: toRawScalarText(fm.chapter),
      page: toRawScalarText(fm.page),
      tags: toRawTagList(fm.tags),
      mood: toRawScalarText(fm.mood)
    };
    return {
      file,
      path: file.path,
      created: fm.created !== undefined && fm.created !== null ? String(fm.created) : undefined,
      bookKey: normalizeBookKey(fm.book_key) || undefined,
      quote,
      book: fm.book !== undefined && fm.book !== null ? String(fm.book) : undefined,
      insight: fm.insight !== undefined && fm.insight !== null ? String(fm.insight) : undefined,
      chapter: toNumberOrUndefined(fm.chapter),
      page: toNumberOrUndefined(fm.page),
      tags: normalizeTagsFromFrontmatter(fm.tags),
      mood: fm.mood !== undefined && fm.mood !== null ? String(fm.mood) : undefined,
      rawEditSnapshot
    };
  }

  private async ensureBookKeyFor(book: Book): Promise<string> {
    if (book.file) {
      const ensured = await this.books.ensureBookKey(book.file);
      return ensured.bookKey;
    }
    const key = normalizeBookKey(book.bookKey);
    if (!key || isLegacyMatchKey(key)) {
      throw new Error(t("service.excerpt.bookKeyUnreadable"));
    }
    return key;
  }

  private excerptsFolderPath(): string {
    return normalizePath(normalizeFolderSetting(this.getSettings().excerptsFolder, DEFAULT_EXCERPTS_FOLDER));
  }
}

function normalizeTagsFromFrontmatter(value: unknown): string[] | undefined {
  const list = toStringList(value);
  if (!list) return undefined;
  const normalized = normalizeTagLabels(list);
  return normalized.length > 0 ? normalized : undefined;
}

/** 思考卡是否填写过任意字段（空白不算内容）。 */
function hasThinkingCardContent(card: ThinkingCard): boolean {
  return THINKING_FIELDS.some((field) => card[field.key].trim() !== "");
}

function orderedFields(fields: Record<string, unknown>): Record<string, unknown> {
  const ordered: Record<string, unknown> = {};
  for (const key of EXCERPT_FIELD_ORDER) {
    if (key in fields) ordered[key] = fields[key];
  }
  const known = new Set<string>(EXCERPT_FIELD_ORDER);
  for (const [key, value] of Object.entries(fields)) {
    // Obsidian metadataCache 会附加 position 元数据，不是文件字段；其余未知字段保持原样写在已知字段之后。
    if (known.has(key) || key === "position") continue;
    ordered[key] = value;
  }
  return ordered;
}

function toNumberOrUndefined(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function toRawScalarText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function toRawTagList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    return value.map((item) => toRawScalarText(item).trim()).filter(Boolean);
  }
  const text = toRawScalarText(value).trim();
  return text ? [text] : [];
}
