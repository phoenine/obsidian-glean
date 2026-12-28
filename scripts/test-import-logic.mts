import { readFileSync } from "node:fs";
/**
 * P3 高亮导入纯逻辑测试：
 * - Kindle 解析（中英/BOM/CRLF/UTF-16/多笔记/重叠合并/日期/截断/稳定 ID）
 * - Apple 数据过滤与映射（type/删除/UUID/回退/时间/孤儿/缓存/合并/schema）
 * - 书目匹配（《纳瓦尔宝典》副标题场景、账本映射、多候选/作者冲突、禁止静默新建/Unknown）
 * - 账本/墓碑/恢复/清除/基线匹配/文件名同秒后缀/对账保护
 */
import {
  activeTopTab
} from "../src/utils/view-logic.ts";
import {
  authorKeys,
  compareAuthors,
  formatFilenameTimestampLocal,
  formatSlashDateLocal,
  matchTitleStrength,
  normalizeAuthorList,
  normalizeAuthorName,
  normalizeQuoteForMatch,
  normalizeTitleBase,
  parseCocoaDate,
  quoteContains,
  quoteSimilarity,
  splitAuthorRaw,
  stableHash,
  titleVariants
} from "../src/utils/import-normalize.ts";
import {
  buildAuthorHintFor,
  buildImportBookGroups,
  canReuseCreatedBook,
  countPendingBooks,
  findBookCandidates,
  forbiddenNewBookNameReason,
  importBookDisplayBucket,
  newBookNameError,
  presentCandidateButtons,
  sortImportBookGroupsForDisplay
} from "../src/utils/book-match.ts";
import {
  decodeTextBytes,
  kindleBookId,
  parseKindleClippings,
  parseKindleDate,
  parseKindleLocation,
  parseKindlePage
} from "../src/utils/kindle-import.ts";
import {
  buildAppleAnnotationQuery,
  buildAppleLibraryQuery,
  buildAppleValidationChecks,
  isAppleOriginalLibraryPath,
  mapAppleBooksSqlite,
  selectAppleDbFiles,
  validateAppleBooksSchema,
  type AppleAnnotationRow,
  type AppleLibraryRow
} from "../src/utils/apple-import.ts";
import {
  applyCardDeleted,
  applyGroupPersistence,
  applyVaultRename,
  clearIgnored,
  cloneImportState,
  collectIgnoredBookNames,
  emptyImportState,
  filterIgnoredRecords,
  linkBookMapping,
  normalizeImportState,
  reconcileMissingCards,
  recordActiveItem,
  rememberSkippedBook,
  restoreIgnored,
  serializeImportState,
  unlinkBookMapping
} from "../src/utils/import-ledger.ts";
import {
  buildMatchingBookBuckets,
  buildPreviewBookSections,
  buildImportPreview,
  computeQuoteDiffParts,
  computeQuoteReplaceDiff,
  defaultExpandedPreviewBookIds,
  evaluateImportConfirmation,
  evaluateMatchingNextGate,
  extractWikilinkTitle,
  findBaselineMatches,
  findFuzzyOverlapMatches,
  mergeInsightText,
  mergeQuoteText,
  planImportFileNames,
  resolveOverlapDecision,
  sortPerBookResultsForDisplay
} from "../src/utils/import-preview.ts";
import { parseTauriViewDataset } from "../src/utils/tauriview-import.ts";
import { appendFrontmatterSource } from "../src/utils/frontmatter.ts";
import { formatInsightPreviewText } from "../src/utils/insight-markdown.ts";
import {
  APPLE_PRIVACY_SETTINGS_URL,
  APPLE_TMP_COPY_DIR,
  buildAppleManualCopyCommand,
  classifyAppleAccessError,
  classifyAppleQuickCheckFailure,
  inspectAppleCopyDirectory,
  inspectAppleOriginalLibrary,
  isAppleRelevantDbFile
} from "../src/utils/apple-access.ts";
import type {
  ImportBookGroup,
  ImportParsedItem,
  ImportParseResult,
  ImportRawBook,
  ImportSkippedRecord,
  ImportState,
  MatchBook
} from "../src/utils/import-types.ts";

let failures = 0;
let assertions = 0;

function check(name: string, condition: boolean, detail?: string): void {
  assertions += 1;
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

function eq(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, ok, `expected: ${JSON.stringify(expected)}\n  actual: ${JSON.stringify(actual)}`);
}

/* =====================================================================
   1. 归一化 / 书名匹配 / 作者归一
   ===================================================================== */
console.log("归一化：书名 / 作者 / 正文");
check("书名去《》与全半角/标点归一", normalizeTitleBase("《纳瓦尔宝典》：财富与幸福指南！") === "纳瓦尔宝典财富与幸福指南");
check("titleVariants 支持冒号副标题", titleVariants("纳瓦尔宝典：财富与幸福指南").includes("纳瓦尔宝典"));
check("titleVariants 支持破折号副标题", titleVariants("人类简史—从动物到上帝").includes("人类简史"));
check(
  "titleVariants 支持括号丛书/后缀且普通括号数字后缀保持强匹配",
  titleVariants("认知觉醒（套装共2册）").includes("认知觉醒")
    && matchTitleStrength("认知觉醒（套装共2册）", "认知觉醒") === 2
);
check("副标题全名 ↔ 主书名 匹配强度为变体命中", matchTitleStrength("纳瓦尔宝典：财富与幸福指南", "《纳瓦尔宝典》") === 2);
check("完整标题相等为 3", matchTitleStrength("分心的孩子这样教", "分心的孩子这样教") === 3);
check("前缀匹配", matchTitleStrength("分心", "分心的孩子这样教") === 1);
check("全角括号与空白归一", matchTitleStrength("Feeling Great（套装）", "feeling   great") === 2);

eq("作者拆分（逗号/顿号/斜杠/&）", splitAuthorRaw("周岭、埃里克·乔根森 / 某人 & 另一人"), ["周岭", "埃里克·乔根森", "某人", "另一人"]);
check("去国籍括号作者归一", normalizeAuthorName("[美] 埃里克·乔根森") === normalizeAuthorName("埃里克·乔根森"));
check("作者集合兼容：国籍括号", compareAuthors("[美] 埃里克·乔根森", ["埃里克·乔根森"]) === "compatible");
check("作者集合兼容：分隔符/多作者", compareAuthors("吉姆·洛尔 / 托尼·施瓦茨", ["托尼·施瓦茨", "吉姆·洛尔"]) === "compatible");
check("作者集合兼容：英文中间名缩写", authorKeys("David D. Burns").includes("davidburns"));
check("Unknown 作者视为缺失", compareAuthors("Unknown", ["David Burns"]) === "missing");
check("书作者缺失视为缺失", compareAuthors("周岭", []) === "missing");
check("作者冲突", compareAuthors("周岭", ["埃里克·乔根森"]) === "conflict");
check("作者括号内容（英文原名/译名/国籍/译者）归一", normalizeAuthorName("埃里克·乔根森（Eric Jorgenson）") === normalizeAuthorName("埃里克·乔根森") && normalizeAuthorName("周岭（著）") === normalizeAuthorName("周岭"));
check("作者兼容：英文括号/译名", compareAuthors("埃里克·乔根森 (Eric Jorgenson)", ["埃里克·乔根森"]) === "compatible" && compareAuthors("周岭 著", ["周岭"]) === "compatible");
check("作者兼容：英文中间名/子集包含", compareAuthors("David Burns", ["David D. Burns (MD)"]) === "compatible" && compareAuthors("吉姆·洛尔", ["吉姆·洛尔", "托尼·施瓦茨"]) === "compatible");
check(
  "作者持久化保留原姓名（张译不被角色后缀截断）且匹配副本仅去明确角色标记",
  normalizeAuthorList("张译").join(",") === "张译"
    && normalizeAuthorName("张译") === "张译"
    && compareAuthors("张译 著", ["张译"]) === "compatible"
    && normalizeAuthorName("周岭 著") === normalizeAuthorName("周岭")
);
check("正文归一化 NFKC/空白/引号/大小写", normalizeQuoteForMatch("  “Hello”\u00A0 WORLD\n测试 ") === '"hello" world 测试');
check("相似度：包含关系视为高相似", quoteSimilarity("这是一个很长的句子用于测试重叠合并高亮内容", "这是一个很长的句子用于测试重叠合并高亮内容并补充") === 1);
check("包含判定", quoteContains("abc def 中文", "ABC DEF 中文补充"));
check("不相干正文不相似", quoteSimilarity("今天天气很好", "量子力学导论") < 0.3);
check("稳定哈希确定性", stableHash("abc") === stableHash("abc") && stableHash("abc") !== stableHash("abd"));

/* =====================================================================
   2. 书目匹配（含《纳瓦尔宝典》回归）
   ===================================================================== */
