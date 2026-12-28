/**
 * 高亮导入的书目匹配（纯逻辑）：
 * 优先级 = 账本映射 → 记住跳过 → 元数据缺失/孤儿默认跳过 → 首次候选匹配。
 * 书名归一唯一命中即自动匹配现有书（作者写法差异/缺失仅轻量提示，不阻塞）；
 * 多候选同名必须人工确认；未命中且书名/作者可识别默认显式列入「将新建书籍」；
 * 绝不创建 Unknown 书、不静默新建、不采用 asset_id 当 book_key。
 */
import {
  importSourceBookTag,
  type ImportBookCandidate,
  type ImportBookGroup,
  type ImportBookMapping,
  type ImportRawBook,
  type ImportSkippedBookRecord,
  type ImportSource,
  type ImportState,
  type MatchBook
} from "./import-types";
import { findBookSourcesInLedger } from "./import-ledger";
import {
  compareAuthors,
  matchTitleStrength,
  normalizeTitleBase
} from "./import-normalize";
import { t } from "../i18n";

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

/**
 * 该书目分组是否允许「记住跳过此书」写入账本：
 * - 普通有书名书目允许；
 * - 拥有独立稳定 sourceBookId 的孤儿书目（如 TauriView / Apple Books 残留标注文件）也允许，避免每次导入重复手动跳过；
 * - 真正缺失元数据且无独立书目 ID 的未知桶不允许（防止误伤后续无关缺书名条目）。
 */
export function canRememberSkipBook(
  group: Pick<ImportBookGroup, "isUnknownMeta" | "isOrphan" | "sourceBookId">
): boolean {
  if (!group.isUnknownMeta) return true;
  return group.isOrphan === true && group.sourceBookId.trim().length > 0;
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
  return importSourceBookTag(source);
}

/** 检查来源列表是否已包含某来源标记（大小写不敏感）。 */
export function hasSourceTag(existingSources: readonly string[] | undefined, sourceTag: string): boolean {
  const target = sourceTag.trim().toLowerCase();
  if (!target || !existingSources) return false;
  return existingSources.some((entry) => entry.trim().toLowerCase() === target);
}

/** 汇总某现有书在 frontmatter source 与导入账本中已绑定的来源标记（去重）。 */
export function computeExistingSourcesForBook(
  book: Pick<MatchBook, "bookKey" | "source"> | undefined,
  ledger: ImportState
): string[] {
  if (!book) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(trimmed);
  };
  for (const tag of book.source ?? []) push(tag);
  for (const src of findBookSourcesInLedger(ledger, book.bookKey)) push(sourceTagFor(src));
  return result;
}

