/**
 * 高亮导入的书目匹配（纯逻辑）：
 * 优先级 = 账本映射 → 记住跳过 → 元数据缺失/孤儿默认跳过 → 首次候选匹配。
 * 书名归一唯一命中即自动匹配现有书（作者写法差异/缺失仅轻量提示，不阻塞）；
 * 多候选同名必须人工确认；未命中且书名/作者可识别默认显式列入「将新建书籍」；
 * 绝不创建 Unknown 书、不静默新建、不采用 asset_id 当 book_key。
 */
import type {
  ImportBookGroup,
  ImportBookMapping,
  ImportRawBook,
  ImportSkippedBookRecord,
  ImportSource,
  ImportState,
  MatchBook
} from "./import-types";
import {
  compareAuthors,
  matchTitleStrength
} from "./import-normalize";

export interface BookCandidateMatch {
  candidates: MatchBook[];
  strength: 0 | 1 | 2 | 3;
}

/** 查找与来源书名匹配的现有书架书目（返回最高匹配强度的全部候选）。 */
export function findBookCandidates(
  sourceTitle: string,
  books: readonly MatchBook[]
): BookCandidateMatch {
  let bestStrength: 0 | 1 | 2 | 3 = 0;
  const candidates: MatchBook[] = [];
  for (const book of books) {
    const strength = matchTitleStrength(sourceTitle, book.name);
    if (strength === 0) continue;
    if (strength > bestStrength) {
      bestStrength = strength;
      candidates.length = 0;
      candidates.push(book);
    } else if (strength === bestStrength) {
      candidates.push(book);
    }
  }
  return { candidates, strength: bestStrength };
}

export interface BuildBookGroupsParams {
  source: ImportSource;
  rawBooks: readonly ImportRawBook[];
  books: readonly MatchBook[];
  ledger: ImportState;
  defaultStatus: string;
}

/** 账本中记住的跳过书目。 */
export function findRememberedSkip(
  ledger: ImportState,
  source: ImportSource,
  sourceBookId: string
): ImportSkippedBookRecord | undefined {
  return ledger.skippedBooks.find((entry) => entry.source === source && entry.sourceBookId === sourceBookId);
}

/** 账本中记住的书目映射（仅当目标书仍存在时有效）。 */
export function findValidMapping(
  ledger: ImportState,
  source: ImportSource,
  sourceBookId: string,
  books: readonly MatchBook[]
): { mapping: ImportBookMapping; book: MatchBook } | null {
  const mapping = ledger.bookMappings.find(
    (entry) => entry.source === source && entry.sourceBookId === sourceBookId
  );
  if (!mapping) return null;
  const book = books.find((entry) => entry.bookKey === mapping.bookKey);
  if (!book) return null;
  return { mapping, book };
}

function sourceTagFor(source: ImportSource): string {
  return source === "apple" ? "APPLE" : "Kindle";
}

/** 唯一书名自动匹配时的轻量作者对比提示（不阻塞确认）。 */
export function buildAuthorHintFor(
  sourceAuthorRaw: unknown,
  bookAuthors: readonly unknown[]
): string | undefined {
  if (compareAuthors(sourceAuthorRaw, bookAuthors) === "compatible") return undefined;
  const source = typeof sourceAuthorRaw === "string" ? sourceAuthorRaw.trim() : "";
  const book = bookAuthors.map((author) => String(author ?? "").trim()).filter(Boolean).join(" / ");
  return `来源作者：${source || "未提供"} ｜ 书架作者：${book || "未填"}`;
}

export type ImportBookDisplayBucket = "matched" | "new" | "skipped";

/** 书目在 Step 3 分区与 Step 4 数据预览中的展示分组：匹配现有书 → 新建书籍 → 跳过/未导入。 */
export function importBookDisplayBucket(group: ImportBookGroup): ImportBookDisplayBucket {
  if (group.action === "existing" && group.targetBookKey) return "matched";
  if (group.action === "new" && !group.isUnknownMeta) return "new";
  return "skipped";
}

/**
 * 按「匹配现有书 → 新建书籍 → 跳过/未导入」排序展示。
 * 传入 newItemCounts 时，同组内按新增条数降序再按来源书名排序（最终以原始索引兜底保证稳定）；
 * 未传入时同组内保持原始稳定顺序。
 */