console.log("书目匹配：账本映射 → 唯一书名自动匹配 → 多候选待确认 / 未命中显式新建");
const navalBooks: MatchBook[] = [
  { bookKey: "naval-key", name: "纳瓦尔宝典", author: ["埃里克·乔根森"], excerptCount: 3 },
  { bookKey: "other-key", name: "精力管理", author: ["吉姆·洛尔"] }
];
const emptyLedger = emptyImportState();
const navalGroup = buildImportBookGroups({
  source: "apple",
  rawBooks: [
    {
      sourceBookId: "apple:asset:ASSET-NAVAL",
      source: "apple",
      sourceTitle: "纳瓦尔宝典：财富与幸福指南",
      sourceAuthor: "埃里克·乔根森",
      isUnknownMeta: false
    }
  ],
  books: navalBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "回归：《纳瓦尔宝典》+ Apple 带副标题全名唯一命中并预选现有书",
  navalGroup.action === "existing"
    && navalGroup.matchOrigin === "unique"
    && navalGroup.targetBookKey === "naval-key"
    && navalGroup.candidates.length === 1
);
check("预选不新建重复书、不改写现有 book_key", navalGroup.newBookDraft.name === "纳瓦尔宝典：财富与幸福指南" && navalGroup.targetBookKey !== "ASSET-NAVAL");
check("无待确认书目", countPendingBooks([navalGroup]) === 0);

const reverseGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [
    {
      sourceBookId: "kindle:book:x",
      source: "kindle",
      sourceTitle: "纳瓦尔宝典",
      sourceAuthor: "埃里克·乔根森",
      isUnknownMeta: false
    }
  ],
  books: [{ bookKey: "full-key", name: "纳瓦尔宝典：财富与幸福指南", author: ["埃里克·乔根森"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check("回归：来源主书名 ↔ 书架带副标题全名同样唯一命中", reverseGroup.action === "existing" && reverseGroup.targetBookKey === "full-key");

const multiBooks: MatchBook[] = [
  { bookKey: "k1", name: "分心不是我的错", author: ["爱德华·哈洛韦尔"] },
  { bookKey: "k2", name: "分心的孩子这样教", author: ["爱德华·哈洛韦尔"] }
];
const multiGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "kb", source: "kindle", sourceTitle: "分心", sourceAuthor: "爱德华·哈洛韦尔", isUnknownMeta: false }],
  books: multiBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check("多候选冲突进入待确认（不静默合并）", multiGroup.action === "pending" && multiGroup.matchOrigin === "conflict" && multiGroup.candidates.length === 2 && multiGroup.targetBookKey === "");
check("多候选计为待确认书目", countPendingBooks([multiGroup]) === 1);

const authorConflictGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "kb2", source: "kindle", sourceTitle: "Feeling Great", sourceAuthor: "Someone Else", isUnknownMeta: false }],
  books: [{ bookKey: "fg", name: "Feeling Great", author: ["David Burns"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "作者写法不一致但书名唯一命中：自动匹配现有书，仅轻量提示不阻塞",
  authorConflictGroup.action === "existing"
    && authorConflictGroup.matchOrigin === "unique"
    && authorConflictGroup.targetBookKey === "fg"
    && countPendingBooks([authorConflictGroup]) === 0
    && Boolean(authorConflictGroup.authorHint)
);

const missingAuthorGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "kb3", source: "kindle", sourceTitle: "Feeling Great", sourceAuthor: "", isUnknownMeta: false }],
  books: [{ bookKey: "fg", name: "Feeling Great", author: ["David Burns"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "作者元数据缺失但书名唯一命中：自动匹配现有书，仅轻量提示不阻塞",
  missingAuthorGroup.action === "existing"
    && missingAuthorGroup.matchOrigin === "unique"
    && missingAuthorGroup.targetBookKey === "fg"
    && countPendingBooks([missingAuthorGroup]) === 0
    && missingAuthorGroup.authorHint === "来源作者：未提供 ｜ 书架作者：David Burns"
);
const translatedAuthorGroup = buildImportBookGroups({
  source: "apple",
  rawBooks: [{ sourceBookId: "kb-translated", source: "apple", sourceTitle: "Feeling Great", sourceAuthor: "大卫·伯恩斯（David D. Burns）", isUnknownMeta: false }],
  books: [{ bookKey: "fg", name: "Feeling Great", author: ["David Burns"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "作者带英文括号/译名差异仍按唯一书名自动匹配（不强制人工确认）",
  translatedAuthorGroup.action === "existing"
    && translatedAuthorGroup.matchOrigin === "unique"
    && translatedAuthorGroup.targetBookKey === "fg"
    && countPendingBooks([translatedAuthorGroup]) === 0
    && Boolean(translatedAuthorGroup.authorHint)
);
check(
  "轻量作者对比提示格式：来源作者 ｜ 书架作者；一致时不提示",
  buildAuthorHintFor("Donella H. Meadows", ["德内拉·梅多斯"]) === "来源作者：Donella H. Meadows ｜ 书架作者：德内拉·梅多斯"
    && buildAuthorHintFor("[美] 埃里克·乔根森", ["埃里克·乔根森"]) === undefined
);
const weakTitlePairs = [
  ["人生", "人生海海"],
  ["活着", "活着为了讲述"],
  ["三体（第一部）", "三体（第二部）"],
  ["三体：黑暗森林", "三体：死神永生"],
  ["甲书——成长", "乙书——成长"],
  ["三体（1）", "三体（2）"],
  ["三体（黑暗森林）", "三体（死神永生）"],
  ["三体（第十一部）", "三体（第101部）"],
  ["长篇连载（第一〇一卷）", "长篇连载（第一卷）"],
  ["长篇连载（第一部）", "长篇连载（第一卷）"],
  ["长篇连载（第十一册）", "长篇连载（第11集）"],
  ["长篇连载（1百卷）", "长篇连载（第100卷）"],
  ["长篇连载（第一亿卷）", "长篇连载（第100000000卷）"]
];
for (const [index, [sourceTitle, shelfTitle]] of weakTitlePairs.entries()) {
  check(`弱书名匹配反例 ${index + 1}：${sourceTitle} ↔ ${shelfTitle} 匹配强度降级`, matchTitleStrength(sourceTitle, shelfTitle) === 1);
  const weakGroup = buildImportBookGroups({
    source: "kindle",
    rawBooks: [{ sourceBookId: `weak-${index}`, source: "kindle", sourceTitle, sourceAuthor: "张译", isUnknownMeta: false }],
    books: [{ bookKey: `wrong-${index}`, name: shelfTitle, author: ["余华"] }],
    ledger: emptyLedger,
    defaultStatus: "在读"
  })[0];
  check(
    `弱书名匹配反例 ${index + 1}：${sourceTitle} → ${shelfTitle} 进入待确认不自动归属`,
    weakGroup.action === "pending"
      && weakGroup.matchOrigin === "conflict"
      && weakGroup.targetBookKey === ""
      && weakGroup.candidates.length === 1
      && countPendingBooks([weakGroup]) === 1
  );
}
check(
  "中文卷号按数值解析：第十一部与第11部视为同卷强等价，第101部不误配",
  matchTitleStrength("三体（第十一部）", "三体（第11部）") === 2
    && matchTitleStrength("三体（第十一部）", "三体（第101部）") === 1
);
check(
  "中文逐位卷号按位转换：第一〇一卷=第101卷，与第一卷不等价，第十一卷=第11卷",
  matchTitleStrength("长篇连载（第一〇一卷）", "长篇连载（第101卷）") === 2
    && matchTitleStrength("长篇连载（第一〇一卷）", "长篇连载（第一卷）") === 1
    && matchTitleStrength("长篇连载（第十一卷）", "长篇连载（第11卷）") === 2
    && matchTitleStrength("长篇连载（第一百零一卷）", "长篇连载（第101卷）") === 2
);
const volumeCorrectGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{
    sourceBookId: "vol-101-source",
    source: "kindle",
    sourceTitle: "长篇连载（第一〇一卷）",
    sourceAuthor: "张译",
    isUnknownMeta: false
  }],
  books: [{ bookKey: "VOL101KEY", name: "长篇连载（第101卷）", author: ["余华"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
const volumeWrongGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{
    sourceBookId: "vol-101-source",
    source: "kindle",
    sourceTitle: "长篇连载（第一〇一卷）",
    sourceAuthor: "张译",
    isUnknownMeta: false
  }],
  books: [{ bookKey: "VOL1KEY", name: "长篇连载（第一卷）", author: ["余华"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
const standardUnitVolumes: Array<[string, string]> = [
  ["十", "10"],
  ["十一", "11"],
  ["二十", "20"],
  ["一百零一", "101"],
  ["一百一十", "110"],
  ["一百一十一", "111"],
  ["一千零一", "1001"],
  ["一千二百", "1200"],
  ["一零一", "101"],
  ["一〇一", "101"]
];
check(
  "结构明确的中文卷号（含逐位数字）按数值等价匹配",
  standardUnitVolumes.every(([cn, num]) => matchTitleStrength(`长篇连载（第${cn}卷）`, `长篇连载（第${num}卷）`) === 2)
);
check(
  "不同分卷单位（部/卷、册/集）保留单位层级，不自动强等价",
  matchTitleStrength("长篇连载（第一部）", "长篇连载（第一卷）") === 1
    && matchTitleStrength("长篇连载（第十一册）", "长篇连载（第11集）") === 1
    && matchTitleStrength("长篇连载（第十一部）", "长篇连载（第11部）") === 2
    && matchTitleStrength("长篇连载（第一部）", "长篇连载（第二部）") === 1
);
const mixedAmbiguousPairs: Array<[string, string]> = [
  ["长篇连载（1百卷）", "长篇连载（1百卷）"],
  ["长篇连载（第一亿卷）", "长篇连载（第一亿卷）"],
  ["长篇连载（1百卷）", "长篇连载（第一亿卷）"],
  ["长篇连载（第一亿卷）", "长篇连载（1百卷）"],
  ["长篇连载（1百卷）", "长篇连载"],
  ["长篇连载", "长篇连载（1百卷）"],
  ["长篇连载（第一亿卷）", "长篇连载"],
  ["长篇连载", "长篇连载（第一亿卷）"],
  ["长篇连载（第一兆卷）", "长篇连载（第一兆卷）"]
];
check(
  "疑似卷号混写/未支持单位（1百卷、第一亿卷等）同串/反向/书架侧/无卷号均降级不自动匹配",
  mixedAmbiguousPairs.every(([sourceTitle, shelfTitle]) => matchTitleStrength(sourceTitle, shelfTitle) === 1)
);
const mixedSourceGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{
    sourceBookId: "mixed-volume-source",
    source: "kindle",
    sourceTitle: "长篇连载（1百卷）",
    sourceAuthor: "张译",
    isUnknownMeta: false
  }],
  books: [{ bookKey: "MIXEDKEY", name: "长篇连载（1百卷）", author: ["余华"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
const shelfAmbiguousGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{
    sourceBookId: "plain-volume-source",
    source: "kindle",
    sourceTitle: "长篇连载",
    sourceAuthor: "张译",
    isUnknownMeta: false
  }],
  books: [{ bookKey: "AMBIGUOUSKEY", name: "长篇连载（第一亿卷）", author: ["余华"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
const directionRangeWeakPairs: Array<[string, string]> = [
  ["长篇连载（卷上）", "长篇连载"],
  ["长篇连载（卷中）", "长篇连载"],
  ["长篇连载（卷下）", "长篇连载"],
  ["长篇连载（册上）", "长篇连载"],
  ["长篇连载（1-2）", "长篇连载"],
  ["长篇连载（上中下）", "长篇连载"],
  ["长篇连载（上、中、下）", "长篇连载"],
  ["长篇连载（1~2）", "长篇连载"],
  ["长篇连载（一-二）", "长篇连载"],
  ["长篇连载（一至二）", "长篇连载"],
  ["长篇连载（1-2）", "长篇连载（1-2）"],
  ["长篇连载（上中下）", "长篇连载（上中下）"],
  ["长篇连载（卷上）", "长篇连载（卷中）"],
  ["长篇连载", "长篇连载（卷上）"],
  ["长篇连载", "长篇连载（1-2）"],
  ["长篇连载", "长篇连载（上中下）"]
];
check(
  "卷上/卷中/卷下/册上与套装范围表达（上中下、1-2 等）对无卷号/同串均不自动强匹配",
  directionRangeWeakPairs.every(([sourceTitle, shelfTitle]) => matchTitleStrength(sourceTitle, shelfTitle) === 1)
);
check(
  "方向卷次与既有上卷/上册写法一致（卷上=上卷、册上=上册）",
  matchTitleStrength("长篇连载（卷上）", "长篇连载（上卷）") === 2
    && matchTitleStrength("长篇连载（册上）", "长篇连载（上册）") === 2
    && matchTitleStrength("长篇连载（卷上）", "长篇连载（卷中）") === 1
);
const directionRangePreviewGroups = ["卷上", "卷中", "卷下", "册上", "1-2", "上中下"].map((form, index) =>
  buildImportBookGroups({
    source: "kindle",
    rawBooks: [{
      sourceBookId: `direction-range-${index}`,
      source: "kindle",
      sourceTitle: `长篇连载（${form}）`,
      sourceAuthor: "张译",
      isUnknownMeta: false
    }],
    books: [{ bookKey: "PLAINVOLKEY", name: "长篇连载", author: ["余华"] }],
    ledger: emptyLedger,
    defaultStatus: "在读"
  })[0]
);
check(
  "方向/范围卷次对无卷号同主标题书预览：全部待确认且不绑定无卷号书",
  directionRangePreviewGroups.every((group) =>
    group.action === "pending"
      && group.targetBookKey === ""
      && group.candidates.length === 1
      && countPendingBooks([group]) === 1
  )
);
const ordinaryBracketPositivePairs: Array<[string, string]> = [
  ["认知觉醒（2024年修订版）", "认知觉醒"],
  ["纳瓦尔宝典（第2版）", "纳瓦尔宝典"],
  ["纳瓦尔宝典（十周年纪念版）", "纳瓦尔宝典"],
  ["纳瓦尔宝典（豆瓣年度十大好书）", "纳瓦尔宝典"],
  ["纳瓦尔宝典", "纳瓦尔宝典（十周年纪念版）"],
  ["认知觉醒（套装共2册）", "认知觉醒"],
  ["纳瓦尔宝典（修订版）", "纳瓦尔宝典"],
  ["认知觉醒（套装）", "认知觉醒"]
];
check(
  "普通非卷号括号后缀（年份/版次/周年/榜单/套装/修订版）正反向均保持强匹配 2",
  ordinaryBracketPositivePairs.every(([sourceTitle, shelfTitle]) => matchTitleStrength(sourceTitle, shelfTitle) === 2)
);
const ordinaryPreviewGroups = ordinaryBracketPositivePairs.map(([sourceTitle, shelfTitle], index) =>
  buildImportBookGroups({
    source: "kindle",
    rawBooks: [{
      sourceBookId: `ordinary-suffix-${index}`,
      source: "kindle",
      sourceTitle,
      sourceAuthor: "张译",
      isUnknownMeta: false
    }],
    books: [{ bookKey: `ORDKEY${index}`, name: shelfTitle, author: ["余华"] }],
    ledger: emptyLedger,
    defaultStatus: "在读"
  })[0]
);
check(
  "普通括号后缀预览：唯一候选自动匹配且待确认 0",
  ordinaryPreviewGroups.every((group, index) =>
    group.action === "existing"
      && group.matchOrigin === "unique"
      && group.targetBookKey === `ORDKEY${index}`
      && countPendingBooks([group]) === 0
  )
);
const ambiguousFragmentForms = [
  "1百卷",
  "第一亿卷",
  "第一兆卷",
  "一亿卷",
  "1十卷",
  "一百01卷",
  "一百一",
  "一千二",
  "十十",
  "一百百",
  "一〇十一",
  "二十百",
  "一万"
];
check(
  "上轮分卷单位冲突与全部歧义/混写/未支持单位片段继续降级拦截",
  matchTitleStrength("认知觉醒（第一部）", "认知觉醒（第一卷）") === 1
    && ambiguousFragmentForms.every((form) =>
      matchTitleStrength(`认知觉醒（${form}）`, `认知觉醒（${form}）`) === 1
        && matchTitleStrength(`认知觉醒（${form}）`, "认知觉醒") === 1
    )
    && matchTitleStrength("认知觉醒（第一卷）", "认知觉醒") === 1
    && matchTitleStrength("认知觉醒", "认知觉醒（第一卷）") === 1
);
check(
  "混写卷号与书架侧歧义卷号：唯一候选也进入待确认，不自动绑定",
  mixedSourceGroup.action === "pending"
    && mixedSourceGroup.targetBookKey === ""
    && mixedSourceGroup.candidates.length === 1
    && countPendingBooks([mixedSourceGroup]) === 1
    && shelfAmbiguousGroup.action === "pending"
    && shelfAmbiguousGroup.targetBookKey === ""
    && shelfAmbiguousGroup.candidates.length === 1
    && countPendingBooks([shelfAmbiguousGroup]) === 1
);
const ambiguousVolumeTitles = [
  ["第一百一卷", "第101卷"],
  ["第一千二卷", "第1002卷"],
  ["第十十卷", "第20卷"],
  ["第一百百卷", "第200卷"],
  ["第一〇十一卷", "第11卷"]
];
check(
  "歧义/异常中文单位卷号不用于强等价，即使同串也降级待确认",
  ambiguousVolumeTitles.every(([sourceVol, shelfVol]) => matchTitleStrength(`长篇连载（${sourceVol}）`, `长篇连载（${shelfVol}）`) === 1)
    && matchTitleStrength("长篇连载（第一百一卷）", "长篇连载（第一百一卷）") === 1
);
check(
  "卷号匹配正反例：第一〇一卷自动匹配第101卷，不误配第一卷",
  volumeCorrectGroup.action === "existing"
    && volumeCorrectGroup.matchOrigin === "unique"
    && volumeCorrectGroup.targetBookKey === "VOL101KEY"
    && countPendingBooks([volumeCorrectGroup]) === 0
    && volumeWrongGroup.action === "pending"
    && volumeWrongGroup.matchOrigin === "conflict"
    && volumeWrongGroup.targetBookKey === ""
    && countPendingBooks([volumeWrongGroup]) === 1
);
const strongSubtitleGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "strong-subtitle", source: "kindle", sourceTitle: "纳瓦尔宝典：财富与幸福指南", sourceAuthor: "张译", isUnknownMeta: false }],
  books: [{ bookKey: "naval-strong", name: "纳瓦尔宝典", author: ["余华"] }],
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "纳瓦尔宝典正例：单侧明确副标题强等价且作者不一致仍自动匹配",
  matchTitleStrength("纳瓦尔宝典：财富与幸福指南", "纳瓦尔宝典") === 2
    && strongSubtitleGroup.action === "existing"
    && strongSubtitleGroup.matchOrigin === "unique"
    && strongSubtitleGroup.targetBookKey === "naval-strong"
    && countPendingBooks([strongSubtitleGroup]) === 0
);

const unmatchedGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "kb4", source: "kindle", sourceTitle: "不存在的书", sourceAuthor: "某作者", isUnknownMeta: false }],
  books: navalBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "未命中且书名/作者可识别：显式列入将新建书籍（待确认 0，非静默新建）",
  unmatchedGroup.action === "new"
    && unmatchedGroup.matchOrigin === "unmatched"
    && unmatchedGroup.targetBookKey === ""
    && countPendingBooks([unmatchedGroup]) === 0
    && unmatchedGroup.newBookDraft.name === "不存在的书"
    && unmatchedGroup.newBookDraft.author === "某作者"
    && unmatchedGroup.newBookDraft.source === "Kindle"
);
const unmatchedGroups = buildImportBookGroups({
  source: "kindle",
  rawBooks: [
    { sourceBookId: "kb5", source: "kindle", sourceTitle: "未命中甲", sourceAuthor: "甲", isUnknownMeta: false },
    { sourceBookId: "kb6", source: "kindle", sourceTitle: "未命中乙", sourceAuthor: "乙", isUnknownMeta: false }
  ],
  books: navalBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
});
check(
  "未命中书目全部进入将新建清单且不产生待确认阻塞",
  unmatchedGroups.length === 2
    && unmatchedGroups.every((group) => group.action === "new" && group.matchOrigin === "unmatched")
    && countPendingBooks(unmatchedGroups) === 0
);
check(
  "未命中将新建书目默认不勾选记住跳过",
  unmatchedGroup.rememberSkip === false
    && unmatchedGroups.every((group) => group.rememberSkip === false)
);

// 新分步门禁与排序：Step 3 书目匹配 → Step 4 数据预览与确认
const makeDisplayGroup = (id: string, patch: Partial<ImportBookGroup>): ImportBookGroup => ({
  source: "kindle",
  sourceBookId: id,
  sourceTitle: id,
  sourceAuthor: "作者",
  isUnknownMeta: false,
  matchOrigin: "unique",
  candidates: [],
  action: "existing",
  targetBookKey: `BOOK-${id}`,
  rememberSkip: false,
  newBookDraft: { name: id, author: "作者", source: "Kindle", status: "在读" },
  ...patch
});
const rememberedSkipDisplay = makeDisplayGroup("s-remembered", { matchOrigin: "remembered-skip", action: "skip", targetBookKey: "", sourceTitle: "跳过书" });
const newDisplay1 = makeDisplayGroup("n-1", { matchOrigin: "unmatched", action: "new", targetBookKey: "", sourceTitle: "新书一" });
const newDisplay2 = makeDisplayGroup("n-2", { matchOrigin: "unmatched", action: "new", targetBookKey: "", sourceTitle: "新书二" });
const matchedDisplay2 = makeDisplayGroup("m-2", { matchOrigin: "ledger", targetBookKey: "BOOK-m-2", sourceTitle: "匹配二" });
const matchedDisplay1 = makeDisplayGroup("m-1", { targetBookKey: "BOOK-m-1", sourceTitle: "匹配一" });
const unknownDisplay = makeDisplayGroup("u-1", { isUnknownMeta: true, matchOrigin: "unknown", action: "pending", targetBookKey: "", sourceTitle: "缺书名" });
const shuffledDisplayGroups = [rememberedSkipDisplay, newDisplay1, matchedDisplay2, unknownDisplay, newDisplay2, matchedDisplay1];
const sortedDisplayGroups = sortImportBookGroupsForDisplay(shuffledDisplayGroups);
eq(
  "Step 4 书目展示分组：匹配现有书→新建→跳过/未导入，同组无计数时稳定",
  sortedDisplayGroups.map((group) => group.sourceBookId),
  ["m-2", "m-1", "n-1", "n-2", "s-remembered", "u-1"]
);
eq(
  "同组内排序：按新增条数降序再按来源书名",
  sortImportBookGroupsForDisplay(
    [matchedDisplay1, matchedDisplay2, newDisplay1, newDisplay2],
    { "m-1": 1, "m-2": 2, "n-1": 2, "n-2": 1 }
  ).map((group) => group.sourceBookId),
  ["m-2", "m-1", "n-1", "n-2"]
);
check(
  "展示分组映射：matched / new / skipped",
  importBookDisplayBucket(matchedDisplay1) === "matched"
    && importBookDisplayBucket(newDisplay1) === "new"
    && importBookDisplayBucket(rememberedSkipDisplay) === "skipped"
    && importBookDisplayBucket(unknownDisplay) === "skipped"
);
const previewDisplayClassified: ClassifiedImportItem[] = [
  { item: makeParsedItem("p-n1a", "q-n1a", "新书一", "n-1", "2021-12-19-21-14-05"), group: newDisplay1, bucket: "new", label: "将新建摘抄卡片" },
  { item: makeParsedItem("p-n1b", "q-n1b", "新书一", "n-1", "2021-12-19-21-14-06"), group: newDisplay1, bucket: "new", label: "将新建摘抄卡片" },
  { item: makeParsedItem("p-n2", "q-n2", "新书二", "n-2", "2021-12-19-21-14-07"), group: newDisplay2, bucket: "new", label: "将新建摘抄卡片" },
  { item: makeParsedItem("p-m2a", "q-m2a", "匹配二", "m-2", "2021-12-19-21-14-08"), group: matchedDisplay2, bucket: "new", label: "将新建摘抄卡片" },
  { item: makeParsedItem("p-m2b", "q-m2b", "匹配二", "m-2", "2021-12-19-21-14-09"), group: matchedDisplay2, bucket: "new", label: "将新建摘抄卡片" },
  { item: makeParsedItem("p-m1", "q-m1", "匹配一", "m-1", "2021-12-19-21-14-10"), group: matchedDisplay1, bucket: "new", label: "将新建摘抄卡片" },
  { item: makeParsedItem("p-skip", "q-skip", "跳过书", "s-remembered", "2021-12-19-21-14-11"), group: rememberedSkipDisplay, bucket: "skipped", label: "已跳过" }
];
const previewDisplaySections = buildPreviewBookSections(shuffledDisplayGroups, previewDisplayClassified);
eq(
  "Step 4 数据预览按书分组：匹配现有书在前→新建书籍在后，组内按条数/书名稳定",
  previewDisplaySections.map((section) => `${section.bucket}:${section.group.sourceBookId}`),
  ["matched:m-2", "matched:m-1", "new:n-1", "new:n-2"]
);
check(
  "Step 4 每本书标注匹配/新建并保留各自新增条目与跳过数",
  previewDisplaySections[0].label === "匹配现有书"
    && previewDisplaySections[2].label === "将新建书籍"
    && previewDisplaySections[0].items.length === 2
    && previewDisplaySections[0].nonNewCount === 0
    && previewDisplaySections[2].items[0].item.sourceId === "p-n1a"
);
eq(
  "Step 4 默认展开：仅第 1 本匹配书 + 第 1 本新建书",
  defaultExpandedPreviewBookIds(previewDisplaySections),
  ["m-2", "n-1"]
);
const displayBuckets = buildMatchingBookBuckets(shuffledDisplayGroups, previewDisplayClassified);
check(
  "Step 3 书目分区：需要确认→将新建→已匹配→已跳过，同组排序稳定",
  displayBuckets.pending.map((group) => group.sourceBookId).join(",") === "u-1"
    && displayBuckets.newBooks.map((group) => group.sourceBookId).join(",") === "n-1,n-2"
    && displayBuckets.matched.map((group) => group.sourceBookId).join(",") === "m-2,m-1"
    && displayBuckets.skipped.map((group) => group.sourceBookId).join(",") === "s-remembered"
);
const validationBooks = [{ bookKey: "A", name: "同名书", author: ["作者甲"] }];
const newBookBase = makeDisplayGroup("new-validation", {
  matchOrigin: "unmatched",
  action: "new",
  targetBookKey: "",
  sourceTitle: "同名书",
  newBookDraft: { name: "同名书", author: "作者", source: "Kindle", status: "在读" }
});
check(
  "新书书名校验：空书名 / Unknown / 同名冲突前置给出原因，改名后通过",
  newBookNameError({ ...newBookBase, newBookDraft: { ...newBookBase.newBookDraft, name: "" } }, [])?.includes("不能为空") === true
    && newBookNameError({ ...newBookBase, newBookDraft: { ...newBookBase.newBookDraft, name: "Unknown" } }, [])?.includes("Unknown") === true
    && forbiddenNewBookNameReason("未知")?.includes("Unknown") === true
    && newBookNameError(newBookBase, validationBooks)?.includes("同名") === true
    && newBookNameError({ ...newBookBase, newBookDraft: { ...newBookBase.newBookDraft, name: "新版本" } }, validationBooks) === null
);
check(
  "新书校验失败计入待确认并禁止下一步；空书名仍保留将新建分区编辑入口",
  countPendingBooks([newBookBase], validationBooks) === 1
    && countPendingBooks([{ ...newBookBase, newBookDraft: { ...newBookBase.newBookDraft, name: "新版本" } }], validationBooks) === 0
    && buildMatchingBookBuckets([{ ...newBookBase, newBookDraft: { ...newBookBase.newBookDraft, name: "" } }], [], []).newBooks.length === 1
    && !evaluateMatchingNextGate({ groups: [newBookBase], summaryPendingBooks: 1, books: validationBooks }).allowed
);
const duplicateAuthorCandidates = presentCandidateButtons([
  { bookKey: "distract-a", name: "分心", author: ["作者甲"], path: "Books/《分心》.md" },
  { bookKey: "distract-b", name: "分心", author: ["作者乙"], path: "Books/《分心》-1.md" }
]);
check(
  "同名不同作者候选按钮显示作者并同步可访问名称",
  duplicateAuthorCandidates.selectOptions.length === 2
    && duplicateAuthorCandidates.chips[0].label.includes("作者甲")
    && duplicateAuthorCandidates.chips[1].label.includes("作者乙")
    && duplicateAuthorCandidates.chips[0].label !== duplicateAuthorCandidates.chips[1].label
    && duplicateAuthorCandidates.chips[0].ariaLabel.includes("作者甲")
    && duplicateAuthorCandidates.chips[1].title.includes("作者乙")
);
const duplicateVersionCandidates = presentCandidateButtons([
  { bookKey: "ver-0", name: "分心", author: ["作者甲"], path: "Books/分心/第0版.md" },
  { bookKey: "ver-1", name: "分心", author: ["作者甲"], path: "Books/分心/第1版.md" }
]);
check(
  "同名同作者不同版本候选附加路径/版本信息且可访问名称不同",
  duplicateVersionCandidates.chips[0].label.includes("第0版")
    && duplicateVersionCandidates.chips[1].label.includes("第1版")
    && duplicateVersionCandidates.chips[0].ariaLabel !== duplicateVersionCandidates.chips[1].ariaLabel
    && duplicateVersionCandidates.chips[0].title !== duplicateVersionCandidates.chips[1].title
);
const manySameNameCandidates = Array.from({ length: 8 }, (_, index) => ({
  bookKey: `many-${index}`,
  name: "分心",
  author: ["作者甲"],
  path: `Books/分心/第${index}版.md`
}));
const cappedCandidates = presentCandidateButtons(manySameNameCandidates);
check(
  "候选快捷按钮限制数量、保留全量下拉选项供溢出场景收敛",
  cappedCandidates.chips.length === 3
    && cappedCandidates.hiddenCount === 5
    && cappedCandidates.selectOptions.length === 8
);
const crossGroupSharedCandidates = presentCandidateButtons(
  [{ bookKey: "book-0", name: "分心", author: ["作者0"], path: "Books/0.md" }],
  [
    { bookKey: "book-0", name: "分心", author: ["作者0"], path: "Books/0.md" },
    { bookKey: "book-1", name: "分心", author: ["作者0"], path: "Books/1.md" }
  ]
);
check(
  "推荐候选与其他书架选项共用消歧逻辑（同作者不同路径可区分且 aria/title 同步）",
  crossGroupSharedCandidates.selectOptions.length === 2
    && crossGroupSharedCandidates.chips.length === 1
    && crossGroupSharedCandidates.chips[0].label.includes("Books/0.md")
    && crossGroupSharedCandidates.selectOptions[0].label.includes("0.md")
    && crossGroupSharedCandidates.selectOptions[1].label.includes("1.md")
    && crossGroupSharedCandidates.selectOptions[0].label !== crossGroupSharedCandidates.selectOptions[1].label
    && crossGroupSharedCandidates.selectOptions[0].ariaLabel !== crossGroupSharedCandidates.selectOptions[1].ariaLabel
    && crossGroupSharedCandidates.selectOptions[0].title !== crossGroupSharedCandidates.selectOptions[1].title
);
const newBatchA = makeDisplayGroup("batch-a", {
  matchOrigin: "unmatched",
  action: "new",
  targetBookKey: "",
  sourceTitle: "双生",
  sourceAuthor: "张译",
  newBookDraft: { name: "双生", author: "张译", source: "Kindle", status: "在读" }
});
const newBatchB = makeDisplayGroup("batch-b", {
  matchOrigin: "unmatched",
  action: "new",
  targetBookKey: "",
  sourceTitle: "双生",
  sourceAuthor: "李明",
  newBookDraft: { name: "双生", author: "李明", source: "Kindle", status: "在读" }
});
check(
  "同批新建书名冲突：两本均前置标出并计入待确认，改名后解除",
  newBookNameError(newBatchA, [], [newBatchA, newBatchB])?.includes("另一本新书") === true
    && newBookNameError(newBatchB, [], [newBatchA, newBatchB])?.includes("另一本新书") === true
    && countPendingBooks([newBatchA, newBatchB], []) === 2
    && !evaluateMatchingNextGate({ groups: [newBatchA, newBatchB], summaryPendingBooks: 2, books: [] }).allowed
    && newBookNameError({ ...newBatchB, newBookDraft: { ...newBatchB.newBookDraft, name: "双生 李明" } }, [], [newBatchA, { ...newBatchB, newBookDraft: { ...newBatchB.newBookDraft, name: "双生 李明" } }]) === null
);
const staleCreated = { ...newBatchA, createdBookKey: "CREATED-KEY", createdBookName: "旧已建书名" };
check(
  "已建书记录仅当前决定一致时可复用，改名/改选即失效",
  canReuseCreatedBook({ ...newBatchA, createdBookKey: "CREATED-KEY", createdBookName: "双生" }) === true
    && canReuseCreatedBook(staleCreated) === false
    && canReuseCreatedBook({ ...newBatchA, action: "existing", createdBookKey: "CREATED-KEY", createdBookName: "双生" }) === false
);
const importCss = readFileSync("styles.css", "utf8");
check(
  "候选控件可收缩换行且下拉/按钮限宽，避免宽分窄屏横向溢出",
  /\.zz-imp-brow-controls\s*\{[^}]*flex-wrap:\s*wrap[^}]*max-width:\s*100%[^}]*min-width:\s*0/s.test(importCss)
    && /\.zz-imp-brow-main\s*\{[^}]*flex-wrap:\s*wrap/s.test(importCss)
    && /\.zz-imp-compact-select\s*\{[^}]*max-width:\s*100%[^}]*min-width:\s*120px/s.test(importCss)
    && /\.zz-imp-cand-chip\s*\{[^}]*max-width:\s*100%/s.test(importCss)
);
const pendingMatchingGate = evaluateMatchingNextGate({ groups: [multiGroup, unknownDisplay], summaryPendingBooks: 2 });
check(
  "Step 3→Step 4 门禁：有待确认书目时禁用并提示剩余数量",
  !pendingMatchingGate.allowed
    && pendingMatchingGate.label === "下一步：数据预览与确认"
    && pendingMatchingGate.reason === "还有 2 本书需要确认"
);
const readyMatchingGate = evaluateMatchingNextGate({ groups: [navalGroup, unmatchedGroup], summaryPendingBooks: 0 });
check(
  "Step 3→Step 4 门禁：待确认归零后允许进入数据预览",
  readyMatchingGate.allowed
    && readyMatchingGate.pendingBooks === 0
    && readyMatchingGate.label === "下一步：数据预览与确认"
);
const errorMatchingGate = evaluateMatchingNextGate({ groups: [navalGroup], summaryPendingBooks: 0, previewError: "预览失败" });
check("Step 3→Step 4 门禁：预览错误阻断", !errorMatchingGate.allowed && errorMatchingGate.reason === "预览失败");
const staleTargetGroup = { ...matchedDisplay1, targetBookKey: "DELETED-KEY" };
const missingTargetMatchingGate = evaluateMatchingNextGate({
  groups: [staleTargetGroup],
  summaryPendingBooks: 0,
  books: [{ bookKey: "BOOK-m-2", name: "匹配二", author: [] }]
});
check(
  "Step 3→Step 4 门禁：目标 book key 不在最新书架快照时阻断",
  !missingTargetMatchingGate.allowed
    && missingTargetMatchingGate.reason?.includes("目标书籍已不存在") === true
);
const missingTargetConfirmGate = evaluateImportConfirmation({
  summary: { newCount: 1, importedCount: 0, ignoredCount: 0, skippedCount: 0, pendingBooks: 0, newBooksCount: 0 },
  classified: [{ item: makeParsedItem("stale-target", "stale quote", "书", staleTargetGroup.sourceBookId, "2021-12-19-21-14-05"), group: staleTargetGroup, bucket: "new", label: "将新建摘抄卡片" }],
  groups: [staleTargetGroup],
  ledger: emptyImportState(),
  books: [{ bookKey: "BOOK-m-2", name: "匹配二", author: [] }]
});
check(
  "确认门禁：目标 book key 已不存在时阻断且不得 allowed",
  !missingTargetConfirmGate.allowed
    && missingTargetConfirmGate.action === "blocked"
    && missingTargetConfirmGate.reason?.includes("目标书籍已不存在") === true
);
const perBookSortFixture = [
  { sourceBookId: "s", title: "跳过", bookKey: "", isNewBook: false, isSkippedBook: true, created: 0, skippedImported: 0, skippedIgnored: 0, skippedInvalid: 1, failed: 0 },
  { sourceBookId: "n1", title: "新书一", bookKey: "", isNewBook: true, isSkippedBook: false, created: 1, skippedImported: 0, skippedIgnored: 0, skippedInvalid: 0, failed: 0 },
  { sourceBookId: "m1", title: "匹配一", bookKey: "K1", isNewBook: false, isSkippedBook: false, created: 1, skippedImported: 0, skippedIgnored: 0, skippedInvalid: 0, failed: 0 },
  { sourceBookId: "n2", title: "新书二", bookKey: "", isNewBook: true, isSkippedBook: false, created: 1, skippedImported: 0, skippedIgnored: 0, skippedInvalid: 0, failed: 0 },
  { sourceBookId: "m2", title: "匹配二", bookKey: "K2", isNewBook: false, isSkippedBook: false, created: 1, skippedImported: 0, skippedIgnored: 0, skippedInvalid: 0, failed: 0 }
];
eq(
  "Step 5 分书目结果排序：匹配现有书→新建书籍→跳过且组内稳定",
  sortPerBookResultsForDisplay(perBookSortFixture).map((row) => row.sourceBookId),
  ["m1", "m2", "n1", "n2", "s"]
);

const mappedLedger: ImportState = {
  ...emptyImportState(),
  bookMappings: [
    {
      source: "kindle",
      sourceBookId: "kb-mapped",
      sourceTitle: "分心",
      sourceAuthor: "爱德华·哈洛韦尔",
      bookKey: "k2",
      updatedAt: "2026-12-20T00:00:00.000Z"
    }
  ]
};
const mappedGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "kb-mapped", source: "kindle", sourceTitle: "分心", sourceAuthor: "爱德华·哈洛韦尔", isUnknownMeta: false }],
  books: multiBooks,
  ledger: mappedLedger,
  defaultStatus: "在读"
})[0];
check("账本映射优先于多候选", mappedGroup.action === "existing" && mappedGroup.matchOrigin === "ledger" && mappedGroup.targetBookKey === "k2");

const remembered = rememberSkippedBook(emptyLedger, {
  source: "kindle",
  sourceBookId: "kb-skip",
  sourceTitle: "跳过书",
  sourceAuthor: "作者",
  createdAt: "2026-12-20T00:00:00.000Z"
});
const skipGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "kb-skip", source: "kindle", sourceTitle: "跳过书", sourceAuthor: "作者", isUnknownMeta: false }],
  books: navalBooks,
  ledger: remembered,
  defaultStatus: "在读"
})[0];
check("记住跳过的书目下次默认跳过且勾选保持", skipGroup.action === "skip" && skipGroup.matchOrigin === "remembered-skip" && skipGroup.rememberSkip === true);