/** 唯一书名自动匹配时的轻量作者对比提示（不阻塞确认）。 */
export function buildAuthorHintFor(
  sourceAuthorRaw: unknown,
  bookAuthors: readonly unknown[]
): string | undefined {
  if (compareAuthors(sourceAuthorRaw, bookAuthors) === "compatible") return undefined;
  const source = typeof sourceAuthorRaw === "string" ? sourceAuthorRaw.trim() : "";
  const book = bookAuthors.map((author) => String(author ?? "").trim()).filter(Boolean).join(" / ");
  return t("import.match.authorHint", {
    source: source || t("import.match.authorMissing"),
    book: book || t("import.match.bookAuthorMissing")
  });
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
      const existingSources = computeExistingSourcesForBook(mapped.book, ledger);
      groups.push({
        ...base,
        matchOrigin: "ledger",
        candidates: [toCandidate(mapped.book)],
        action: "existing",
        targetBookKey: mapped.book.bookKey,
        existingSources,
        appendSourceTag: !hasSourceTag(existingSources, sourceTag),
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
          ? (source === "tauriview"
            ? t("import.match.conflict.orphanTauri")
            : t("import.match.conflict.orphanApple"))
          : t("import.match.conflict.missingMeta")
      });
      continue;
    }

    // 4. 首次候选匹配：仅强等价（strength >= 2）且唯一候选自动归属；弱匹配/多候选进入需要确认
    const { candidates, strength } = findBookCandidates(rawBook.sourceTitle, books);
    if (candidates.length === 1 && strength >= 2) {
      const existingSources = computeExistingSourcesForBook(candidates[0], ledger);
      groups.push({
        ...base,
        matchOrigin: "unique",
        candidates: candidates.map(toCandidate),
        action: "existing",
        targetBookKey: candidates[0].bookKey,
        existingSources,
        appendSourceTag: !hasSourceTag(existingSources, sourceTag),
        authorHint: buildAuthorHintFor(rawBook.sourceAuthor, candidates[0].author)
      });
      continue;
    }
    if (candidates.length >= 1) {
      groups.push({
        ...base,
        matchOrigin: "conflict",
        candidates: candidates.map(toCandidate),
        action: "pending",
        targetBookKey: "",
        conflictReason: candidates.length >= 2
          ? t("import.match.conflict.multi", { count: candidates.length })
          : t("import.match.conflict.weak")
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

export function toCandidate(book: MatchBook): ImportBookGroup["candidates"][number] {
  return {
    bookKey: book.bookKey,
    name: book.name,
    author: book.author,
    source: book.source,
    excerptCount: book.excerptCount,
    path: book.path
  };
}

/** 新书书名校验（UI 与服务层共用，前置阻断空书名 / Unknown 占位 / 书架同名冲突）。 */
export function forbiddenNewBookNameReason(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return t("import.match.name.empty");
  if (/^[(（\[]?(?:unknown|未知|未识别书名|未匹配书目|元数据缺失)/i.test(trimmed)) {
    return t("import.match.name.placeholder");
  }
  const key = normalizeTitleBase(trimmed);
  if (!key || key === "unknown" || key === "未知" || key === "未识别书名元数据缺失") {
    return t("import.match.name.invalid");
  }
  return null;
}

/** 仅当 createdBookKey 仍对应当前显式新建决定（同 action=new 且书名未改）时才允许复用。 */
export function canReuseCreatedBook(group: ImportBookGroup): boolean {
  if (group.action !== "new" || !group.createdBookKey) return false;
  const draftName = group.newBookDraft.name.trim();
  if (!draftName || forbiddenNewBookNameReason(draftName) !== null) return false;
  if (group.createdBookName && normalizeTitleBase(group.createdBookName) !== normalizeTitleBase(draftName)) {
    return false;
  }
  return true;
}

/** 校验 action=new 的书目：空书名/Unknown/书架同名/本批同名冲突均返回可读原因。 */
export function newBookNameError(
  group: ImportBookGroup,
  books: readonly MatchBook[],
  groups: readonly ImportBookGroup[] = []
): string | null {
  if (group.action !== "new" || group.isUnknownMeta) return null;
  const name = group.newBookDraft.name.trim();
  const basicReason = forbiddenNewBookNameReason(name);
  if (basicReason) return basicReason;
  const normalized = normalizeTitleBase(name);
  const reusableKey = canReuseCreatedBook(group) ? group.createdBookKey : "";
  const sameName = books.find(
    (book) => book.bookKey !== reusableKey && normalizeTitleBase(book.name) === normalized
  );
  if (sameName) {
    return t("import.match.name.exists", { name: sameName.name });
  }
  const batchDuplicate = groups.find(
    (other) => other !== group
      && other.sourceBookId !== group.sourceBookId
      && other.action === "new"
      && !other.isUnknownMeta
      && normalizeTitleBase(other.newBookDraft.name) === normalized
  );
  if (batchDuplicate) {
    const otherName = batchDuplicate.newBookDraft.name.trim() || batchDuplicate.sourceTitle;
    return t("import.match.name.batchDuplicate", { name: otherName });
  }
  return null;
}

/** 书目分组是否需要人工确认（决定「确认并开始导入」是否禁用）。 */
export function isBookGroupPending(
  group: ImportBookGroup,
  books: readonly MatchBook[] = [],
  groups: readonly ImportBookGroup[] = [group]
): boolean {
  if (group.action === "pending") return true;
  if (group.action === "existing" && !group.targetBookKey.trim()) return true;
  if (group.action === "new" && newBookNameError(group, books, groups) !== null) return true;
  return false;
}

export function countPendingBooks(groups: readonly ImportBookGroup[], books: readonly MatchBook[] = []): number {
  return groups.filter((group) => isBookGroupPending(group, books, groups)).length;
}

export interface QuickCandidatePresentation {
  bookKey: string;
  label: string;
  ariaLabel: string;
  title: string;
}

export interface CandidateButtonPresentation {
  chips: QuickCandidatePresentation[];
  hiddenCount: number;
  selectOptions: QuickCandidatePresentation[];
}

export const MAX_QUICK_CANDIDATES = 3;

function presentCandidates(candidates: readonly ImportBookCandidate[]): QuickCandidatePresentation[] {
  const titleCount = new Map<string, number>();
  const titleAuthorCount = new Map<string, number>();
  const rows = candidates.map((candidate) => {
    const normalizedTitle = normalizeTitleBase(candidate.name);
    const authorText = candidate.author.map((author) => String(author).trim()).filter(Boolean).join(" / ")
      || t("import.match.authorUnset");
    const titleAuthorKey = `${normalizedTitle}::${authorText}`;
    titleCount.set(normalizedTitle, (titleCount.get(normalizedTitle) ?? 0) + 1);
    titleAuthorCount.set(titleAuthorKey, (titleAuthorCount.get(titleAuthorKey) ?? 0) + 1);
    return { candidate, normalizedTitle, authorText, titleAuthorKey };
  });
  return rows.map(({ candidate, normalizedTitle, authorText, titleAuthorKey }, index) => {
    const duplicatedTitle = (titleCount.get(normalizedTitle) ?? 0) > 1;
    const duplicatedTitleAuthor = duplicatedTitle && (titleAuthorCount.get(titleAuthorKey) ?? 0) > 1;
    const detailParts: string[] = [];
    if (duplicatedTitle) detailParts.push(authorText);
    if (duplicatedTitleAuthor) {
      detailParts.push(candidate.path ? candidate.path : t("import.match.version", { index: index + 1 }));
    }
    const label = detailParts.length > 0
      ? t("import.match.candidateWithDetail", { name: candidate.name, detail: detailParts.join(" · ") })
      : t("import.match.candidate", { name: candidate.name });
    const accessible = t("import.match.candidateAria", { label });
    return {
      bookKey: candidate.bookKey,
      label,
      ariaLabel: accessible,
      title: accessible
    };
  });
}

/**
 * 待确认候选按钮与下拉共用同一套消歧：
 * 推荐候选取前 maxQuick 个做快捷按钮（可传 allBooks 让重名消歧覆盖全部书架选项），下拉保留全量选项。
 */
export function presentCandidateButtons(
  candidates: readonly ImportBookCandidate[],
  allBooks: readonly ImportBookCandidate[] = [],
  maxQuick: number = MAX_QUICK_CANDIDATES
): CandidateButtonPresentation {
  const combined: ImportBookCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of [...candidates, ...allBooks]) {
    if (!entry.bookKey || seen.has(entry.bookKey)) continue;
    seen.add(entry.bookKey);
    combined.push(entry);
  }
  const selectOptions = presentCandidates(combined);
  const byKey = new Map(selectOptions.map((option) => [option.bookKey, option]));
  const recommended = candidates
    .map((candidate) => byKey.get(candidate.bookKey))
    .filter((option): option is QuickCandidatePresentation => Boolean(option));
  const chips = recommended.slice(0, Math.max(0, maxQuick));
  return {
    chips,
    hiddenCount: Math.max(0, recommended.length - chips.length),
    selectOptions
  };
}

/** 供 UI 预览：按组内匹配后的现有书构造候选详情。 */
export function resolveCandidateBook(group: ImportBookGroup, books: readonly MatchBook[]): MatchBook | undefined {
  if (!group.targetBookKey) return undefined;
  return books.find((book) => book.bookKey === group.targetBookKey);
}
