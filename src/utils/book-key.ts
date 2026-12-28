/**
 * 书籍 book_key 兼容与补齐辅助：
 * - 生成与 KnowledgeOS 既有 MD5 风格一致的 32 位大写十六进制 key；
 * - 读取/判断缺失或空 book_key（不把空 key 当作有效标识）；
 * - 为无 key 旧书匹配提供仅会话内使用的稳定 ref（不会写入 book_key 字段）；
 * - 按摘抄 book 链接回退归属，避免多本无 key 旧书的摘抄互相错挂。
 */
import { normalizeTitleBase, stripBookBrackets } from "./import-normalize";
import {
  parseFrontmatterEntries,
  setFrontmatterFieldPreservingOrder,
  splitFrontmatter
} from "./frontmatter";

const LEGACY_MATCH_KEY_PREFIX = "__keyless__:";

export function normalizeBookKey(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "object") return "";
  return String(value).trim();
}

export function isBookKeyMissing(value: unknown): boolean {
  return normalizeBookKey(value) === "";
}

/** 生成 32 位大写十六进制 book_key（与现有 MD5 风格键一致）。 */
export function generateBookKey(): string {
  const hex = "0123456789ABCDEF";
  let key = "";
  for (let i = 0; i < 32; i += 1) {
    key += hex[Math.floor(Math.random() * 16)];
  }
  return key;
}

/** 生成的/合法的标准 book_key 格式（32 位十六进制，兼容大小写输入展示大写）。 */
export function isValidGeneratedBookKey(value: string): boolean {
  return /^[A-F0-9]{32}$/.test(value.trim());
}

/**
 * 仅用于页面/导入匹配的稳定引用：有真实 key 用 key，无 key 旧书按路径生成临时 ref。
 * 该 ref 绝不能写入笔记 frontmatter 或账本映射，绑定前必须补齐真实 book_key。
 */
export function matchKeyForBook(book: { bookKey?: unknown; path: string }): string {
  const key = normalizeBookKey(book.bookKey);
  if (key) return key;
  return `${LEGACY_MATCH_KEY_PREFIX}${book.path}`;
}

export function isLegacyMatchKey(value: string): boolean {
  return value.startsWith(LEGACY_MATCH_KEY_PREFIX);
}

export function legacyMatchKeyPath(value: string): string | null {
  if (!isLegacyMatchKey(value)) return null;
  return value.slice(LEGACY_MATCH_KEY_PREFIX.length);
}

/** 从 `[[《书名》]]` / `[[Books/《书名》]]` 提取归一化书名。 */
export function extractExcerptBookLinkTitle(book: unknown): string {
  if (typeof book !== "string") return "";
  const trimmed = book.trim();
  if (!trimmed) return "";
  const match = /^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/.exec(trimmed);
  const raw = match ? match[1] : trimmed;
  const basename = raw.split(/[\\/]/).pop()?.replace(/\.md$/i, "") ?? raw;
  return normalizeTitleBase(stripBookBrackets(basename));
}

/**
 * 摘抄是否属于某本书：
 * - 书有真实 key：仅按非空 book_key 精确匹配；
 * - 无 key 旧书：仅匹配同样无 book_key、且 book wikilink 指向该书文件名/书名的旧摘抄，
 *   不把不同无 key 旧书的摘抄混在一起。
 */
export function excerptBelongsToBook(
  excerpt: { bookKey?: unknown; book?: unknown },
  book: { bookKey?: unknown; path?: string; file?: { basename?: string } }
): boolean {
  const bookKey = normalizeBookKey(book.bookKey);
  const excerptKey = normalizeBookKey(excerpt.bookKey);
  if (excerptKey) return Boolean(bookKey) && excerptKey === bookKey;
  const basename =
    book.file?.basename
    ?? (book.path ? book.path.split("/").pop()?.replace(/\.md$/i, "") ?? "" : "");
  const bookTitle = normalizeTitleBase(stripBookBrackets(basename));
  const linkTitle = extractExcerptBookLinkTitle(excerpt.book);
  return Boolean(bookTitle && linkTitle && bookTitle === linkTitle);
}

/**
 * 从笔记实时正文读取 book_key；无 frontmatter / 无该字段 / 空值返回空串。
 * 已有 frontmatter 但严格 YAML 解析失败时抛错，避免在损坏笔记上盲目写入。
 */
export function readBookKeyFromContent(content: string): string {
  const split = splitFrontmatter(content);
  if (!split.ok) {
    if (split.hasOpeningDelimiter) {
      throw new Error(`无法解析现有 frontmatter：${split.error ?? "格式错误"}`);
    }
    return "";
  }
  const parsed = parseFrontmatterEntries(content);
  if (!parsed.ok) {
    throw new Error(`无法解析现有 frontmatter：${parsed.error ?? "格式错误"}`);
  }
  const entry = parsed.entries.find((item) => item.key === "book_key");
  if (!entry) return "";
  return normalizeBookKey(entry.value);
}

/** 写入 book_key（按 KnowledgeOS 顺序放在 start 之后），保留其余字段原始行/注释/正文。 */
export function setBookKeyInContent(content: string, bookKey: string): string {
  const key = normalizeBookKey(bookKey);
  if (!key) throw new Error("book_key 不能为空");
  return setFrontmatterFieldPreservingOrder(content, "book_key", key, { after: ["start"] });
}