const unknownGroup = buildImportBookGroups({
  source: "kindle",
  rawBooks: [{ sourceBookId: "kindle:unknown", source: "kindle", sourceTitle: "（未识别书名 / 元数据缺失）", sourceAuthor: "", isUnknownMeta: true }],
  books: navalBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "元数据缺失进入需要确认并禁止建 Unknown（可确认跳过）",
  unknownGroup.action === "pending"
    && unknownGroup.matchOrigin === "unknown"
    && unknownGroup.isUnknownMeta === true
    && unknownGroup.newBookDraft.name === ""
    && countPendingBooks([unknownGroup]) === 1
    && unknownGroup.rememberSkip === false
);
check(
  "元数据缺失确认跳过后不再阻塞且归入已跳过",
  countPendingBooks([{ ...unknownGroup, action: "skip" }]) === 0
    && importBookDisplayBucket({ ...unknownGroup, action: "skip" }) === "skipped"
);

const orphanGroup = buildImportBookGroups({
  source: "apple",
  rawBooks: [{ sourceBookId: "apple:asset:ORPHAN", source: "apple", sourceTitle: "（未匹配书目 · ORPHAN）", sourceAuthor: "", isUnknownMeta: true, isOrphan: true, assetId: "ORPHAN" }],
  books: navalBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
})[0];
check(
  "孤儿标注列入未匹配并进入需要确认，不建 Unknown 书",
  orphanGroup.action === "pending"
    && orphanGroup.matchOrigin === "orphan"
    && orphanGroup.isOrphan === true
    && countPendingBooks([orphanGroup]) === 1
);

const candidates = findBookCandidates("纳瓦尔宝典：财富与幸福指南", navalBooks);
check("findBookCandidates 返回唯一候选", candidates.candidates.length === 1 && candidates.candidates[0].bookKey === "naval-key");

check("导入视图不占用四个主 Tab（activeTopTab 返回 null）", activeTopTab("import", "excerpts") === null);

/* =====================================================================
   3. Kindle 解析
   ===================================================================== */
console.log("Kindle 解析：编码 / 多笔记 / 重叠合并 / 跳过 / 日期 / ID");
const NOW = new Date(2026, 11, 24, 10, 30, 0);
const kindleText = [
  "测试之书 (测试作者)",
  "- 您在位置 #100-110的标注 | 添加于 2021年12月19日星期日 下午9:14:05",
  "这是一段用于测试多笔记合并的原始高亮句子，内容足够长。",
  "",
  "==========",
  "测试之书 (测试作者)",
  "- 您在位置 #100-110的笔记 | 添加于 2021年12月19日星期日 下午9:20:05",
  "第一条笔记：先做记录。",
  "",
  "==========",
  "测试之书 (测试作者)",
  "- 您在位置 #100-110的笔记 | 添加于 2021年12月19日星期日 下午9:25:05",
  "第二条笔记：补充说明也要全部保留。",
  "",
  "==========",
  "测试之书 (测试作者)",
  "- 您在位置 #105-120的标注 | 添加于 2021年12月20日 上午8:00:00",
  "这是一段用于测试多笔记合并的原始高亮句子，内容足够长，并且包含后续补充的完整文本。",
  "",
  "==========",
  "测试之书 (测试作者)",
  "- 您在第 30 页（位置 #200-210）的标注 | 添加于 2021年12月20日 上午9:00:00",
  "第二段独立的高亮内容，用来验证阿拉伯数字页码写入 page。",
  "",
  "==========",
  "测试之书 (测试作者)",
  "- 您在位置 #150 的书签 | 添加于 2021年12月20日 上午9:10:00",
  "",
  "==========",
  "测试之书 (测试作者)",
  "- 您在位置 #180-190的标注 | 添加于 2021年12月20日 上午9:20:00",
  "<您已达到本内容的剪贴上限>",
  "",
  "==========",
  "测试之书 (测试作者)",
  "- 您在位置 #9999-9999的笔记 | 添加于 2021年12月20日 上午9:30:00",
  "没有对应高亮的孤儿笔记",
  "",
  "==========",
  "Feeling Great (David Burns)",
  "- Your Highlight on page 5 | Location 300-310 | Added on Sunday, December 19, 2021 9:14:05 PM",
  "You feel the way you think right now, and those thoughts can be tested like hypotheses.",
  "",
  "==========",
  "Feeling Great (David Burns)",
  "- Your Highlight on Location 400-400 | Added on Monday, December 20, 2021 10:00:00 AM",
  "Yes.",
  "",
  "==========",
  "Feeling Great (David Burns)",
  "- Your Highlight on Location 410-410 | Added on Monday, December 20, 2021 10:00:05 AM",
  "Yes.",
  "",
  "==========",
  "- 您在位置 #44-50的标注 | 添加于 2021年12月18日 上午8:00:00",
  "缺少标题行的残缺剪贴片段，绝不创建 Unknown 书。",
  "",
  "==========",
  "缺少元数据的残缺片段",
  "",
  "==========",
  "坏日期之书 (某作者)",
  "- 您在位置 #1-2的标注 | 添加于 无效日期",
  "无效日期回退导入日的条目。"
].join("\r\n");

const kindleResult = parseKindleClippings(kindleText, { fileName: "My Clippings.txt", now: NOW });
check("Kindle 解析成功无阻断错误", kindleResult.validationError === null);
eq("Kindle 识别 2 本正常书 + 1 本坏日期书 + 1 个未知元数据书", kindleResult.books.length, 4);
check("Kindle 条目数：测试之书 2 + 英文 3 + 未知 1 + 坏日期 1 = 7", kindleResult.items.length === 7, `got ${kindleResult.items.length}: ${kindleResult.items.map((i) => i.quote.slice(0, 12)).join(" | ")}`);

const mergedTestItem = kindleResult.items.find((item) => item.quote.includes("包含后续补充的完整文本"));
check("重叠位置高亮合并并保留更完整/更新的正文", Boolean(mergedTestItem));
check("合并后保留两条关联笔记并全部写入 insight", mergedTestItem?.insight === "第一条笔记：先做记录。\n第二条笔记：补充说明也要全部保留。", mergedTestItem?.insight);
check("合并后的条目带合并计数", mergedTestItem?.extra.mergedNoteCount === 2 && mergedTestItem?.extra.mergedOverlapCount === 1);
check("位置重叠合并只保留一条（不重复建卡）", kindleResult.items.filter((item) => item.sourceBookId === mergedTestItem?.sourceBookId && item.quote.includes("用于测试多笔记合并")).length === 1);
eq("合并后来源时间取较新的来源记录", mergedTestItem?.createdText, "2021/12/20");
eq("合并后文件时间戳本地时区", mergedTestItem?.filenameStamp, "2021-12-20-08-00-00");

const pageItem = kindleResult.items.find((item) => item.quote.includes("阿拉伯数字页码"));
check("中文页码写入 page", pageItem?.page === 30);
check("chapter 不写入（导入条目无 chapter 字段）", pageItem !== undefined && !("chapter" in pageItem));
check("Location 仅存账本 extra", pageItem?.extra.locationStart === 200 && pageItem?.extra.locationEnd === 210 && pageItem?.extra.location === "200-210");
check("Location 不上屏为 chapter", String(pageItem?.extra.locationLabel ?? "").includes("位置 #200-210"));

const englishItem = kindleResult.items.find((item) => item.quote.startsWith("You feel the way"));
eq("英文日期解析（本地时区）", englishItem?.createdText, "2021/12/19");
eq("英文日期时间戳", englishItem?.filenameStamp, "2021-12-19-21-14-05");
check("英文页码解析", englishItem?.page === 5);
check("英文别名书名/作者解析正确", kindleResult.books.some((book) => book.sourceTitle === "Feeling Great" && book.sourceAuthor === "David Burns"));

const yesItems = kindleResult.items.filter((item) => item.quote === "Yes.");
eq("极短重复句保留为两条并加位置消歧", yesItems.length, 2);
check("短句 ID 含位置后缀且不同", yesItems.length === 2 && yesItems[0].sourceId !== yesItems[1].sourceId && /@loc400/.test(yesItems[0].sourceId) && /@loc410/.test(yesItems[1].sourceId), yesItems.map((i) => i.sourceId).join(" | "));

const unknownItem = kindleResult.items.find((item) => item.quote.includes("缺少标题行"));
check("缺失标题的片段进入未知元数据（不建 Unknown）", Boolean(unknownItem) && unknownItem?.sourceBookId === "kindle:unknown");
const unknownRaw = kindleResult.books.find((book) => book.sourceBookId === "kindle:unknown");
check("未知元数据 rawBook 标记 isUnknownMeta", unknownRaw?.isUnknownMeta === true);

const fallbackItem = kindleResult.items.find((item) => item.quote.includes("无效日期回退"));
eq("非法日期回退导入日", fallbackItem?.createdText, formatSlashDateLocal(NOW));
check("非法日期标记 dateFallback", fallbackItem?.dateFallback === true);

eq("书签跳过计数", kindleResult.summary.skippedByCategory.bookmark, 1);
eq("剪贴上限截断跳过计数", kindleResult.summary.skippedByCategory["clipped-limit"], 1);
eq("孤儿笔记跳过计数", kindleResult.summary.skippedByCategory["orphan-note"], 1);
eq("异常条目（缺元数据行）跳过计数", kindleResult.summary.skippedByCategory.malformed, 1);
check("跳过记录含书签/截断/孤儿笔记/异常", ["bookmark", "clipped-limit", "orphan-note", "malformed"].every((category) => kindleResult.skippedRecords.some((record) => record.category === category)));
eq("summary.skippedCount 汇总正确", kindleResult.summary.skippedCount, 4);
eq("合并笔记总数统计", kindleResult.summary.mergedNotes, 2);
eq("重叠合并数统计", kindleResult.summary.mergedOverlaps, 1);

const kindleResultAgain = parseKindleClippings(kindleText, { fileName: "My Clippings.txt", now: NOW });
eq("重复解析稳定 ID 完全一致", kindleResult.items.map((item) => item.sourceId), kindleResultAgain.items.map((item) => item.sourceId));
check("书来源 ID 来自书名+作者归一化指纹", mergedTestItem?.sourceBookId.startsWith("kindle:book:"));
eq("kindleBookId 忽略书名号与全半角差异", kindleBookId("《测试之书》", "测试作者"), kindleBookId("测试之书", "[中] 测试作者"));
check(
  "冻结持久化 ID 基线：书本(张译) 的 Kindle 书籍 ID 与 main 基线完全一致",
  kindleBookId("书本", "张译") === "kindle:book:9d68c2cc97a66a1d"
    && kindleBookId("书本", "张译") !== kindleBookId("书本", "张")
);

const bomBytes = new TextEncoder().encode(`\uFEFF${kindleText}`);
const bomDecoded = decodeTextBytes(bomBytes);
check("UTF-8 BOM 解码容错", bomDecoded.encoding.includes("BOM") && !bomDecoded.text.startsWith("\uFEFF"));
const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(kindleText, "utf16le")]);
const utf16Decoded = decodeTextBytes(new Uint8Array(utf16le));
check("UTF-16LE BOM 解码容错", utf16Decoded.encoding.includes("UTF-16LE") && utf16Decoded.text.includes("测试之书"));
const utf16leNoBom = Buffer.from(kindleText, "utf16le");
const utf16NoBomDecoded = decodeTextBytes(new Uint8Array(utf16leNoBom));
check("UTF-16LE 无 BOM 启发式容错", utf16NoBomDecoded.encoding.includes("UTF-16LE") && utf16NoBomDecoded.text.includes("Feeling Great"));
const utf16beBytes = Buffer.alloc(utf16leNoBom.length);
for (let i = 0; i < utf16leNoBom.length; i += 2) {
  utf16beBytes[i] = utf16leNoBom[i + 1];
  utf16beBytes[i + 1] = utf16leNoBom[i];
}
const utf16beBom = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16beBytes]);
const utf16beDecoded = decodeTextBytes(new Uint8Array(utf16beBom));
check("UTF-16BE BOM 解码容错", utf16beDecoded.encoding.includes("UTF-16BE") && utf16beDecoded.text.includes("测试之书"));
const bomParsed = parseKindleClippings(bomBytes, { now: NOW });
eq("BOM+CRLF 字节解析条目数一致", bomParsed.items.length, kindleResult.items.length);