export function sortImportBookGroupsForDisplay(
  groups: readonly ImportBookGroup[],
  newItemCounts?: Readonly<Record<string, number>>
): ImportBookGroup[] {
  const rank: Record<ImportBookDisplayBucket, number> = { matched: 0, new: 1, skipped: 2 };
  return groups
    .map((group, index) => ({ group, index, bucket: importBookDisplayBucket(group) }))
    .sort((a, b) => {
      const byBucket = rank[a.bucket] - rank[b.bucket];
      if (byBucket !== 0) return byBucket;
      if (newItemCounts) {
        const byCount = (newItemCounts[b.group.sourceBookId] ?? 0) - (newItemCounts[a.group.sourceBookId] ?? 0);
        if (byCount !== 0) return byCount;
        const byTitle = a.group.sourceTitle.localeCompare(b.group.sourceTitle, "zh-Hans-CN");
        if (byTitle !== 0) return byTitle;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.group);
}

/** 按已确认口径构建导入书目匹配分组（只预选，绝不静默新建或创建 Unknown）。 */
export function buildImportBookGroups(params: BuildBookGroupsParams): ImportBookGroup[] {
  const { source, rawBooks, books, ledger, defaultStatus } = params;
  const sourceTag = sourceTagFor(source);
  const groups: ImportBookGroup[] = [];

  for (const rawBook of rawBooks) {
    const validTitle = !rawBook.isUnknownMeta && rawBook.sourceTitle.trim().length > 0;
    const draftName = validTitle ? rawBook.sourceTitle.trim() : "";
    const newBookDraft = {
      name: draftName,
      author: rawBook.sourceAuthor.trim(),
      source: sourceTag,
      status: defaultStatus
    };
    const base = {
      source,
      sourceBookId: rawBook.sourceBookId,
      sourceTitle: rawBook.sourceTitle,
      sourceAuthor: rawBook.sourceAuthor,
      isUnknownMeta: rawBook.isUnknownMeta,
      isOrphan: rawBook.isOrphan,
      rememberSkip: false,
      newBookDraft
    };

    // 1. 账本映射优先（对孤儿/元数据缺失书目同样生效：人工匹配后下次自动映射）
    const mapped = findValidMapping(ledger, source, rawBook.sourceBookId, books);
    if (mapped) {
      groups.push({
        ...base,
        matchOrigin: "ledger",
        candidates: [toCandidate(mapped.book)],
        action: "existing",
        targetBookKey: mapped.book.bookKey,
        authorHint: buildAuthorHintFor(rawBook.sourceAuthor, mapped.book.author)
      });
      continue;
    }

    // 2. 记住跳过此书
    const remembered = findRememberedSkip(ledger, source, rawBook.sourceBookId);
    if (remembered) {
      groups.push({
        ...base,
        matchOrigin: "remembered-skip",
        candidates: [],
        action: "skip",
        targetBookKey: "",
        rememberSkip: true
      });
      continue;
    }

    // 3. 元数据缺失 / 孤儿标注：进入「需要确认」，只允许跳过或匹配现有书，绝不创建 Unknown 书
    if (rawBook.isUnknownMeta || !validTitle) {
      groups.push({
        ...base,
        matchOrigin: rawBook.isOrphan ? "orphan" : "unknown",
        candidates: [],
        action: "pending",
        targetBookKey: "",
        conflictReason: rawBook.isOrphan
          ? "BKLibrary 无对应书目（孤儿标注），不创建 Unknown 书"
          : "来源缺少有效书名（元数据缺失），不创建 Unknown 书"
      });
      continue;
    }

    // 4. 首次候选匹配
    const { candidates } = findBookCandidates(rawBook.sourceTitle, books);
    if (candidates.length === 1) {
      groups.push({
        ...base,
        matchOrigin: "unique",
        candidates: candidates.map(toCandidate),
        action: "existing",
        targetBookKey: candidates[0].bookKey,
        authorHint: buildAuthorHintFor(rawBook.sourceAuthor, candidates[0].author)
      });
      continue;
    }
    if (candidates.length >= 2) {
      groups.push({
        ...base,
        matchOrigin: "conflict",
        candidates: candidates.map(toCandidate),
        action: "pending",
        targetBookKey: "",
        conflictReason: `命中书架 ${candidates.length} 本相近书目，请人工确认归属`
      });
      continue;
    }

    // 5. 未命中且书名/作者可识别：显式列入「将新建书籍」（用户可改为匹配现有书/跳过）
    groups.push({
      ...base,
      matchOrigin: "unmatched",
      candidates: [],
      action: "new",
      targetBookKey: ""
    });
  }

  return groups;
}

function toCandidate(book: MatchBook): ImportBookGroup["candidates"][number] {
  return {
    bookKey: book.bookKey,
    name: book.name,
    author: book.author,
    excerptCount: book.excerptCount
  };
}

/** 书目分组是否需要人工确认（决定「确认并开始导入」是否禁用）。 */
export function isBookGroupPending(group: ImportBookGroup): boolean {
  if (group.action === "pending") return true;
  if (group.action === "existing" && !group.targetBookKey.trim()) return true;
  if (group.action === "new" && !group.newBookDraft.name.trim()) return true;
  return false;
}

export function countPendingBooks(groups: readonly ImportBookGroup[]): number {
  return groups.filter(isBookGroupPending).length;
}

/** 供 UI 预览：按组内匹配后的现有书构造候选详情。 */
export function resolveCandidateBook(group: ImportBookGroup, books: readonly MatchBook[]): MatchBook | undefined {
  if (!group.targetBookKey) return undefined;
  return books.find((book) => book.bookKey === group.targetBookKey);
}