const brokenResult = parseKindleClippings("这不是 Kindle 剪贴文件，也没有分隔符。", { fileName: "broken.txt", now: NOW });
check("无分隔符文件阻断并给可读错误", brokenResult.validationError !== null && brokenResult.checks.some((check) => check.status === "error"));
const htmlResult = parseKindleClippings("<html><body><span>export</span></body></html>", { now: NOW });
check("HTML 误选给出明确提示", htmlResult.validationError !== null && htmlResult.checks.some((check) => check.desc.includes("HTML")));

check("parseKindleLocation 解析中文位置区间", JSON.stringify(parseKindleLocation("- 您在位置 #2140-2148的标注")) === JSON.stringify({ start: 2140, end: 2148 }));
check("parseKindlePage 仅解析阿拉伯页码", parseKindlePage("- 您在第 142 页（位置 #1）") === 142 && parseKindlePage("- Your Highlight on page 88 | Location 1") === 88 && parseKindlePage("第 一百 页") === undefined);
const cnDate = parseKindleDate("添加于 2021年12月19日星期日 下午9:14:05", NOW);
check("parseKindleDate 中文日期", cnDate.fallbackUsed === false && cnDate.date.getHours() === 21 && cnDate.date.getMinutes() === 14);
const badDate = parseKindleDate("添加于 2021年13月40日", NOW);
check("parseKindleDate 非法日期回退", badDate.fallbackUsed === true && badDate.date.getTime() === NOW.getTime());

/* =====================================================================
   4. Apple Books 纯映射 / schema 校验
   ===================================================================== */
console.log("Apple Books：过滤 / 映射 / 稳定 ID / 时间 / 孤儿 / schema");
const validSchema = validateAppleBooksSchema({
  annotationColumns: ["Z_PK", "ZANNOTATIONTYPE", "ZANNOTATIONASSETID", "ZANNOTATIONSELECTEDTEXT", "ZANNOTATIONREPRESENTATIVETEXT", "ZANNOTATIONNOTE", "ZANNOTATIONCREATIONDATE", "ZANNOTATIONDELETED", "ZANNOTATIONUUID", "ZANNOTATIONLOCATION"],
  libraryColumns: ["ZASSETID", "ZTITLE", "ZAUTHOR", "ZCONTENTTYPE", "ZSTATE", "ZPATH"],
  hasAnnotationTable: true,
  hasLibraryTable: true
});
check("完整 schema 校验通过且无警告", validSchema.ok && validSchema.warnings.length === 0);
const missingCols = validateAppleBooksSchema({
  annotationColumns: ["Z_PK", "ZANNOTATIONTYPE"],
  libraryColumns: ["ZASSETID"],
  hasAnnotationTable: true,
  hasLibraryTable: true
});
check("缺失必需列阻断并列出缺失项", !missingCols.ok && missingCols.errors.some((message) => message.includes("ZANNOTATIONASSETID")) && missingCols.errors.some((message) => message.includes("ZTITLE")));
const missingTable = validateAppleBooksSchema({ annotationColumns: [], libraryColumns: [], hasAnnotationTable: false, hasLibraryTable: false });
check("缺失必需表阻断", !missingTable.ok && missingTable.errors.some((message) => message.includes("ZAEANNOTATION")) && missingTable.errors.some((message) => message.includes("ZBKLIBRARYASSET")));
const optionalSchema = validateAppleBooksSchema({
  annotationColumns: ["Z_PK", "ZANNOTATIONTYPE", "ZANNOTATIONASSETID", "ZANNOTATIONSELECTEDTEXT", "ZANNOTATIONREPRESENTATIVETEXT", "ZANNOTATIONNOTE", "ZANNOTATIONCREATIONDATE"],
  libraryColumns: ["ZASSETID", "ZTITLE", "ZAUTHOR"],
  hasAnnotationTable: true,
  hasLibraryTable: true
});
check("缺少 UUID/删除列等仅警告不阻断（兼容旧 schema）", optionalSchema.ok && optionalSchema.warnings.some((message) => message.includes("ZANNOTATIONUUID")));

const annotationSql = buildAppleAnnotationQuery(["Z_PK", "ZANNOTATIONTYPE", "ZANNOTATIONASSETID", "ZANNOTATIONSELECTEDTEXT", "ZANNOTATIONREPRESENTATIVETEXT", "ZANNOTATIONNOTE", "ZANNOTATIONCREATIONDATE"]);
check("Annotation SQL 固定表与别名、缺失可选列用 NULL", annotationSql.includes('FROM "ZAEANNOTATION"') && annotationSql.includes('"ZANNOTATIONSELECTEDTEXT" AS selected_text') && annotationSql.includes("NULL AS uuid"));
check(
  "真实列名 ZANNOTATIONREPRESENTATIVETEXT 校验通过且查询使用真实列",
  validSchema.ok
    && annotationSql.includes('"ZANNOTATIONREPRESENTATIVETEXT" AS representative_text')
    && !annotationSql.includes('"ZREPRESENTATIVETEXT"')
);
const legacyWrongNameSchema = validateAppleBooksSchema({
  annotationColumns: ["Z_PK", "ZANNOTATIONTYPE", "ZANNOTATIONASSETID", "ZANNOTATIONSELECTEDTEXT", "ZREPRESENTATIVETEXT", "ZANNOTATIONNOTE", "ZANNOTATIONCREATIONDATE"],
  libraryColumns: ["ZASSETID", "ZTITLE", "ZAUTHOR", "ZCONTENTTYPE", "ZSTATE", "ZPATH"],
  hasAnnotationTable: true,
  hasLibraryTable: true
});
check(
  "仅含旧错名 ZREPRESENTATIVETEXT 的 schema 仍被阻断（不只兼容旧错名）",
  !legacyWrongNameSchema.ok
    && legacyWrongNameSchema.errors.some((message) => message.includes("ZANNOTATIONREPRESENTATIVETEXT"))
);
const librarySql = buildAppleLibraryQuery(["ZASSETID", "ZTITLE", "ZAUTHOR", "ZCONTENTTYPE"]);
check("Library SQL 固定表与别名", librarySql.includes('FROM "ZBKLIBRARYASSET"') && librarySql.includes('"ZCONTENTTYPE" AS content_type') && librarySql.includes("NULL AS state"));
check("识别原库路径并拒绝", isAppleOriginalLibraryPath("/Users/me/Library/Containers/com.apple.iBooksX/Data/Documents/AEAnnotation/a.sqlite") && !isAppleOriginalLibraryPath("/tmp/copy/AEAnnotation.sqlite"));
const selectedFiles = selectAppleDbFiles(["AEAnnotation_v1.sqlite", "BKLibrary-1-x.sqlite", "notes.txt", "AEAnnotation_local.sqlite"]);
check("副本文件识别优先 _local", selectedFiles.annotation === "AEAnnotation_local.sqlite" && selectedFiles.library === "BKLibrary-1-x.sqlite");

const cocoaUtc = Date.UTC(2024, 0, 2, 3, 4, 5);
const cocoaSeconds = cocoaUtc / 1000 - 978307200;
const expectedLocal = new Date(cocoaUtc);
const parsedCocoa = parseCocoaDate(cocoaSeconds, NOW);
eq("Cocoa 2001 epoch 转本地时区", formatSlashDateLocal(parsedCocoa.date), formatSlashDateLocal(expectedLocal));
check("Cocoa 非法值回退导入日", parseCocoaDate("bad", NOW).fallbackUsed && formatSlashDateLocal(parseCocoaDate(undefined, NOW).date) === formatSlashDateLocal(NOW));

const appleLibraryRows: AppleLibraryRow[] = [
  { asset_id: "ASSET-1", title: "纳瓦尔宝典：财富与幸福指南", author: "埃里克·乔根森", content_type: 1, state: 3, path: "/x.epub" },
  { asset_id: "ASSET-PDF", title: "某 PDF", author: "作者", content_type: 3, state: 3, path: "/x.pdf" },
  { asset_id: "ASSET-CLOUD", title: "云端之书", author: "作者", content_type: 1, state: 5, path: "" },
  { asset_id: "ASSET-NOTITLE", title: "", author: "作者", content_type: 1, state: 3, path: "/y.epub" }
];
const appleAnnotationRows: AppleAnnotationRow[] = [
  { pk: 1, uuid: "U-1", type: 2, asset_id: "ASSET-1", selected_text: "第一条划线正文", representative_text: "rep", note: "Apple 笔记内容", creation_date: cocoaSeconds, deleted: 0, location: "epubcfi(/6/2!/4/2)" },
  { pk: 2, uuid: null, type: 2, asset_id: "ASSET-1", selected_text: null, representative_text: "回退代表性文本", note: "", creation_date: cocoaSeconds, deleted: null },
  { pk: 3, uuid: "U-3", type: 2, asset_id: "ASSET-1", selected_text: "", representative_text: "", note: "只有笔记的标注", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 4, uuid: "U-4", type: 1, asset_id: "ASSET-1", selected_text: "书签", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 5, uuid: "U-5", type: 3, asset_id: "ASSET-1", selected_text: "", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 6, uuid: "U-6", type: 2, asset_id: "ASSET-1", selected_text: "已删除", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 1 },
  { pk: 7, uuid: "U-7", type: 2, asset_id: "ASSET-1", selected_text: "", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 8, uuid: "U-8", type: 2, asset_id: "ASSET-PDF", selected_text: "PDF 高亮", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 9, uuid: "U-9", type: 2, asset_id: "ASSET-MISSING", selected_text: "孤儿标注正文", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 10, uuid: "U-10", type: 2, asset_id: "ASSET-CLOUD", selected_text: "云端书籍划线", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 11, uuid: "U-1", type: 2, asset_id: "ASSET-1", selected_text: "重复 ID", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: null, uuid: null, type: 2, asset_id: "ASSET-1", selected_text: "缺少稳定标识", representative_text: "", note: "", creation_date: cocoaSeconds, deleted: 0 },
  { pk: 13, uuid: "U-13", type: 2, asset_id: "ASSET-NOTITLE", selected_text: "元数据缺失书目的划线", representative_text: "", note: "", creation_date: "bad-date", deleted: 0 }
];
const appleResult = mapAppleBooksSqlite({
  annotationRows: appleAnnotationRows,
  libraryRows: appleLibraryRows,
  now: NOW,
  annotationFileName: "AEAnnotation_v1.sqlite",
  libraryFileName: "BKLibrary-1-x.sqlite"
});
eq("Apple 有效标注 6 条（含回退/笔记/孤儿/云端/缺元数据/无日期）", appleResult.items.length, 6);
const appleU1 = appleResult.items.find((item) => item.sourceId === "apple:annotation:U-1");
check("Apple 稳定 ID = apple:annotation:<UUID>", Boolean(appleU1));
check("Apple quote/insight 映射", appleU1?.quote === "第一条划线正文" && appleU1?.insight === "Apple 笔记内容");
check("Apple created/chapter/page 留空且 CFI 仅存账本", appleU1?.page === undefined && !("chapter" in (appleU1 ?? {})) && appleU1?.extra.cfi === "epubcfi(/6/2!/4/2)");
eq("Apple 来源时间本地时区", appleU1?.createdText, formatSlashDateLocal(expectedLocal));

const applePk2 = appleResult.items.find((item) => item.sourceId === "apple:annotation:pk:2");
check("UUID 缺失回退本机 PK 并标记不稳定", applePk2?.unstableId === true && applePk2?.quote === "回退代表性文本" && applePk2?.extra.representativeFallback === true);
const appleNoteOnly = appleResult.items.find((item) => item.sourceId === "apple:annotation:U-3");
check("只有 note 的标注保留（quote 空 + insight 笔记）", appleNoteOnly?.quote === "" && appleNoteOnly?.insight === "只有笔记的标注" && appleNoteOnly?.matchText === "只有笔记的标注");
const appleOrphanItem = appleResult.items.find((item) => item.sourceId === "apple:annotation:U-9");
const appleOrphanRaw = appleResult.books.find((book) => book.sourceBookId === "apple:asset:ASSET-MISSING");
check("孤儿标注列入未匹配（不建 Unknown 书）", appleOrphanRaw?.isUnknownMeta === true && appleOrphanRaw?.isOrphan === true && Boolean(appleOrphanItem));
const appleMissingTitleItem = appleResult.items.find((item) => item.sourceId === "apple:annotation:U-13");
const appleMissingTitleRaw = appleResult.books.find((book) => book.sourceBookId === "apple:asset:ASSET-NOTITLE");
check("书目元数据缺失归入未知元数据（不建 Unknown）", appleMissingTitleRaw?.isUnknownMeta === true && Boolean(appleMissingTitleItem));
check("Apple 非法/缺失时间回退导入日", appleMissingTitleItem?.dateFallback === true && appleMissingTitleItem?.createdText === formatSlashDateLocal(NOW));
eq("Apple 跳过计数：书签", appleResult.summary.skippedByCategory.bookmark, 1);
eq("Apple 跳过计数：阅读位置", appleResult.summary.skippedByCategory["reading-position"], 1);
eq("Apple 跳过计数：已删除", appleResult.summary.skippedByCategory.deleted, 1);
eq("Apple 跳过计数：空内容", appleResult.summary.skippedByCategory.empty, 1);
eq("Apple 跳过计数：PDF", appleResult.summary.skippedByCategory.pdf, 1);
eq("Apple 跳过计数：重复 ID", appleResult.summary.skippedByCategory.duplicate, 1);
eq("Apple 跳过计数：缺少标识", appleResult.summary.skippedByCategory["malformed-id"], 1);
eq("Apple unstable ID 计数", appleResult.summary.unstableIdCount, 1);
eq("Apple 孤儿计数", appleResult.summary.orphanCount, 1);
eq("Apple 未知元数据计数（孤儿 + 缺书名）", appleResult.summary.unknownMetaCount, 2);
eq("Apple iCloud 未下载书籍计数", appleResult.summary.cloudOnlyCount, 1);
eq("Apple 日期回退计数", appleResult.summary.dateFallbackCount, 1);
check("Apple 范围说明检查项存在", appleResult.checks.some((check) => check.title.includes("范围与完整性说明")));
check("Apple 孤儿警告检查项存在", appleResult.checks.some((check) => check.title.includes("孤儿标注")));
check("Apple iCloud 提示存在", appleResult.checks.some((check) => check.title.includes("iCloud")));
check(
  "Apple 校验文案对自动/手动两条路径均准确且无旧 FDA 口径",
  appleResult.checks.every((check) => !/FDA|不申请|不访问系统原目录|不触碰原库/.test(`${check.title} ${check.desc}`))
    && appleResult.checks.some((check) => check.title.includes("只读校验通过；原库不会被修改"))
);

const emptyApple = mapAppleBooksSqlite({ annotationRows: [], libraryRows: appleLibraryRows, now: NOW });
check("空标注库给出可读校验错误", emptyApple.validationError !== null && emptyApple.items.length === 0);

const appleGroups = buildImportBookGroups({
  source: "apple",
  rawBooks: appleResult.books,
  books: navalBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
});
const appleNavalGroup = appleGroups.find((group) => group.sourceBookId === "apple:asset:ASSET-1");
const appleOrphanGroup = appleGroups.find((group) => group.sourceBookId === "apple:asset:ASSET-MISSING");
const appleNoTitleGroup = appleGroups.find((group) => group.sourceBookId === "apple:asset:ASSET-NOTITLE");
check("Apple 带副标题书名匹配本地《纳瓦尔宝典》", appleNavalGroup?.action === "existing" && appleNavalGroup?.matchOrigin === "unique" && appleNavalGroup?.targetBookKey === "naval-key");
check("Apple 孤儿书目进入需要确认（禁建 Unknown，可跳过）", appleOrphanGroup?.action === "pending" && appleOrphanGroup?.matchOrigin === "orphan" && appleOrphanGroup?.rememberSkip === false);
check("Apple 缺书名书目进入需要确认（禁建 Unknown，可跳过）", appleNoTitleGroup?.action === "pending" && appleNoTitleGroup?.matchOrigin === "unknown" && appleNoTitleGroup?.rememberSkip === false);

const validationChecks = buildAppleValidationChecks({
  annotationFileName: "AEAnnotation.sqlite",
  libraryFileName: "BKLibrary.sqlite",
  annotationQuickCheck: "ok",
  libraryQuickCheck: "ok",
  schema: validSchema,
  hasAnnotationWal: false,
  libraryWal: false
});
check("quick_check 通过但缺 wal 给出 warn", validationChecks.some((check) => check.status === "ok" && check.title.includes("AEAnnotation")) && validationChecks.some((check) => check.status === "warn" && check.title.includes("-wal")));
check(
  "只读保护校验文案准确描述授权范围/手动副本且无旧 FDA 口径",
  validationChecks.every((check) => !/FDA|不申请|不访问系统原目录|不触碰原库/.test(`${check.title} ${check.desc}`))
    && validationChecks.some((check) => check.title === "只读保护生效" && check.desc.includes("授权范围内的数据库或手动副本"))
);
const badQuickChecks = buildAppleValidationChecks({
  annotationFileName: "AEAnnotation.sqlite",
  libraryFileName: "BKLibrary.sqlite",
  annotationQuickCheck: "database disk image is malformed",
  libraryQuickCheck: "ok",
  schema: validSchema,
  hasAnnotationWal: true,
  libraryWal: true
});
check("quick_check 损坏时标记 error", badQuickChecks.some((check) => check.status === "error" && check.desc.includes("malformed")));

/* =====================================================================
   5. 账本 / 墓碑 / 恢复 / 清除 / 基线匹配 / 文件名
   ===================================================================== */
console.log("账本：版本校验 / 墓碑 / 恢复 / 清除 / 重命名 / 对账保护");
let invalidThrown = 0;
for (const bad of [null, { version: 2 }, { version: 1 }, { version: 1, bookMappings: [], items: {}, ignored: "bad", skippedBooks: [], runs: [] }]) {
  try {
    normalizeImportState(bad);
  } catch (error) {
    invalidThrown += 1;
    if (!(error instanceof Error) || !error.message.includes("导入账本")) {
      failures += 1;
      console.error(`FAIL  非法账本错误信息不可读：${String(error)}`);
    }
  }
}
eq("非法账本 JSON/版本/字段结构全部抛出可读错误", invalidThrown, 4);
const roundtrip = normalizeImportState(JSON.parse(serializeImportState(emptyImportState())));
check("空账本序列化/反序列化往返一致", roundtrip.version === 1 && roundtrip.items !== undefined && Array.isArray(roundtrip.ignored));

const baseRecord = {
  sourceId: "kindle:book:abc:quotehash",
  sourceHash: "quotehash",
  bookKey: "naval-key",
  bookName: "纳瓦尔宝典",
  cardPath: "读书卡片/文章摘要_2021-12-19-21-14-05.md",
  importedAt: "2026-12-24T02:00:00.000Z",
  status: "active" as const,
  source: "kindle" as const,
  sourceBookId: "kindle:book:abc",
  quotePreview: "测试摘抄",
  sourceDate: "2021/12/19"
};
let ledger = recordActiveItem(emptyImportState(), baseRecord);
check("recordActiveItem 写入 active", ledger.items[baseRecord.sourceId]?.cardPath === baseRecord.cardPath);
const deleted = applyCardDeleted(ledger, baseRecord.cardPath, "glean-delete", "2026-12-24T03:00:00.000Z");
check("拾墨内删除写入墓碑并从 active 移除", deleted.changed && Object.keys(deleted.state.items).length === 0 && deleted.state.ignored.length === 1 && deleted.state.ignored[0].reason === "glean-delete");
const deletedAgain = applyCardDeleted(deleted.state, baseRecord.cardPath, "vault-delete", "2026-12-24T04:00:00.000Z");
check("重复删除幂等且不覆盖原墓碑原因", deletedAgain.changed === false && deletedAgain.state.ignored[0].reason === "glean-delete");
const unrelatedDelete = applyCardDeleted(deleted.state, "读书卡片/其它.md", "vault-delete", "2026-12-24T04:00:00.000Z");
check("删除非导入卡片不影响账本", unrelatedDelete.changed === false);

let restored = restoreIgnored(deleted.state, [baseRecord.sourceId]);
check("恢复导入仅移除忽略记录（不保留原文）", restored.removed === 1 && restored.state.ignored.length === 0 && JSON.stringify(restored.state).includes("第一条笔记") === false);
ledger = recordActiveItem(emptyImportState(), baseRecord);
const renamed = applyVaultRename(ledger, baseRecord.cardPath, "读书卡片/重命名.md");
check("Vault 外部重命名更新账本路径", renamed.changed && renamed.state.items[baseRecord.sourceId]?.cardPath === "读书卡片/重命名.md");
const deletedAfterRename = applyCardDeleted(renamed.state, "读书卡片/重命名.md", "vault-delete", "2026-12-24T05:00:00.000Z");
check("重命名后删除仍能命中墓碑", deletedAfterRename.changed && deletedAfterRename.state.ignored[0].reason === "vault-delete");
ledger = recordActiveItem(emptyImportState(), baseRecord);
const renameIgnored = applyVaultRename(deleted.state, baseRecord.cardPath, "读书卡片/重命名墓碑.md");
check("重命名同时更新 ignored 路径", renameIgnored.changed && renameIgnored.state.ignored[0].cardPath === "读书卡片/重命名墓碑.md");

const cleared = clearIgnored(deleted.state, [baseRecord.sourceId]);
check("清除忽略记录后不再忽略", cleared.removed === 1 && cleared.state.ignored.length === 0);

// 对账：active 路径缺失 → ignored；excerpts 为空时中止
ledger = recordActiveItem(emptyImportState(), baseRecord);
const reconcileMoved = reconcileMissingCards(ledger, new Set(["读书卡片/其它.md"]), { excerptsFolderHasFiles: true }, "2026-12-24T06:00:00.000Z");
check("对账：active 路径缺失移入墓碑（Vault 外部删除）", reconcileMoved.changed && reconcileMoved.moved === 1 && reconcileMoved.state.ignored[0].reason === "vault-delete" && Object.keys(reconcileMoved.state.items).length === 0);
const reconcileAborted = reconcileMissingCards(ledger, new Set(), { excerptsFolderHasFiles: false }, "2026-12-24T06:00:00.000Z");
check("对账保护：excerpts 目录为空/缺失时中止且不误标", reconcileAborted.aborted && !reconcileAborted.changed && reconcileAborted.state.ignored.length === 0 && Boolean(reconcileAborted.state.items[baseRecord.sourceId]));
const reconcileExisting = reconcileMissingCards(ledger, new Set([baseRecord.cardPath]), { excerptsFolderHasFiles: true }, "2026-12-24T06:00:00.000Z");
check("对账：路径仍存在不改动", !reconcileExisting.changed && Boolean(reconcileExisting.state.items[baseRecord.sourceId]));

// 映射 / 跳过记忆互斥
const linked = linkBookMapping(emptyLedger, { source: "kindle", sourceBookId: "kb", sourceTitle: "书名", sourceAuthor: "作者", bookKey: "naval-key", updatedAt: "2026-12-24T00:00:00.000Z" });
check("linkBookMapping 写入映射", linked.bookMappings.length === 1 && linked.bookMappings[0].bookKey === "naval-key");
const skippedToo = rememberSkippedBook(linked, { source: "kindle", sourceBookId: "kb", sourceTitle: "书名", sourceAuthor: "作者", createdAt: "2026-12-24T01:00:00.000Z" });
check("记住跳过与书目映射互斥（移除旧关联）", skippedToo.skippedBooks.length === 1 && skippedToo.bookMappings.length === 0);
const unlinked = unlinkBookMapping(linked, "kindle", "kb");
check("解除书目关联", unlinked.bookMappings.length === 0);
const groupPersist: ImportBookGroup[] = [
  {
    source: "kindle",
    sourceBookId: "kb-existing",
    sourceTitle: "旧书名",
    sourceAuthor: "作者",
    isUnknownMeta: false,
    matchOrigin: "unique",
    candidates: [],
    action: "existing",
    targetBookKey: "naval-key",
    rememberSkip: false,
    newBookDraft: { name: "", author: "", source: "Kindle", status: "在读" }
  },
  {
    source: "kindle",
    sourceBookId: "kb-skip",
    sourceTitle: "跳过书",
    sourceAuthor: "作者",
    isUnknownMeta: false,
    matchOrigin: "unmatched",
    candidates: [],
    action: "skip",
    targetBookKey: "",
    rememberSkip: true,
    newBookDraft: { name: "跳过书", author: "作者", source: "Kindle", status: "在读" }
  }
];
const persisted = applyGroupPersistence(emptyImportState(), groupPersist, "2026-12-24T07:00:00.000Z");
check("执行时持久化映射与记住跳过", persisted.bookMappings.some((mapping) => mapping.sourceBookId === "kb-existing" && mapping.bookKey === "naval-key") && persisted.skippedBooks.some((entry) => entry.sourceBookId === "kb-skip"));

// 忽略记录筛选
const ignoredSample = [
  { sourceId: "i1", source: "kindle" as const, bookName: "纳瓦尔宝典", quotePreview: "热爱阅读", sourceDate: "2021/12/19", deletedAt: "2026-12-24T00:00:00.000Z", reason: "glean-delete" as const },
  { sourceId: "i2", source: "apple" as const, bookName: "认知觉醒", quotePreview: "元认知", sourceDate: "2021/12/10", deletedAt: "2026-12-24T00:00:00.000Z", reason: "vault-delete" as const }
];
check("忽略记录按来源/书名/关键词筛选", filterIgnoredRecords(ignoredSample, { source: "apple", bookName: "all", query: "元认知" }).length === 1 && filterIgnoredRecords(ignoredSample, { source: "all", bookName: "纳瓦尔宝典", query: "" })[0].sourceId === "i1");
eq("忽略记录书目选项", collectIgnoredBookNames(ignoredSample), ["纳瓦尔宝典", "认知觉醒"]);

/* =====================================================================
   6. 预览分类 / 基线匹配 / 文件名规划
   ===================================================================== */
console.log("预览：5 桶分类 / 基线匹配 / 文件名同秒后缀");
const stamp = "2021-12-19-21-14-05";
const previewItems: ImportParsedItem[] = [
  makeParsedItem("s-base", "q-base", "纳瓦尔宝典", "kindle:book:naval", stamp),
  makeParsedItem("s-active", "q-active", "纳瓦尔宝典", "kindle:book:naval", stamp),
  makeParsedItem("s-ignored", "q-ignored", "纳瓦尔宝典", "kindle:book:naval", stamp),
  makeParsedItem("s-new", "q-new", "纳瓦尔宝典", "kindle:book:naval", stamp),
  makeParsedItem("s-skipbook", "q-skip", "跳过书", "kindle:book:skip", stamp),
  makeParsedItem("s-ambig", "q-ambig", "纳瓦尔宝典", "kindle:book:naval", stamp)
];
const rawBooks: ImportRawBook[] = [
  { sourceBookId: "kindle:book:naval", source: "kindle", sourceTitle: "纳瓦尔宝典", sourceAuthor: "埃里克·乔根森", isUnknownMeta: false },
  { sourceBookId: "kindle:book:skip", source: "kindle", sourceTitle: "跳过书", sourceAuthor: "", isUnknownMeta: false }
];
const previewGroups = buildImportBookGroups({
  source: "kindle",
  rawBooks,
  books: navalBooks,
  ledger: emptyLedger,
  defaultStatus: "在读"
});
previewGroups[1].action = "skip";
const skippedRecord: ImportSkippedRecord = { key: "k:skip", source: "kindle", category: "bookmark", label: "书签条目自动跳过", count: 2 };
const previewParse: ImportParseResult = {
  source: "kindle",
  fileName: "My Clippings.txt",
  fileMeta: "",
  checks: [],
  books: rawBooks,
  items: previewItems,
  skippedRecords: [skippedRecord],
  summary: {
    rawCount: 8, validCount: 6, skippedCount: 2, skippedByCategory: { bookmark: 2 },
    mergedNotes: 0, mergedOverlaps: 0, mergedHighlights: 0, unstableIdCount: 0,
    orphanCount: 0, unknownMetaCount: 0, cloudOnlyCount: 0, dateFallbackCount: 0
  },
  validationError: null
};
let previewLedger = emptyImportState();
previewLedger = recordActiveItem(previewLedger, { ...baseRecord, sourceId: "s-active", cardPath: "读书卡片/active.md" });
previewLedger = { ...previewLedger, ignored: [{ sourceId: "s-ignored", source: "kindle", bookKey: "naval-key", bookName: "纳瓦尔宝典", quotePreview: "q-ignored", sourceDate: "2021/12/19", deletedAt: "2026-12-24T00:00:00.000Z", reason: "glean-delete" }] };
const existingExcerpts = [
  { path: "读书卡片/baseline.md", bookKey: "naval-key", quote: "  Q-BASE  " },
  { path: "读书卡片/ambig1.md", bookKey: "naval-key", quote: "q-ambig" },
  { path: "读书卡片/ambig2.md", bookKey: "naval-key", quote: "Q-AMBIG" },
  { path: "读书卡片/link-only.md", bookKey: undefined, quote: "q-link", book: "[[《纳瓦尔宝典》]]" }
];
const preview = buildImportPreview({
  parseResult: previewParse,
  groups: previewGroups,
  ledger: previewLedger,
  books: navalBooks,
  existingExcerpts,
  existingPaths: [`读书卡片/文章摘要_${stamp}.md`],
  excerptsFolder: "读书卡片"
});
const byId = new Map(preview.classified.map((entry) => [entry.item.sourceId, entry]));
check("active 条目归入已导入跳过", byId.get("s-active")?.bucket === "imported" && byId.get("s-active")?.label.includes("已导入"));
check("忽略墓碑条目归入已删除忽略", byId.get("s-ignored")?.bucket === "ignored" && byId.get("s-ignored")?.label.includes("拾墨内删除"));
check("基线匹配唯一命中归入已导入跳过", byId.get("s-base")?.bucket === "imported" && byId.get("s-base")?.baselineNew === true && byId.get("s-base")?.baselinePath === "读书卡片/baseline.md");
check("基线匹配不唯一进入跳过（不静默合并/删除）", byId.get("s-ambig")?.bucket === "skipped" && byId.get("s-ambig")?.label.includes("基线匹配不唯一"));
check("跳过书目下的条目归入异常/跳过", byId.get("s-skipbook")?.bucket === "skipped");
check("新条目归入预计新增", byId.get("s-new")?.bucket === "new");
check("基线匹配：空 book_key 时书名 wikilink 辅助", findBaselineMatches({ quote: "q-link", insight: "" }, "naval-key", "纳瓦尔宝典", existingExcerpts).length === 1);
check("基线匹配：不同书不误匹配", findBaselineMatches({ quote: "q-new", insight: "" }, "other-key", "精力管理", existingExcerpts).length === 0);
const newBaselineParse: ImportParseResult = {
  ...previewParse,
  items: [makeParsedItem("s-link", "q-link", "纳瓦尔宝典", "kindle:book:newbook", stamp)],
  books: [{ sourceBookId: "kindle:book:newbook", source: "kindle", sourceTitle: "纳瓦尔宝典", sourceAuthor: "埃里克·乔根森", isUnknownMeta: false }],
  skippedRecords: []
};
const newBaselineGroups = buildImportBookGroups({
  source: "kindle",
  rawBooks: newBaselineParse.books,
  books: [],
  ledger: emptyLedger,
  defaultStatus: "在读"
}).map((group) => ({
  ...group,
  action: "new" as const,
  newBookDraft: { ...group.newBookDraft, name: "纳瓦尔宝典" }
}));
const newBaselinePreview = buildImportPreview({
  parseResult: newBaselineParse,
  groups: newBaselineGroups,
  ledger: emptyLedger,
  books: navalBooks,
  existingExcerpts,
  existingPaths: [],
  excerptsFolder: "读书卡片"
});
check(
  "新建书籍分组也先做基线匹配（书名/链接辅助命中则跳过且不新建书）",
  newBaselinePreview.classified[0]?.bucket === "imported"
    && newBaselinePreview.classified[0]?.baselineNew === true
    && newBaselinePreview.classified[0]?.baselinePath === "读书卡片/link-only.md"
    && newBaselinePreview.summary.newBooksCount === 0
);
eq("5 桶 summary：预计新增", preview.summary.newCount, 1);
eq("5 桶 summary：已导入跳过", preview.summary.importedCount, 2);
eq("5 桶 summary：已删除忽略", preview.summary.ignoredCount, 1);
eq("5 桶 summary：异常/非范围跳过（2 原始跳过 + 2 条目跳过）", preview.summary.skippedCount, 4);
eq("5 桶 summary：待确认书目", preview.summary.pendingBooks, 0);
eq("预计新增文件路径同秒冲突加 -1 后缀", preview.plannedPaths["s-new"], `读书卡片/文章摘要_${stamp}-1.md`);

const planned = planImportFileNames(previewItems, [`读书卡片/文章摘要_${stamp}.md`], "读书卡片");
eq("文件名同秒冲突依次 -1/-2/-3", [planned["s-base"], planned["s-active"], planned["s-ignored"], planned["s-new"]], [
  `读书卡片/文章摘要_${stamp}-1.md`,
  `读书卡片/文章摘要_${stamp}-2.md`,
  `读书卡片/文章摘要_${stamp}-3.md`,
  `读书卡片/文章摘要_${stamp}-4.md`
]);
const plannedFresh = planImportFileNames(previewItems.slice(0, 2), [], "读书卡片");
eq("无冲突时首条无后缀、同秒第二条 -1", [plannedFresh["s-base"], plannedFresh["s-active"]], [`读书卡片/文章摘要_${stamp}.md`, `读书卡片/文章摘要_${stamp}-1.md`]);
const differentTimeItems = [makeParsedItem("t1", "q1", "书", "kindle:book:t", "2021-12-19-21-14-05"), makeParsedItem("t2", "q2", "书", "kindle:book:t", "2021-12-20-21-14-05")];
eq("不同来源时间使用各自时间戳", Object.values(planImportFileNames(differentTimeItems, [], "读书卡片")), ["读书卡片/文章摘要_2021-12-19-21-14-05.md", "读书卡片/文章摘要_2021-12-20-21-14-05.md"]);
check("文件时间戳本地格式", formatFilenameTimestampLocal(new Date(2026, 0, 2, 3, 4, 5)) === "2026-01-02-03-04-05");

/* =====================================================================
   7. Apple Books 读取重设计：/tmp 命令、权限/缺失分类、目录发现
   ===================================================================== */
console.log("Apple Books 读取重设计：手动命令 / 错误分类 / 副本目录发现");
{
  const command = buildAppleManualCopyCommand();
  check("默认 /tmp 目标目录常量固定", APPLE_TMP_COPY_DIR === "/tmp/zhaizhai-apple-books");
  check(
    "手动复制命令使用固定 /tmp 目标目录并带安全引号",
    command.includes("DST='/tmp/zhaizhai-apple-books';")
      && command.includes('mkdir -p "$DST"')
      && command.includes("已复制到 $DST/")
  );
  check(
    "手动复制命令安全引用 AEAnnotation 与 BKLibrary 源路径",
    command.includes('ANN="$HOME/Library/Containers/com.apple.iBooksX/Data/Documents/AEAnnotation";')
      && command.includes('LIB="$HOME/Library/Containers/com.apple.iBooksX/Data/Documents/BKLibrary";')
  );
  check(
    "手动复制命令用 find 匹配并 cp 到目标目录（含 -wal/-shm 通配）",
    command.includes("find \"$ANN\" -maxdepth 1 -type f -name 'AEAnnotation*.sqlite*' -print")
      && command.includes("find \"$LIB\" -maxdepth 1 -type f -name 'BKLibrary*.sqlite*' -print")
      && command.includes('cp -v "$f" "$DST/"')
  );
  const commandWithoutQuotedPatterns = command.replace(/'[^']*'/g, "''");
  check(
    "手动复制命令不含会触发 zsh no matches found 的裸 glob",
    !commandWithoutQuotedPatterns.includes("*")
      && command.includes("-name 'AEAnnotation*.sqlite*'")
      && command.includes("-name 'BKLibrary*.sqlite*'")
  );
  check("手动复制命令使用 set -e 使错误可见且不执行 rm/sudo", command.startsWith("set -e;") && !command.includes("sudo") && !/\brm\b/.test(command));
  check(
    "手动复制命令先检测目录可读性并在无权限时给出权限提示与自动读取替代方案",
    command.includes('if ! ls "$ANN" >/dev/null 2>&1 || ! ls "$LIB" >/dev/null 2>&1; then')
      && command.includes("无法读取 Apple Books 数据库")
      && command.includes("当前终端（Terminal/iTerm 等）没有访问权限")
      && command.includes("自动读取")
      && command.includes("完全磁盘访问权限")
      && command.includes("受保护文件夹")
      && command.includes("exit 1")
  );
  check(
    "手动复制命令在目录可读但无数据库时给出缺失提示并 exit 1",
    command.includes("未找到完整的 Apple Books 数据库文件")
      && command.includes("AEAnnotation*.sqlite*")
      && command.includes("BKLibrary*.sqlite*")
      && command.includes("退出应用")
      && command.includes("exit 1")
  );
  check(
    "手动复制命令任一复制失败输出错误并 exit 1，成功后提示目标目录",
    command.includes('cp -v "$f" "$DST/" || { echo "复制失败：$f" >&2; exit 1; }')
      && (command.match(/exit 1/g) ?? []).length >= 4
      && command.includes("复制完成：Apple Books 数据库副本")
  );
  const spacedCommand = buildAppleManualCopyCommand("/tmp/my copies/apple'books");
  check(
    "自定义目标目录含空格/单引号时安全转义",
    spacedCommand.includes("DST='/tmp/my copies/apple'\\''books';")
  );
  check("隐私设置 URL 指向完全磁盘访问权限页", APPLE_PRIVACY_SETTINGS_URL.includes("Privacy_AllFiles"));

  const copyDir = inspectAppleCopyDirectory("/tmp/zhaizhai-apple-books/", [
    "AEAnnotation_v1.sqlite",
    "AEAnnotation_v1.sqlite-wal",
    "AEAnnotation_v1.sqlite-shm",
    "BKLibrary-1.sqlite",
    "notes.txt"
  ]);
  check(
    "默认 /tmp 副本发现：识别 AEAnnotation/BKLibrary 与伴随文件",
    copyDir.complete
      && copyDir.annotationName === "AEAnnotation_v1.sqlite"
      && copyDir.libraryName === "BKLibrary-1.sqlite"
      && copyDir.annotationPath === "/tmp/zhaizhai-apple-books/AEAnnotation_v1.sqlite"
      && copyDir.libraryPath === "/tmp/zhaizhai-apple-books/BKLibrary-1.sqlite"
  );
  check("默认 /tmp 副本伴随文件检测", copyDir.hasAnnotationWal && copyDir.hasAnnotationShm && !copyDir.hasLibraryWal && !copyDir.hasLibraryShm);
  const copyMissing = inspectAppleCopyDirectory("/tmp/zhaizhai-apple-books", ["AEAnnotation_v1.sqlite", "readme.md"]);
  check("副本缺库时标记不完整并列出缺失项", !copyMissing.complete && copyMissing.missing.includes("BKLibrary*.sqlite"));
  const copyEmpty = inspectAppleCopyDirectory("/tmp/zhaizhai-apple-books", ["foo.txt", "BKLibrary-1.sqlite"]);
  check("副本缺标注库时标记缺失", !copyEmpty.complete && copyEmpty.missing.includes("AEAnnotation*.sqlite"));

  const original = inspectAppleOriginalLibrary(
    "/Users/me/Library/Containers/com.apple.iBooksX/Data/Documents/AEAnnotation",
    "/Users/me/Library/Containers/com.apple.iBooksX/Data/Documents/BKLibrary",
    ["AEAnnotation_v10312011_1727_local.sqlite", "AEAnnotation_v10312011_1727_local.sqlite-wal"],
    ["BKLibrary-1-091020131601.sqlite"]
  );
  check(
    "自动读取原库发现：分开的 AEAnnotation/BKLibrary 目录路径正确",
    original.complete
      && original.annotationPath?.endsWith("/AEAnnotation/AEAnnotation_v10312011_1727_local.sqlite") === true
      && original.libraryPath?.endsWith("/BKLibrary/BKLibrary-1-091020131601.sqlite") === true
      && original.hasAnnotationWal
      && !original.hasLibraryWal
  );
  check("相关文件名过滤只匹配 AEAnnotation/BKLibrary sqlite 及伴随文件", isAppleRelevantDbFile("AEAnnotation_x.sqlite-wal") && isAppleRelevantDbFile("BKLibrary-1.sqlite-shm") && !isAppleRelevantDbFile("notes.sqlite") && !isAppleRelevantDbFile("AEAnnotation.sqlite.bak"));

  check("权限错误 EACCES → permission", classifyAppleAccessError(Object.assign(new Error("EACCES: permission denied, scandir '/x'"), { code: "EACCES" })) === "permission");
  check("权限错误 EPERM → permission", classifyAppleAccessError(Object.assign(new Error("operation not permitted"), { code: "EPERM" })) === "permission");
  check("sqlite unable to open database file → permission（不误报缺失/损坏）", classifyAppleAccessError(new Error("Error: unable to open database file")) === "permission");
  check("缺失错误 ENOENT → missing", classifyAppleAccessError(Object.assign(new Error("ENOENT: no such file or directory, scandir '/x'"), { code: "ENOENT" })) === "missing");
  check("损坏错误 malformed → corrupt", classifyAppleAccessError(new Error("database disk image is malformed")) === "corrupt");
  check("损坏错误 not a database → corrupt", classifyAppleAccessError(new Error("file is not a database")) === "corrupt");
  check("数据库锁占用 → books-running", classifyAppleAccessError(new Error("database is locked")) === "books-running");
  check("未知错误 → other", classifyAppleAccessError(new Error("something else")) === "other");
  check("quick_check 成功不当失败处理", classifyAppleQuickCheckFailure("ok", true) === "other");
  check("quick_check 失败且 Books 运行中 → books-running", classifyAppleQuickCheckFailure("*** in database main *** malformed", true) === "books-running");
  check("quick_check 失败且 Books 未运行 → corrupt", classifyAppleQuickCheckFailure("*** in database main *** malformed", false) === "corrupt");
  check("quick_check unable to open → permission（优先于 Books 运行）", classifyAppleQuickCheckFailure("unable to open database file", true) === "permission");
}

/* =====================================================================
   TauriView 解析、跨源合并与多源墓碑（纯逻辑）
   ===================================================================== */
console.log("TauriView 解析、跨源合并与多源墓碑");
{
  const tvNow = new Date(2026, 11, 26, 22, 0, 0);
  const libJson = JSON.stringify({
    version: 1,
    books: [
      { id: "b1", title: "认知觉醒", author: "周岭", kind: "epub", addedAt: 1760000000000 },
      { id: "b2", title: "PDF示例", author: "作者", kind: "pdf", addedAt: 1760000000000 }
    ],
    progress: {}
  });
  const annB1 = JSON.stringify([
    {
      id: "h1",
      cfi: "epubcfi(/6/6!/4/2/1:0)",
      text: "真正的觉醒是一种发自内心的渴望。",
      note: "**重点**\n- 保持耐心\n- 长期复利",
      chapter: "第1章 › 耐心",
      percent: 0.12,
      color: "1",
      fav: true,
      createdAt: new Date(2026, 11, 20, 10, 15, 30).getTime()
    },
    {
      id: "h-empty",
      cfi: "epubcfi(/6/6!/4/2/2:0)",
      text: "   ",
      note: "",
      createdAt: new Date(2026, 11, 20, 10, 16, 0).getTime()
    },
    {
      cfi: "epubcfi(/6/6!/4/2/3:0)",
      text: "无 ID 高亮回退哈希测试",
      note: "",
      createdAt: 0
    }
  ]);
  const annOrphan = JSON.stringify([
    { id: "ho1", text: "孤儿书目划线内容", note: "", createdAt: new Date(2026, 11, 21, 9, 0, 0).getTime() }
  ]);

  const tvParsed = parseTauriViewDataset(
    {
      fileName: "TauriView (books)",
      libraryJsonText: libJson,
      annotationFiles: { b1: annB1, "missing-book": annOrphan },
      bookmarkCount: 4
    },
    { now: tvNow }
  );
  check("TauriView 校验通过无 validationError", tvParsed.validationError === null);
  eq("TauriView 解析出 2 本书（含 1 孤儿）", tvParsed.books.length, 2);
  eq("TauriView 解析出 3 条有效高亮", tvParsed.items.length, 3);
  check("TauriView 稳定 ID 与 extra 字段正确", tvParsed.items.some(
    (item) => item.sourceId === "tauriview:highlight:b1:h1"
      && item.sourceBookId === "tauriview:book:b1"
      && item.extra.fav === true
      && item.extra.chapter === "第1章 › 耐心"
  ));
  check("TauriView 缺失 id 标记 unstableId 且缺失时间标记 dateFallback", tvParsed.items.some(
    (item) => item.unstableId === true && item.dateFallback === true
  ));
  check("TauriView 孤儿标注标记 isOrphan", tvParsed.books.some((book) => book.isOrphan === true && book.isUnknownMeta === true));
  eq("TauriView 透明跳过书签 4 + 空内容 1 = 5", tvParsed.summary.skippedCount, 5);

  const missingLib = parseTauriViewDataset({ fileName: "empty", libraryJsonText: null, annotationFiles: {} });
  check("TauriView 缺少 library.json 返回可读错误", Boolean(missingLib.validationError && missingLib.validationError.includes("library.json")));

  check("extractWikilinkTitle 兼容历史 [[Books/《思考，快与慢》]]", extractWikilinkTitle("[[Books/《思考，快与慢》]]") === normalizeTitleBase("思考，快与慢"));

  // frontmatter source 追加
  const bookMd = "---\nstart: 2024/01/01\nbook_key: K1\nname: 认知觉醒\nsource:\n  - APPLE\nstatus: 在读\n---\n\n## 读书卡片\n";
  const appended = appendFrontmatterSource(bookMd, "TauriView");
  check("appendFrontmatterSource 追加新来源并保留正文", appended.changed && appended.content.includes("- APPLE\n  - TauriView") && appended.content.includes("## 读书卡片"));
  const appendedAgain = appendFrontmatterSource(appended.content, "tauriview");
  check("appendFrontmatterSource 大小写不敏感去重", !appendedAgain.changed);

  // 批注与原文合并
  eq("mergeInsightText 空旧值直接填入", mergeInsightText("", "新批注", "tauriview", "2026/12/20"), "新批注");
  eq("mergeInsightText 新批注包含旧批注时保留旧批注并只追加增量", mergeInsightText("旧批注", "旧批注\n补充解释", "tauriview", "2026/12/20"), "旧批注\n补充解释");
  const containsInsight = mergeInsightText("旧批注（本地格式）", "旧批注(本地格式)\n补充解释", "tauriview", "2026/12/20");
  check(
    "mergeInsightText 包含关系不替换本地标点/排版（保留现有批注原文）",
    containsInsight.startsWith("旧批注（本地格式）")
      && containsInsight.includes("补充解释")
      && containsInsight.includes("---\n[来自 TauriView · 2026/12/20]\n旧批注(本地格式)\n补充解释")
  );
  check("mergeInsightText 双端不同时用分隔线追加", mergeInsightText("Apple 想法", "TauriView AI 解释", "tauriview", "2026/12/20").includes("---\n[来自 TauriView · 2026/12/20]\nTauriView AI 解释"));
  eq("mergeQuoteText 包含式扩展（现有原文是子串）允许更新", mergeQuoteText("短句", "短句加后缀", true), "短句加后缀");
  eq("mergeQuoteText 非包含原文默认不整段替换（即使 updateQuote=true）", mergeQuoteText("深度学习不是读更多的书，而是把新知识与旧经验缝合起来。", "深度学习不是读更多的书，而是把新知识与旧经验融合起来，并持续复盘。", true), undefined);
  eq("mergeQuoteText 非包含原文显式确认 allowReplace 后才替换", mergeQuoteText("旧原文完全不同", "新原文也完全不一样", true, { allowReplace: true }), "新原文也完全不一样");
  eq("mergeQuoteText 未勾选不改原文", mergeQuoteText("短句", "短句加后缀", false), undefined);
  const diff = computeQuoteDiffParts("深度学习不是读更多的书。", "深度学习不是读更多的书。而是把新旧知识缝合起来。");
  check("computeQuoteDiffParts 识别共有段与新增后缀", diff?.shared === "深度学习不是读更多的书。" && diff?.suffix === "而是把新旧知识缝合起来。");
  const replaceDiff = computeQuoteReplaceDiff("深度学习不是读更多的书。", "深度阅读不是读更多的书。");
  check(
    "computeQuoteReplaceDiff 定位共有前后缀与被替换/新增片段",
    replaceDiff?.commonPrefix === "深度"
      && replaceDiff?.removed === "学习"
      && replaceDiff?.added === "阅读"
      && replaceDiff?.commonSuffix === "不是读更多的书。"
  );
  check("computeQuoteReplaceDiff 对包含式扩展返回 null（由包含 diff 处理）", computeQuoteReplaceDiff("短句", "短句加后缀") === null);

  // 跨源重叠分类与确认门禁
  const crossShelf = [{ bookKey: "COGKEY", name: "认知觉醒", author: ["周岭"], source: ["APPLE"] }];
  const crossExcerpts = [
    { path: "读书卡片/same-no-note.md", bookKey: "COGKEY", quote: "元认知的起点是察觉情绪。", insight: "" },
    { path: "读书卡片/same-add-note.md", bookKey: "COGKEY", quote: "真正的觉醒是一种发自内心的渴望。", insight: "" },
    { path: "读书卡片/fuzzy-card.md", bookKey: "COGKEY", quote: "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。", insight: "原感悟" }
  ];
  const crossParse = parseTauriViewDataset({
    fileName: "TauriView",
    libraryJsonText: JSON.stringify({ version: 1, books: [{ id: "b1", title: "认知觉醒", author: "周岭", kind: "epub" }] }),
    annotationFiles: {
      b1: JSON.stringify([
        { id: "x1", text: "元认知的起点是察觉情绪。", note: "", createdAt: new Date(2026, 11, 20, 8, 0, 0).getTime() },
        { id: "x2", text: "真正的觉醒是一种发自内心的渴望。", note: "新 AI 批注", createdAt: new Date(2026, 11, 20, 8, 1, 0).getTime() },
        { id: "x3", text: "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。只有内化才真正属于你。", note: "新感悟", createdAt: new Date(2026, 11, 20, 8, 2, 0).getTime() }
      ])
    }
  }, { now: tvNow });
  const crossGroups = buildImportBookGroups({
    source: "tauriview",
    rawBooks: crossParse.books,
    books: crossShelf,
    ledger: emptyImportState(),
    defaultStatus: "在读"
  });
  check("跨源匹配现有书带 existingSources 与默认 appendSourceTag=true", crossGroups[0]?.action === "existing" && crossGroups[0]?.existingSources?.includes("APPLE") && crossGroups[0]?.appendSourceTag === true);
  const crossPreview = buildImportPreview({
    parseResult: crossParse,
    groups: crossGroups,
    ledger: emptyImportState(),
    books: crossShelf,
    existingExcerpts: crossExcerpts,
    existingPaths: crossExcerpts.map((e) => e.path),
    excerptsFolder: "读书卡片"
  });
  eq("跨源预览：1 条完全相同自动跳过，2 条待确认合并", [crossPreview.summary.importedCount, crossPreview.summary.undecidedMergeCount, crossPreview.summary.mergeCount], [1, 2, 0]);
  const blockedGate = evaluateImportConfirmation({
    summary: crossPreview.summary,
    classified: crossPreview.classified,
    groups: crossPreview.groups,
    ledger: emptyImportState(),
    books: crossShelf
  });
  check("有未决断跨源重叠时确认门禁阻断", !blockedGate.allowed && blockedGate.undecidedMergeCount === 2);

  // 默认覆盖语义：包含式扩展默认推荐；非包含 fuzzy 默认保留现有原文，替换需显式确认
  const quoteBaseExisting = "深度学习不是读更多的书，而是把新知识与旧经验缝合起来。";
  const quoteNonContainIncoming = "深度学习不是读更多的书，而是把新知识与旧经验融合起来，并持续复盘。";
  check(
    "非包含但更长的 fuzzy 原文被判为需显式确认替换而非默认扩展",
    quoteNonContainIncoming.length > quoteBaseExisting.length
      && findFuzzyOverlapMatches(
        { quote: quoteNonContainIncoming },
        "COGKEY",
        "认知觉醒",
        [{ path: "读书卡片/noncontain.md", bookKey: "COGKEY", quote: quoteBaseExisting, insight: "现有批注" }]
      ).length === 1
  );
  const nonContainParse = parseTauriViewDataset({
    fileName: "TauriView",
    libraryJsonText: JSON.stringify({ version: 1, books: [{ id: "b1", title: "认知觉醒", author: "周岭", kind: "epub" }] }),
    annotationFiles: {
      b1: JSON.stringify([
        { id: "nc1", text: quoteNonContainIncoming, note: "新来源批注", createdAt: new Date(2026, 11, 20, 8, 3, 0).getTime() }
      ])
    }
  }, { now: tvNow });
  const nonContainGroups = buildImportBookGroups({
    source: "tauriview",
    rawBooks: nonContainParse.books,
    books: crossShelf,
    ledger: emptyImportState(),
    defaultStatus: "在读"
  });
  const nonContainExcerpts = [{ path: "读书卡片/noncontain.md", bookKey: "COGKEY", quote: quoteBaseExisting, insight: "现有批注" }];
  const nonContainPreview = buildImportPreview({
    parseResult: nonContainParse,
    groups: nonContainGroups,
    ledger: emptyImportState(),
    books: crossShelf,
    existingExcerpts: nonContainExcerpts,
    existingPaths: nonContainExcerpts.map((entry) => entry.path),
    excerptsFolder: "读书卡片"
  });
  const nonContainEntry = nonContainPreview.classified[0];
  check(
    "非包含 fuzzy 跨源重叠默认不勾选替换原文（仅追加批注）",
    nonContainEntry?.bucket === "merge"
      && nonContainEntry.overlap?.kind === "fuzzy-quote"
      && nonContainEntry.overlap.incomingQuoteMoreComplete === false
      && nonContainEntry.overlap.incomingQuoteReplacesExisting === true
      && nonContainEntry.overlap.recommended === "merge"
      && nonContainEntry.mergeDecision?.action === "undecided"
      && nonContainEntry.mergeDecision?.updateQuote === false
      && nonContainEntry.mergeDecision?.replaceQuote === false
  );
  const legacyUnsafeDecision = resolveOverlapDecision(nonContainEntry!.overlap!, { action: "merge", updateQuote: true });
  check(
    "旧的非包含 updateQuote=true 决定被保守降级为保留现有原文",
    legacyUnsafeDecision.action === "merge" && legacyUnsafeDecision.updateQuote === false && legacyUnsafeDecision.replaceQuote === false
  );
  const explicitReplaceDecision = resolveOverlapDecision(nonContainEntry!.overlap!, { action: "merge", updateQuote: true, replaceQuote: true });
  check(
    "非包含替换仅在显式 replaceQuote 确认后生效",
    explicitReplaceDecision.updateQuote === true && explicitReplaceDecision.replaceQuote === true
  );
  const nonContainMergedSafe = buildImportPreview({
    parseResult: nonContainParse,
    groups: nonContainGroups,
    ledger: emptyImportState(),
    books: crossShelf,
    existingExcerpts: nonContainExcerpts,
    existingPaths: nonContainExcerpts.map((entry) => entry.path),
    excerptsFolder: "读书卡片",
    mergeDecisions: { "tauriview:highlight:b1:nc1": { action: "merge", updateQuote: true } }
  });
  check(
    "未显式确认的非包含合并决定不更新原文",
    nonContainMergedSafe.classified[0]?.mergeDecision?.updateQuote === false
      && nonContainMergedSafe.classified[0]?.mergeDecision?.replaceQuote === false
  );
  const nonContainMergedExplicit = buildImportPreview({
    parseResult: nonContainParse,
    groups: nonContainGroups,
    ledger: emptyImportState(),
    books: crossShelf,
    existingExcerpts: nonContainExcerpts,
    existingPaths: nonContainExcerpts.map((entry) => entry.path),
    excerptsFolder: "读书卡片",
    mergeDecisions: { "tauriview:highlight:b1:nc1": { action: "merge", updateQuote: true, replaceQuote: true } }
  });
  check(
    "显式确认 replaceQuote 后允许整段替换原文",
    nonContainMergedExplicit.classified[0]?.mergeDecision?.updateQuote === true
      && nonContainMergedExplicit.classified[0]?.mergeDecision?.replaceQuote === true
  );

  // 包含式 fuzzy 仍默认安全扩展（现有原文作为子串保留）
  const containParse = parseTauriViewDataset({
    fileName: "TauriView",
    libraryJsonText: JSON.stringify({ version: 1, books: [{ id: "b1", title: "认知觉醒", author: "周岭", kind: "epub" }] }),
    annotationFiles: {
      b1: JSON.stringify([
        { id: "ct1", text: "深度学习不是读更多的书。而是把新旧知识缝合起来。", note: "", createdAt: new Date(2026, 11, 20, 8, 4, 0).getTime() }
      ])
    }
  }, { now: tvNow });
  const containGroups = buildImportBookGroups({
    source: "tauriview",
    rawBooks: containParse.books,
    books: crossShelf,
    ledger: emptyImportState(),
    defaultStatus: "在读"
  });
  const containExcerpts = [{ path: "读书卡片/contain.md", bookKey: "COGKEY", quote: "深度学习不是读更多的书。", insight: "" }];
  const containPreview = buildImportPreview({
    parseResult: containParse,
    groups: containGroups,
    ledger: emptyImportState(),
    books: crossShelf,
    existingExcerpts: containExcerpts,
    existingPaths: containExcerpts.map((entry) => entry.path),
    excerptsFolder: "读书卡片"
  });
  check(
    "包含式扩展默认推荐合并并默认勾选更新原文（现有原文作为子串保留）",
    containPreview.classified[0]?.overlap?.incomingQuoteMoreComplete === true
      && containPreview.classified[0]?.overlap?.incomingQuoteReplacesExisting === false
      && containPreview.classified[0]?.overlap?.recommended === "merge"
      && containPreview.classified[0]?.mergeDecision?.updateQuote === true
      && containPreview.classified[0]?.mergeDecision?.replaceQuote === false
  );

  // 多源卡片删除同步墓碑
  let multiLedger = emptyImportState();
  multiLedger = recordActiveItem(multiLedger, { ...baseRecord, sourceId: "apple:annotation:u1", source: "apple", cardPath: "读书卡片/merged.md" });
  multiLedger = recordActiveItem(multiLedger, { ...baseRecord, sourceId: "tauriview:highlight:b1:x2", source: "tauriview", cardPath: "读书卡片/merged.md", merged: true });
  const deletedMulti = applyCardDeleted(multiLedger, "读书卡片/merged.md", "glean-delete", "2026-12-26T14:00:00.000Z");
  check("删除已合并卡片时双源 ID 同步转入墓碑", deletedMulti.changed && Object.keys(deletedMulti.state.items).length === 0 && deletedMulti.state.ignored.length === 2);
  check("formatInsightPreviewText 剥离 Markdown 符号保留可读文本", formatInsightPreviewText("**重点**\n- 第一条\n---\n`code`") === "重点\n• 第一条\ncode");

  // 孤儿书目（拥有独立 sourceBookId）允许勾选「记住跳过此书」并持久化，下次自动跳过
  const tvOrphanGroups = buildImportBookGroups({
    source: "tauriview",
    rawBooks: tvParsed.books,
    books: crossShelf,
    ledger: emptyImportState(),
    defaultStatus: "在读"
  });
  const tvOrphan = tvOrphanGroups.find((g) => g.isOrphan)!;
  const skippedOrphanGroup = { ...tvOrphan, action: "skip" as const, rememberSkip: true };
  const orphanPersisted = applyGroupPersistence(emptyImportState(), [skippedOrphanGroup], "2026-12-27T11:30:00.000Z");
  check(
    "孤儿书目显式勾选记住跳过可写入 skippedBooks",
    orphanPersisted.skippedBooks.some((entry) => entry.source === "tauriview" && entry.sourceBookId === tvOrphan.sourceBookId)
  );
  const tvOrphanRepeat = buildImportBookGroups({
    source: "tauriview",
    rawBooks: tvParsed.books,
    books: crossShelf,
    ledger: orphanPersisted,
    defaultStatus: "在读"
  }).find((g) => g.sourceBookId === tvOrphan.sourceBookId);
  check(
    "孤儿书目记住跳过后再次导入自动归入 remembered-skip",
    tvOrphanRepeat?.action === "skip" && tvOrphanRepeat?.matchOrigin === "remembered-skip" && tvOrphanRepeat?.rememberSkip === true
  );
}

/* =====================================================================
   辅助
   ===================================================================== */
function makeParsedItem(
  sourceId: string,
  quote: string,
  bookTitle: string,
  sourceBookId: string,
  stampValue: string
): ImportParsedItem {
  return {
    sourceId,
    source: "kindle",
    sourceBookId,
    sourceBookTitle: bookTitle,
    quote,
    insight: "",
    sourceDate: new Date(2021, 11, 19, 21, 14, 5),
    createdText: "2021/12/19",
    filenameStamp: stampValue,
    extra: { locationLabel: "位置 #1-2" },
    sourceHash: stableHash(normalizeQuoteForMatch(quote)),
    matchText: quote
  };
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} import logic test(s) failed`);
  process.exit(1);
}
console.log("all import-logic tests passed");
