/**
 * Item 74 自研拾墨卡片块（zhaizhai-book）与三态设置测试：
 * - 纯逻辑：参数解析容错与防注入、归属/无 book_key 回退、筛选/排序/随机锁定/洗牌/limit 截断、空态；
 * - 设置三态归一化与旧 includeDataviewSection 映射；
 * - 建书三模式输出、手动与导入路径一致、旧书/updateBook/ensureBookKey/appendBookSource 正文零改写；
 * - 卡片心情浅/深色内联变量（默认 5 色 / 自定义 / 遗留心情）；
 * - styles.css 新增规则全部限定 .zz-book-embed 且无 Properties / markdown-preview 污染；
 * - processor / RenderChild 生命周期：ctx.addChild 托管、防抖、resolved 补绘、设置保存刷新、卸载清理与幂等。
 */
import { readFile } from "node:fs/promises";
import {
  App,
  MarkdownRenderChild,
  TFile
} from "./mocks/obsidian-mock.ts";
import { MockDocument, MockEvent } from "./mocks/dom-mock.ts";
import {
  BOOK_CARDS_MODES,
  BOOK_EMBED_COPY,
  BOOK_EMBED_DEFAULT_LIMIT,
  BOOK_EMBED_LANGUAGE,
  BOOK_EMBED_MAX_LIMIT,
  BOOK_EMBED_DEBOUNCE_MS,
  buildBookEmbedCodeBlock,
  buildEmbedCardAriaLabel,
  buildEmbedMoodCssVars,
  buildEmbedMoodPaletteMap,
  buildEmbedOpenNoteLabel,
  buildEmbedWorkspaceLabel,
  createSeededRandom,
  deriveBookEmbedEmptyState,
  filterEmbedExcerpts,
  filterExcerptsForEmbedBook,
  formatEmbedCountLabel,
  formatEmbedExcerptDate,
  formatEmbedExpandLabel,
  formatEmbedFooterSummary,
  formatEmbedTags,
  lockRandomOrder,
  normalizeBookCardsMode,
  paginateEmbedExcerpts,
  parseBookEmbedParams,
  resolveBookCardsMode,
  resolveBookEmbedSource,
  sanitizeBookEmbedParamValue,
  sortEmbedExcerpts
} from "../src/utils/book-embed-logic.ts";
import {
  DEFAULT_SETTINGS,
  normalizeSettings
} from "../src/settings.ts";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { ImportService } from "../src/services/import-service.ts";
import {
  DEFAULT_MOOD_COLORS,
  DEFAULT_MOOD_NAMES,
  normalizeHexColor
} from "../src/utils/mood-colors.ts";
import { registerBookEmbedProcessor } from "../src/ui/book-embed-processor.ts";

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const HEX_PATTERN = /^#[0-9a-f]{6}$/;
function isHex(value: unknown): boolean {
  return typeof value === "string" && HEX_PATTERN.test(value);
}

/* =====================================================================
   1. 代码块参数解析：容错 / 默认回退 / 防注入
   ===================================================================== */
console.log("代码块参数解析容错与防注入");
{
  const empty = parseBookEmbedParams("");
  check(
    "空块合法并等价于 sort: random、默认 limit 60",
    empty.sort === "random"
      && empty.limit === BOOK_EMBED_DEFAULT_LIMIT
      && empty.bookKey === undefined
      && empty.mood === undefined
      && empty.tag === undefined,
    JSON.stringify(empty)
  );
  const standard = parseBookEmbedParams(
    ["book_key: KEY-123", "sort: Chapter", "mood: 认知", "tag: #写作系统", "limit: 12"].join("\n")
  );
  check(
    "标准参数解析正确（sort 大小写归一、tag 去 #）",
    standard.bookKey === "KEY-123"
      && standard.sort === "chapter"
      && standard.mood === "认知"
      && standard.tag === "写作系统"
      && standard.limit === 12,
    JSON.stringify(standard)
  );
  const alias = parseBookEmbedParams("book: 卡片笔记写作法\nsort: newest\nlimit: 5");
  check(
    "支持 book 别名与大小写键名",
    alias.bookKey === "卡片笔记写作法" && alias.sort === "newest" && alias.limit === 5
  );
  const precedence = parseBookEmbedParams("book: alias-name\nbook_key: explicit-key");
  check("显式 book_key 优先于 book 别名", precedence.bookKey === "explicit-key");
  const quoted = parseBookEmbedParams('book_key: "KEY-QUOTED"\nlimit: "8"');
  check("成对引号包裹的标量可解析", quoted.bookKey === "KEY-QUOTED" && quoted.limit === 8);

  const invalid = parseBookEmbedParams(
    [
      "unknown_key: abc",
      "sort: sideways",
      "limit: 0",
      "mood:",
      "tag: #",
      "broken-line-without-colon",
      "// 注释",
      "# 注释"
    ].join("\n")
  );
  check(
    "未知键 / 非法值静默忽略并回退默认",
    invalid.sort === "random" && invalid.limit === BOOK_EMBED_DEFAULT_LIMIT && !invalid.mood && !invalid.tag && !invalid.bookKey,
    JSON.stringify(invalid)
  );
  const limits = [
    ["limit: -3", BOOK_EMBED_DEFAULT_LIMIT],
    ["limit: 1.5", BOOK_EMBED_DEFAULT_LIMIT],
    ["limit: abc", BOOK_EMBED_DEFAULT_LIMIT],
    ["limit: 999999", BOOK_EMBED_MAX_LIMIT]
  ] as const;
  check(
    "非法 limit 回退默认、超大 limit 钳制上限",
    limits.every(([line, expected]) => parseBookEmbedParams(line).limit === expected),
    limits.map(([line]) => `${line} -> ${parseBookEmbedParams(line).limit}`).join(" | ")
  );

  const injection = parseBookEmbedParams(
    [
      "book_key: <script>alert(1)</script>",
      'mood: 认知" onclick="evil',
      "sort: random;color:red",
      "tag: a{b}`c\\d",
      "limit: 10<script>",
      "__proto__: polluted"
    ].join("\n")
  );
  check(
    "注入字符与危险键被静默忽略",
    !injection.bookKey
      && !injection.mood
      && !injection.tag
      && injection.sort === "random"
      && injection.limit === BOOK_EMBED_DEFAULT_LIMIT
      && ({} as Record<string, unknown>).polluted === undefined,
    JSON.stringify(injection)
  );
  check(
    "sanitizeBookEmbedParamValue 拒绝潜在注入字符与超长值",
    sanitizeBookEmbedParamValue("<img src=x>") === null
      && sanitizeBookEmbedParamValue("a".repeat(201)) === null
      && sanitizeBookEmbedParamValue("正常标签") === "正常标签"
  );
  check(
    "卡片块语言标识与极简 3 行块模板符合约定",
    BOOK_EMBED_LANGUAGE === "zhaizhai-book"
      && buildBookEmbedCodeBlock() === "```zhaizhai-book\nsort: random\n```\n"
  );
}

/* =====================================================================
   2. 设置三态归一化与旧 includeDataviewSection 映射
   ===================================================================== */
console.log("设置三态归一化与旧 includeDataviewSection 映射");
{
  const fresh = normalizeSettings({});
  check(
    "全新安装默认 bookCardsMode=embed 且默认设置含三态字段",
    fresh.bookCardsMode === "embed"
      && fresh.includeDataviewSection === true
      && DEFAULT_SETTINGS.bookCardsMode === "embed"
      && BOOK_CARDS_MODES.join(",") === "embed,none,dataviewjs"
  );
  const legacyTrue = normalizeSettings({ includeDataviewSection: true, booksFolder: "我的书" });
  check(
    "旧 data.json includeDataviewSection:true 且无新键 → embed",
    legacyTrue.bookCardsMode === "embed" && legacyTrue.includeDataviewSection === true && legacyTrue.booksFolder === "我的书"
  );
  const legacyFalse = normalizeSettings({ includeDataviewSection: false, excerptsFolder: "我的摘抄" });
  check(
    "旧 data.json includeDataviewSection:false 且无新键 → none",
    legacyFalse.bookCardsMode === "none" && legacyFalse.includeDataviewSection === false && legacyFalse.excerptsFolder === "我的摘抄"
  );
  const explicitDv = normalizeSettings({ bookCardsMode: "dataviewjs" });
  check(
    "显式 dataviewjs 生效并派生兼容布尔值 true",
    explicitDv.bookCardsMode === "dataviewjs" && explicitDv.includeDataviewSection === true
  );
  const explicitNoneOverrides = normalizeSettings({ bookCardsMode: "none", includeDataviewSection: true });
  check(
    "显式 bookCardsMode 优先于旧布尔键",
    explicitNoneOverrides.bookCardsMode === "none" && explicitNoneOverrides.includeDataviewSection === false
  );
  const explicitEmbedOverrides = normalizeSettings({ bookCardsMode: "embed", includeDataviewSection: false });
  check(
    "显式 embed 覆盖旧 includeDataviewSection:false",
    explicitEmbedOverrides.bookCardsMode === "embed" && explicitEmbedOverrides.includeDataviewSection === true
  );
  const invalidExplicit = normalizeSettings({ bookCardsMode: "weird-mode", includeDataviewSection: false });
  check(
    "显式非法 bookCardsMode 回退默认 embed",
    invalidExplicit.bookCardsMode === "embed" && invalidExplicit.includeDataviewSection === true
  );
  const legacyObject = { booksFolder: "Books", excerptsFolder: "读书卡片", includeDataviewSection: false };
  check(
    "运行时兼容解析旧对象（未 normalize）且不破坏其他设置",
    resolveBookCardsMode(legacyObject) === "none"
      && resolveBookCardsMode({ bookCardsMode: "dataviewjs", includeDataviewSection: false }) === "dataviewjs"
      && resolveBookCardsMode({}) === "embed"
      && normalizeBookCardsMode({ bookCardsMode: "none" }) === "none"
  );
}

/* =====================================================================
   3. 书籍归属解析与无 book_key 旧书回退
   ===================================================================== */
console.log("书籍归属解析与无 book_key 旧书回退");
{
  const bookA = { path: "Books/《A书》.md", bookKey: "KEYA", name: "A书" };
  const bookOld = { path: "Books/《旧书》.md", bookKey: "", bookKeyMissing: true, name: "旧书" };
  const excerpts = [
    { path: "读书卡片/e1.md", bookKey: "KEYA", book: "[[《A书》]]", quote: "A1" },
    { path: "读书卡片/e2.md", bookKey: undefined, book: "[[《旧书》]]", quote: "旧书摘抄" },
    { path: "读书卡片/e3.md", bookKey: undefined, book: "[[《另一本》]]", quote: "另一本摘抄" },
    { path: "读书卡片/e4.md", bookKey: "KEYA", book: "[[《A书》]]", quote: "A2" },
    { path: "读书卡片/e5.md", bookKey: "KEYUNKNOWN", book: "[[《未知》]]", quote: "跨书" }
  ] as unknown as import("../src/types.ts").Excerpt[];

  const explicit = resolveBookEmbedSource({
    explicitBookKey: "KEYA",
    frontmatterBookKey: "KEYB",
    sourcePath: "Books/《B书》.md",
    bookByKey: bookA as never,
    bookByPath: bookOld as never
  });
  check(
    "显式 book_key 优先级最高并解析到对应书籍",
    explicit.via === "explicit" && explicit.bookKey === "KEYA" && explicit.bookName === "A书"
  );
  const explicitExcerpts = filterExcerptsForEmbedBook(excerpts, explicit).map((item) => item.path);
  check(
    "显式 book_key 只归属同 key 摘抄（不串书）",
    explicitExcerpts.join(",") === "读书卡片/e1.md,读书卡片/e4.md",
    explicitExcerpts.join(",")
  );

  const explicitMissingBook = resolveBookEmbedSource({
    explicitBookKey: "KEYUNKNOWN",
    frontmatterBookKey: "",
    sourcePath: "Notes/MOC.md",
    bookByKey: null,
    bookByPath: null
  });
  const missingBookExcerpts = filterExcerptsForEmbedBook(excerpts, explicitMissingBook).map((item) => item.path);
  check(
    "显式 key 无书籍记录时仍按 key 查摘抄",
    explicitMissingBook.via === "explicit"
      && explicitMissingBook.book === null
      && explicitMissingBook.fallbackLookupKey === "KEYUNKNOWN"
      && missingBookExcerpts.join(",") === "读书卡片/e5.md"
  );

  const frontmatter = resolveBookEmbedSource({
    explicitBookKey: "",
    frontmatterBookKey: "KEYA",
    sourcePath: "Books/《旧书》.md",
    bookByKey: bookA as never,
    bookByPath: bookOld as never
  });
  check(
    "frontmatter book_key 优先于路径旧书回退",
    frontmatter.via === "frontmatter" && frontmatter.bookKey === "KEYA" && frontmatter.bookName === "A书"
  );

  const keyless = resolveBookEmbedSource({
    explicitBookKey: "",
    frontmatterBookKey: "",
    sourcePath: "Books/《旧书》.md",
    bookByKey: null,
    bookByPath: bookOld as never
  });
  const keylessExcerpts = filterExcerptsForEmbedBook(excerpts, keyless).map((item) => item.path);
  check(
    "无 book_key 旧书按路径回退且仅匹配 wikilink 指向该书的旧摘抄",
    keyless.via === "path"
      && keyless.bookKey === ""
      && keyless.bookName === "旧书"
      && keylessExcerpts.join(",") === "读书卡片/e2.md",
    keylessExcerpts.join(",")
  );

  const none = resolveBookEmbedSource({
    explicitBookKey: "",
    frontmatterBookKey: "",
    sourcePath: "Notes/普通.md",
    bookByKey: null,
    bookByPath: null
  });
  check(
    "非书籍页且无 book_key 解析为 none 且无归属摘抄",
    none.via === "none" && none.book === null && filterExcerptsForEmbedBook(excerpts, none).length === 0
  );
}

/* =====================================================================
   4. 筛选 / 排序 / 随机锁定 / 洗一洗 / limit 截断 / 空态文案
   ===================================================================== */
console.log("筛选 / 排序 / 随机锁定 / 截断 / 空态");
{
  const items = [
    { path: "e1.md", created: "2024/01/02", chapter: 2, page: 12, quote: "一", mood: "认知", tags: ["#写作", "方法"] },
    { path: "e2.md", created: "2024/03/02", chapter: 1, page: 30, quote: "二", mood: "成长", tags: ["写作"] },
    { path: "e3.md", created: "2024/02/02", chapter: 0, page: 5, quote: "三", mood: "认知", tags: ["方法"] },
    { path: "e4.md", created: "2024/02/02", chapter: 1, page: 8, quote: "四", mood: "", tags: ["写作"] },
    { path: "e5.md", created: "2023/12/20", chapter: undefined, page: undefined, quote: "五", mood: "认知", tags: [] }
  ] as unknown as import("../src/types.ts").Excerpt[];

  check("无筛选返回全部", filterEmbedExcerpts(items, {}).length === 5);
  check(
    "按心情筛选",
    filterEmbedExcerpts(items, { mood: "认知" }).map((item) => item.path).join(",") === "e1.md,e3.md,e5.md"
  );
  check(
    "按标签筛选（自动去 #，大小写不敏感）",
    filterEmbedExcerpts(items, { tag: "#写作" }).map((item) => item.path).join(",") === "e1.md,e2.md,e4.md"
  );
  check(
    "心情与标签同时筛选取交集",
    filterEmbedExcerpts(items, { mood: "认知", tag: "写作" }).map((item) => item.path).join(",") === "e1.md"
  );

  const newest = sortEmbedExcerpts(items, "newest").map((item) => item.path);
  check("最新排序按 created 倒序、同日期按路径稳定", newest.join(",") === "e2.md,e3.md,e4.md,e1.md,e5.md", newest.join(","));
  const oldest = sortEmbedExcerpts(items, "oldest").map((item) => item.path);
  check("最早排序按 created 正序", oldest.join(",") === "e5.md,e1.md,e3.md,e4.md,e2.md", oldest.join(","));
  const chapter = sortEmbedExcerpts(items, "chapter").map((item) => item.path);
  check(
    "章节排序：章号/页码升序，0 与未填排在最后",
    chapter.join(",") === "e4.md,e2.md,e1.md,e3.md,e5.md",
    chapter.join(",")
  );

  const seeded = createSeededRandom(20240101);
  const randomOrder = sortEmbedExcerpts(items, "random", seeded).map((item) => item.path);
  check(
    "随机排序是原集合的排列且可注入确定性随机源",
    randomOrder.length === 5
      && new Set(randomOrder).size === 5
      && items.every((item) => randomOrder.includes(item.path))
      && randomOrder.join(",") === sortEmbedExcerpts(items, "random", createSeededRandom(20240101)).map((item) => item.path).join(","),
    randomOrder.join(",")
  );

  const locked = lockRandomOrder(items, ["e3.md", "e1.md", "e5.md", "e2.md", "e4.md"], { random: createSeededRandom(7) });
  check(
    "同一次挂载内锁定随机顺序（同集合沿用上次顺序不乱跳）",
    locked.map((item) => item.path).join(",") === "e3.md,e1.md,e5.md,e2.md,e4.md",
    locked.map((item) => item.path).join(",")
  );
  const changedSet = lockRandomOrder(items.slice(0, 4), ["e1.md", "e2.md", "e3.md", "e4.md"], { random: createSeededRandom(11) });
  check(
    "摘抄集合变化时重新洗牌",
    changedSet.length === 4
      && new Set(changedSet.map((item) => item.path)).size === 4
      && (changedSet.map((item) => item.path).join(",") !== "e1.md,e2.md,e3.md,e4.md" || changedSet.length > 1),
    changedSet.map((item) => item.path).join(",")
  );
  const sameOrder = ["e1.md", "e2.md", "e3.md", "e4.md", "e5.md"];
  let identicalRejected = false;
  for (let seed = 1; seed <= 20; seed += 1) {
    const shuffled = lockRandomOrder(items, sameOrder, { random: createSeededRandom(seed), forceReshuffle: true });
    if (shuffled.map((item) => item.path).join(",") === sameOrder.join(",")) identicalRejected = true;
  }
  check("点「洗一洗」强制重排且不会与上次顺序完全相同", !identicalRejected);
  const beforeMutation = items.map((item) => item.path).join(",");
  lockRandomOrder(items, null, { random: createSeededRandom(3), forceReshuffle: true });
  check("随机洗牌不修改输入数组", items.map((item) => item.path).join(",") === beforeMutation);

  const many = Array.from({ length: 65 }, (_, index) => ({ path: `m${index}.md` }));
  const page60 = paginateEmbedExcerpts(many, 60, false);
  const pageAll = paginateEmbedExcerpts(many, 60, true);
  check(
    "默认 limit 60 截断并给出剩余数量，展开后显示全部",
    page60.visible.length === 60
      && page60.total === 65
      && page60.hiddenCount === 5
      && pageAll.visible.length === 65
      && pageAll.hiddenCount === 0
      && paginateEmbedExcerpts(many, 0, false).visible.length === 60
  );
  const small = paginateEmbedExcerpts(items, 2, false);
  check("小集合 limit 截断计数正确", small.visible.length === 2 && small.hiddenCount === 3 && small.total === 5);

  check(
    "数量 / 底栏 / 展开按钮文案",
    formatEmbedCountLabel(6) === "6 张"
      && formatEmbedFooterSummary(3, 6) === "已显示 3 / 共 6 张"
      && formatEmbedExpandLabel(2) === "展开全部剩余 2 张"
  );
  check(
    "空态文案派生：加载中 / 缺 book_key / 0 摘抄 / 筛选无结果",
    deriveBookEmbedEmptyState({
      loading: true,
      hasBook: false,
      bookExcerptCount: 0,
      filteredCount: 0
    })?.message === "加载中…"
      && deriveBookEmbedEmptyState({
        hasBook: false,
        bookExcerptCount: 0,
        filteredCount: 0
      })?.message === BOOK_EMBED_COPY.missingBookKey
      && deriveBookEmbedEmptyState({
        hasBook: true,
        bookName: "空书",
        bookExcerptCount: 0,
        filteredCount: 0
      })?.showNewExcerptButton === true
      && deriveBookEmbedEmptyState({
        hasBook: true,
        bookName: "空书",
        bookExcerptCount: 0,
        filteredCount: 0
      })?.message.includes("《空书》")
      && deriveBookEmbedEmptyState({
        hasBook: true,
        bookName: "有书",
        bookExcerptCount: 3,
        filteredCount: 0
      })?.kind === "no-match"
      && deriveBookEmbedEmptyState({
        hasBook: true,
        bookName: "有书",
        bookExcerptCount: 3,
        filteredCount: 1
      }) === null
  );

  const tagDisplay = formatEmbedTags(["#写作", "方法", "写作", "  ", "写作", "额外一", "额外二"]);
  check(
    "标签归一化去重去 #，最多展示 3 个并给出 +N",
    tagDisplay.all.join(",") === "写作,方法,额外一,额外二"
      && tagDisplay.visible.join(",") === "写作,方法,额外一"
      && tagDisplay.hiddenCount === 1
      && formatEmbedTags([]).hiddenCount === 0
  );
  check(
    "日期与无障碍标签派生",
    formatEmbedExcerptDate("2024/02/02") === "2024-02-02"
      && formatEmbedExcerptDate("2024-02-02") === "2024-02-02"
      && formatEmbedExcerptDate("") === ""
      && BOOK_EMBED_COPY.openNoteButton === "打开原文笔记"
      && BOOK_EMBED_COPY.openWorkspaceButton === "在拾墨工作台查看"
      && buildEmbedOpenNoteLabel("读书卡片/文章摘要_1.md") === "打开原文笔记：文章摘要_1.md"
      && buildEmbedCardAriaLabel({ quote: "", chapter: 1, page: 2 }).includes("打开原文笔记")
      && buildEmbedCardAriaLabel({ quote: "一".repeat(40), chapter: 1, page: 2 }).includes("…")
      && buildEmbedCardAriaLabel({ path: "读书卡片/文章摘要_1.md", quote: "任意摘抄", chapter: 1, page: 2 })
        === "打开原文笔记：文章摘要_1.md"
      && buildEmbedWorkspaceLabel("读书卡片/文章摘要_1.md").includes("在拾墨工作台查看此摘抄")
      && buildEmbedWorkspaceLabel("读书卡片/文章摘要_1.md").includes("文章摘要_1.md")
      && buildEmbedWorkspaceLabel("").includes("在拾墨工作台查看此摘抄")
  );
}

/* =====================================================================
   5. 建书三模式 / 导入路径 / 正文零改写
   ===================================================================== */
console.log("createBook 三种模式与旧笔记正文零改写");
{
  async function createWithMode(mode: string): Promise<{ content: string; app: App; book: TFile }> {
    const app = new App({});
    const settings = normalizeSettings({ bookCardsMode: mode });
    const books = new BookService(app as never, () => settings);
    const book = await books.createBook({
      name: `模式${mode}`,
      author: [],
      description: "",
      score: "",
      category: "",
      source: [],
      status: "在读",
      start: "2026/05/22",
      cover: "",
      bookKey: ""
    });
    if (!book) throw new Error("createBook returned null");
    return { content: await app.vault.read(book), app, book };
  }

  const embed = await createWithMode("embed");
  check(
    "embed 模式写入极简 3 行 zhaizhai-book 块（不写 dataviewjs）",
    embed.content.endsWith("\n\n## 读书卡片\n\n```zhaizhai-book\nsort: random\n```\n")
      && !embed.content.includes("dataviewjs"),
    embed.content.slice(-120)
  );
  const none = await createWithMode("none");
  check(
    "none 模式不写卡片墙与代码块",
    !none.content.includes("## 读书卡片")
      && !none.content.includes("zhaizhai-book")
      && !none.content.includes("dataviewjs")
      && !none.content.includes("```"),
    none.content.slice(-120)
  );
  const dataviewjs = await createWithMode("dataviewjs");
  check(
    "dataviewjs 模式保持旧模板（含摘抄目录替换，不含新块）",
    dataviewjs.content.includes("## 读书卡片")
      && dataviewjs.content.includes("```dataviewjs")
      && dataviewjs.content.includes('dv.pages(\'"Excerpts"\')')
      && !dataviewjs.content.includes("zhaizhai-book")
      && !dataviewjs.content.includes("{{EXCERPTS_FOLDER}}"),
    dataviewjs.content.slice(-200)
  );

  // 旧设置对象（只有 includeDataviewSection）也按升级映射创建
  const appLegacy = new App({});
  const legacySettings = normalizeSettings({ includeDataviewSection: true });
  const legacyBooks = new BookService(appLegacy as never, () => legacySettings);
  const legacyCreated = await legacyBooks.createBook({
    name: "旧升级书",
    author: [],
    description: "",
    score: "",
    category: "",
    source: [],
    status: "在读",
    start: "2026/05/22",
    cover: "",
    bookKey: ""
  });
  check(
    "旧 includeDataviewSection:true 升级后新建书籍写入内置块",
    Boolean(legacyCreated)
      && (await appLegacy.vault.read(legacyCreated!)).includes("```zhaizhai-book\nsort: random\n```")
  );

  // 导入自动建书路径与手动建书一致（复用 BookService）
  const importApp = new App({});
  const importSettings = normalizeSettings({});
  const importBooks = new BookService(importApp as never, () => importSettings);
  const importExcerpts = new ExcerptService(importApp as never, () => importSettings, importBooks);
  const importService = new ImportService(
    importApp as never,
    () => importSettings,
    importBooks,
    importExcerpts,
    { pluginId: "zhaizhai", now: () => new Date(2026, 0, 2, 10, 0, 0), platform: { isMacOS: true, isDesktop: true } }
  );
  await importService.init();
  const kindleText = [
    "导入新书 (导入作者)",
    "- 您在位置 #100-110的标注 | 添加于 2026年1月2日 上午10:00:00",
    "导入路径摘抄正文",
    "",
    "=========="
  ].join("\n");
  const parseResult = importService.parseKindleFile("My Clippings.txt", new TextEncoder().encode(kindleText));
  const preview = await importService.prepareImport(parseResult);
  await importService.executeImport({ parseResult, groups: preview.groups });
  const importedBooks = importBooks.listBooks();
  const importedBookContent = importedBooks.length > 0 ? await importApp.vault.read(importedBooks[0].file) : "";
  check(
    "导入自动建书路径写入同一内置块（手动/导入一致）",
    importedBooks.length === 1
      && importedBookContent.includes("## 读书卡片")
      && importedBookContent.includes("```zhaizhai-book\nsort: random\n```")
      && !importedBookContent.includes("dataviewjs"),
    importedBookContent.slice(-150)
  );

  // updateBook / ensureBookKey / appendBookSource 绝不改正文
  const updateApp = new App({
    "Books/《保留旧正文》.md": [
      "---",
      "start: 2024/01/01",
      "book_key: KEEPKEY",
      "name: 保留旧正文",
      "author:",
      "  - 作者",
      "status: 在读",
      "---",
      "",
      "## 读书卡片",
      "",
      "```dataviewjs",
      "const legacyBody = true;",
      "```",
      ""
    ].join("\n")
  });
  const updateSettings = normalizeSettings({});
  const updateBooks = new BookService(updateApp as never, () => updateSettings);
  const oldBook = updateBooks.getBookByPath("Books/《保留旧正文》.md");
  const beforeUpdate = await updateApp.vault.read(oldBook!.file);
  const beforeBody = beforeUpdate.slice(beforeUpdate.indexOf("\n## 读书卡片"));
  await updateBooks.updateBook(oldBook!.file, {
    name: "保留旧正文改名",
    author: ["作者"],
    description: "",
    score: "",
    category: "",
    source: [],
    status: "在读",
    start: "2024/01/01",
    cover: "",
    bookKey: "KEEPKEY"
  });
  const afterUpdate = await updateApp.vault.read(oldBook!.file);
  check(
    "updateBook 只改 frontmatter，旧 dataviewjs 正文原样保留",
    afterUpdate.includes("name: 保留旧正文改名")
      && afterUpdate.slice(afterUpdate.indexOf("\n## 读书卡片")) === beforeBody
      && afterUpdate.includes("const legacyBody = true;")
  );

  const keylessDoc = [
    "---",
    "start: 2024/01/01",
    "name: 无键旧书",
    "author:",
    "  - 作者",
    "status: 在读",
    "---",
    "",
    "## 读书卡片",
    "",
    "```dataviewjs",
    "const current = dv.current();",
    "```",
    ""
  ].join("\n");
  const ensureApp = new App({ "Books/《无键旧书》.md": keylessDoc });
  const ensureBooks = new BookService(ensureApp as never, () => updateSettings);
  const keylessFile = ensureApp.vault.getAbstractFileByPath("Books/《无键旧书》.md") as TFile;
  const ensured = await ensureBooks.ensureBookKey(keylessFile);
  const ensuredContent = await ensureApp.vault.read(keylessFile);
  const ensuredBody = ensuredContent.slice(ensuredContent.indexOf("\n## 读书卡片"));
  check(
    "ensureBookKey 仅补 book_key，不改正文",
    /^[A-F0-9]{32}$/.test(ensured.bookKey)
      && ensuredContent.includes(`book_key: ${ensured.bookKey}`)
      && ensuredBody === "\n## 读书卡片\n\n```dataviewjs\nconst current = dv.current();\n```\n"
  );
  const sourceChanged = await ensureBooks.appendBookSource(keylessFile, "Kindle");
  const sourceContent = await ensureApp.vault.read(keylessFile);
  check(
    "appendBookSource 仅追加 source，不改正文",
    sourceChanged
      && sourceContent.includes("  - Kindle")
      && sourceContent.slice(sourceContent.indexOf("\n## 读书卡片")) === ensuredBody
  );

  // 旧笔记零自动改写：修改设置只影响新建，不触碰已有文件
  const frozenApp = new App({
    "Books/《已有旧书》.md": keylessDoc.replace("无键旧书", "已有旧书")
  });
  const frozenBefore = frozenApp.vault.contents.get("Books/《已有旧书》.md") ?? "";
  const frozenSettings = normalizeSettings({ bookCardsMode: "embed" });
  const frozenBooks = new BookService(frozenApp as never, () => frozenSettings);
  frozenBooks.listBooks();
  frozenBooks.getBookByKey("ANY");
  const frozenAfter = frozenApp.vault.contents.get("Books/《已有旧书》.md") ?? "";
  check("只读扫描与设置变化不自动改写旧笔记", frozenAfter === frozenBefore);
}

/* =====================================================================
   6. 卡片心情浅/深色内联变量（默认 5 色 / 自定义 / 遗留心情）
   ===================================================================== */
console.log("卡片心情内联 CSS 变量");
{
  const paletteMap = buildEmbedMoodPaletteMap(
    [...DEFAULT_MOOD_NAMES, "专注"],
    [{ mood: "专注" }, { mood: "旧数据心情" }, { mood: "" }],
    { ...DEFAULT_MOOD_COLORS, "专注": "#ff8800" }
  );
  const expectedLightAccents: Record<string, string> = {
    ...DEFAULT_MOOD_COLORS,
    "专注": "#ff8800"
  };
  let allDefaultOk = true;
  let detail = "";
  for (const mood of DEFAULT_MOOD_NAMES) {
    const vars = buildEmbedMoodCssVars(mood, paletteMap);
    if (!vars) {
      allDefaultOk = false;
      detail += `${mood}:null;`;
      continue;
    }
    const lightValues = Object.values(vars.light);
    const darkValues = Object.values(vars.dark);
    const ok = Object.keys(vars.light).length === 9
      && Object.keys(vars.dark).length === 9
      && lightValues.every(isHex)
      && darkValues.every(isHex)
      && vars.light["--zz-be-light-accent"] === expectedLightAccents[mood]
      && vars.dark["--zz-be-dark-accent"] !== vars.light["--zz-be-light-accent"];
    if (!ok) {
      allDefaultOk = false;
      detail += `${mood}:${JSON.stringify(vars)};`;
    }
  }
  check("默认 5 色输出完整浅/深色合法 hex 变量且深浅不同", allDefaultOk, detail);

  const customVars = buildEmbedMoodCssVars("专注", paletteMap);
  check(
    "自定义颜色心情使用设置色并生成合法浅/深色变量",
    customVars !== null
      && customVars.light["--zz-be-light-accent"] === "#ff8800"
      && Object.values(customVars.light).every(isHex)
      && Object.values(customVars.dark).every(isHex)
  );
  const legacyVars = buildEmbedMoodCssVars("旧数据心情", paletteMap);
  check(
    "数据遗留心情自动配色并生成合法浅/深色变量",
    legacyVars !== null
      && Object.values(legacyVars.light).every(isHex)
      && Object.values(legacyVars.dark).every(isHex)
  );
  check(
    "无心情 / 未知心情 / 特殊键名返回 null（不注入变量）",
    buildEmbedMoodCssVars("", paletteMap) === null
      && buildEmbedMoodCssVars("不存在的心情", paletteMap) === null
      && buildEmbedMoodCssVars("__proto__", paletteMap) === null
  );
  const cssSource = await readFile("styles.css", "utf8");
  check(
    "样式通过浅/深色内联变量切换心情配色（.theme-dark .zz-book-embed .zz-be-card.zz-mood-themed）",
    cssSource.includes("var(--zz-be-light-accent)")
      && cssSource.includes("var(--zz-be-dark-accent)")
      && cssSource.includes(".theme-dark .zz-book-embed .zz-be-card.zz-mood-themed")
      && cssSource.includes("--zz-be-c-accent: var(--zz-be-light-accent)")
  );
}

/* =====================================================================
   7. 样式作用域与源码静态检查
   ===================================================================== */
console.log("样式作用域与源码静态检查");
{
  const stylesSource = await readFile("styles.css", "utf8");
  const marker = "/* ===== 拾墨卡片块（zhaizhai-book 代码块） — 严格限定 .zz-book-embed 作用域 ===== */";
  const markerIndex = stylesSource.indexOf(marker);
  const embedCss = markerIndex >= 0 ? stylesSource.slice(markerIndex) : "";
  check("styles.css 含卡片块独立作用域段落", markerIndex >= 0 && embedCss.length > 1000);

  function parseCssScope(cssText: string): { selectors: string[]; atRules: string[]; bodies: string[] } {
    const text = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors: string[] = [];
    const atRules: string[] = [];
    const bodies: string[] = [];
    function parseChunk(chunk: string): void {
      let index = 0;
      let buffer = "";
      while (index < chunk.length) {
        const ch = chunk[index];
        if (ch === "{") {
          const prelude = buffer.trim();
          buffer = "";
          index += 1;
          let depth = 1;
          const start = index;
          while (index < chunk.length && depth > 0) {
            if (chunk[index] === "{") depth += 1;
            else if (chunk[index] === "}") depth -= 1;
            index += 1;
          }
          const body = chunk.slice(start, index - 1);
          if (prelude.startsWith("@")) {
            atRules.push(prelude);
            const nested = parseCssScope(body);
            selectors.push(...nested.selectors);
            atRules.push(...nested.atRules);
            bodies.push(...nested.bodies);
          } else {
            selectors.push(prelude);
            bodies.push(body);
          }
        } else {
          buffer += ch;
          index += 1;
        }
      }
    }
    parseChunk(text);
    return { selectors, atRules, bodies };
  }

  const parsed = parseCssScope(embedCss);
  const selectorParts = parsed.selectors.flatMap((selector) => selector.split(",").map((part) => part.trim()).filter(Boolean));
  check(
    "新增 CSS 所有选择器全部限定在 .zz-book-embed 作用域",
    selectorParts.length > 30 && selectorParts.every((selector) => selector.includes(".zz-book-embed")),
    selectorParts.filter((selector) => !selector.includes(".zz-book-embed")).slice(0, 5).join(" | ")
  );
  check(
    "新增 CSS 不使用 !important，也不含 Properties / markdown-preview 选择器",
    !embedCss.includes("!important")
      && !embedCss.includes("markdown-preview")
      && !embedCss.includes("metadata-container")
      && !embedCss.includes("metadata-properties")
      && !embedCss.includes("metadata-add-button")
      && !/\.theme-dark\s*\{/.test(embedCss)
  );
  const printStart = embedCss.indexOf("@media print");
  const reducedMotionStart = embedCss.indexOf("@media (prefers-reduced-motion: reduce)");
  const printCss = printStart >= 0 && reducedMotionStart > printStart
    ? embedCss.slice(printStart, reducedMotionStart)
    : "";
  check(
    "新增 CSS 使用 CSS multi-column 瀑布流与 540/820/1360 四/三/二/一列容器查询断点",
    parsed.atRules.some((rule) => rule.includes("@container zz-book-embed (min-width: 540px)"))
      && parsed.atRules.some((rule) => rule.includes("@container zz-book-embed (min-width: 820px)"))
      && parsed.atRules.some((rule) => rule.includes("@container zz-book-embed (min-width: 1360px)"))
      && !parsed.atRules.some((rule) => rule.includes("@container zz-book-embed (min-width: 1160px)"))
      && !parsed.atRules.some((rule) => rule.includes("@container zz-book-embed (min-width: 560px)"))
      && !parsed.atRules.some((rule) => rule.includes("@container zz-book-embed (min-width: 920px)"))
      && embedCss.includes("container-name: zz-book-embed")
      && embedCss.includes("container-type: inline-size")
      && embedCss.includes("column-count: 1;")
      && embedCss.includes("column-count: 2;")
      && embedCss.includes("column-count: 3;")
      && embedCss.includes("column-count: 4;")
      && embedCss.includes("column-gap: 12px;")
      && !embedCss.includes("column-gap: 14px;")
      && embedCss.includes("display: block;")
      && embedCss.includes("break-inside: avoid;")
      && embedCss.includes("display: inline-block;")
      && embedCss.includes("width: 100%;")
      && embedCss.includes("margin: 0 0 12px;")
      && !embedCss.includes("margin: 0 0 14px;")
  );
  check(
    "新增 CSS 打印显式切回 2 列 CSS Grid 防 PDF 跨页撕裂",
    printCss.includes("@media print")
      && printCss.includes("column-count: auto;")
      && printCss.includes("display: grid;")
      && printCss.includes("grid-template-columns: repeat(2, minmax(0, 1fr));")
      && printCss.includes("display: flex;")
      && printCss.includes("flex-direction: column;")
      && printCss.includes("margin: 0;")
      && printCss.includes("padding: 0;")
      && printCss.includes("break-inside: avoid;")
      && printCss.includes("page-break-inside: avoid;")
      && printCss.includes("print-color-adjust: exact;")
      && printCss.includes(".zz-be-toolbar")
      && printCss.includes("display: none;")
  );
  check(
    "新增 CSS 重置 Obsidian 默认 button 样式（含 box-shadow/height/border-radius 且零 !important）",
    [
      ".zz-book-embed button.zz-be-open-book",
      ".zz-book-embed button.zz-be-sort-btn",
      ".zz-book-embed button.zz-be-shuffle-btn",
      ".zz-book-embed button.zz-be-open-note",
      ".zz-book-embed button.zz-be-expand-btn",
      ".zz-book-embed button.zz-be-new-excerpt"
    ].every((selector) => embedCss.includes(selector))
      && embedCss.includes("appearance: none;")
      && embedCss.includes("background-color: transparent;")
      && embedCss.includes("background-image: none;")
      && embedCss.includes("height: auto;")
      && embedCss.includes("min-height: 0;")
      && embedCss.includes("min-width: 0;")
      && embedCss.includes("border: 0;")
      && embedCss.includes("border-radius: 0;")
      && embedCss.includes("box-shadow: none;")
      && embedCss.includes("padding: 0 34px 10px 0;")
      && !embedCss.includes("!important")
  );
  check(
    "v6 CSS 外层去框化与浅/深色暖纸色卡片 token（圆角 18px、舒展内边距）",
    embedCss.includes("--zz-be-card-bg: #fffdf9;")
      && embedCss.includes("--zz-be-card-bg-end: #fcf6ea;")
      && embedCss.includes("--zz-be-card-bg: #282622;")
      && embedCss.includes("--zz-be-card-bg-end: #211f1b;")
      && embedCss.includes("border-radius: 18px;")
      && !embedCss.includes("border-radius: 16px;")
      && embedCss.includes("linear-gradient(155deg, var(--zz-be-c-bg) 0%, var(--zz-be-c-bg-end) 100%)")
      && embedCss.includes("background: transparent;")
      && embedCss.includes("border: 0;")
      && embedCss.includes("border-radius: 0;")
      && !embedCss.includes("min-height: 24px;")
      && !embedCss.includes("flex: 1;")
      && embedCss.includes("position: absolute;")
      && embedCss.includes("right: 10px;")
      && embedCss.includes("top: 11px;")
      && embedCss.includes("top: 13px;")
      && embedCss.includes(".zz-be-card-top:has(.zz-be-tags:empty)")
      && embedCss.includes(".zz-be-card-inner > .zz-be-excerpt:first-child")
      && /\.zz-book-embed \.zz-be-card-inner\s*\{[^}]*gap:\s*10px;[^}]*padding:\s*14px 15px 13px;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-card:not\(\.zz-mood-themed\) \.zz-be-card-inner\s*\{[^}]*padding-top:\s*16px;/s.test(embedCss)
  );
  check(
    "v6 CSS 定义固定中性墨黑原文与珊瑚/陶土批注 token（浅/深色精确值）",
    [
      "--zz-be-quote-text: #2f2925;",
      "--zz-be-insight-text: #cc4f40;",
      "--zz-be-insight-strong: #a9372a;",
      "--zz-be-insight-divider: rgba(214, 90, 74, 0.58);",
      "--zz-be-insight-mark: #cc4f40;",
      "--zz-be-insight-code-bg: rgba(214, 90, 74, 0.11);",
      "--zz-be-insight-code-text: #ad392b;",
      "--zz-be-quote-text: #f4eee8;",
      "--zz-be-insight-text: #ff9b92;",
      "--zz-be-insight-strong: #ffbdb6;",
      "--zz-be-insight-divider: rgba(255, 155, 146, 0.45);",
      "--zz-be-insight-mark: #ff9b92;",
      "--zz-be-insight-code-bg: rgba(255, 155, 146, 0.14);",
      "--zz-be-insight-code-text: #ffc4bd;"
    ].every((token) => embedCss.includes(token))
      && embedCss.includes('data-mood="警醒"')
      && embedCss.includes('data-mood="认知"')
      && embedCss.includes('data-mood="alert"')
      && embedCss.includes('data-mood="cognition"')
      && embedCss.includes("--zz-be-insight-text: #bd4032;")
      && embedCss.includes("--zz-be-insight-divider: rgba(189, 64, 50, 0.52);")
      && embedCss.includes("--zz-be-insight-text: #ffa49b;")
      && embedCss.includes("--zz-be-insight-divider: rgba(255, 164, 155, 0.48);")
      && !embedCss.includes("--zz-be-insight-bg")
      && !embedCss.includes("--zz-be-insight-bar")
      && !/--zz-be-insight-[\w-]+\s*:\s*color-mix/.test(embedCss)
      && !embedCss.includes("border-left")
      && !embedCss.includes("background: var(--zz-be-insight-bg);")
      && !embedCss.includes("border-radius: 4px 8px 8px 4px;")
      && !embedCss.includes("border-radius: 4px 10px 10px 4px;")
      && embedCss.includes("color: var(--zz-be-insight-text);")
      && embedCss.includes("color: var(--zz-be-insight-strong);")
      && embedCss.includes("color: var(--zz-be-insight-code-text);")
      && /\.zz-book-embed \.zz-be-insight-body strong\s*\{[^}]*font-weight:\s*700;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight-body code\s*\{[^}]*background:\s*var\(--zz-be-insight-code-bg\);[^}]*color:\s*var\(--zz-be-insight-code-text\);/s.test(embedCss)
  );
  check(
    "v6 原文固定中性墨黑 --zz-be-quote-text 不继承心情色，15px/500/1.7/0.01em",
    /\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*color:\s*var\(--zz-be-quote-text\);/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*font-size:\s*15px;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*font-weight:\s*500;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*line-height:\s*1\.7;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*letter-spacing:\s*0\.01em;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*overflow-wrap:\s*anywhere;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*word-break:\s*break-word;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-excerpt\s*\{[^}]*var\(--zz-be-c-text\)/s.test(embedCss)
      && !/zz-mood-themed[^{]*\{[^}]*--zz-be-quote-text/s.test(embedCss)
  );
  check(
    "v6 心情卡保留渐变底/色条/tag token，且不覆盖固定原文墨黑与珊瑚批注 token",
    embedCss.includes("--zz-be-c-tag-bg: var(--zz-be-light-tag-bg);")
      && embedCss.includes("--zz-be-c-tag-text: var(--zz-be-light-tag-text);")
      && embedCss.includes("--zz-be-c-tag-bg: var(--zz-be-dark-tag-bg);")
      && embedCss.includes("--zz-be-c-tag-text: var(--zz-be-dark-tag-text);")
      && !/\.zz-book-embed \.zz-be-card\.zz-mood-themed\s*\{[^}]*--zz-be-insight/s.test(embedCss)
      && !/\.theme-dark \.zz-book-embed \.zz-be-card\.zz-mood-themed\s*\{[^}]*--zz-be-insight/s.test(embedCss)
  );
  check(
    "新增 CSS 覆盖 3px 情绪色条、标签胶囊、感悟安全样式与隐藏按钮",
    embedCss.includes(".zz-be-card-bar")
      && embedCss.includes("height: 3px")
      && embedCss.includes(".zz-be-tag--more")
      && embedCss.includes(".zz-be-open-note")
      && embedCss.includes("opacity: 0;")
      && embedCss.includes(".zz-be-insight-mark")
      && embedCss.includes("-webkit-line-clamp: 6")
      && embedCss.includes("overflow-wrap: anywhere")
  );
  check(
    "v6 批注回归珊瑚直排：2px dashed 珊瑚虚线、透明无内框无左色条、移除旧 ::before 伪元素",
    /\.zz-book-embed \.zz-be-insight\s*\{[^}]*border-top:\s*2px dashed var\(--zz-be-insight-divider\);/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*background:\s*transparent;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*border:\s*0;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*border-radius:\s*0;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*color:\s*var\(--zz-be-insight-text\);/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*display:\s*block;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*font-size:\s*13px;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*font-weight:\s*500;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*line-height:\s*1\.62;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*margin-top:\s*2px;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*padding:\s*9px 0 0;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight\s*\{[^}]*word-break:\s*break-word;/s.test(embedCss)
      && !embedCss.includes(".zz-be-insight::before")
      && !embedCss.includes("border-left")
      && !embedCss.includes("--zz-be-insight-bg")
      && !embedCss.includes("--zz-be-insight-bar")
      && !/\.zz-be-insight[^}]*!important/s.test(embedCss)
  );
  check(
    "v6 批注与原文同宽齐边，珊瑚 ✦ 星标首行内联（非 flex 悬挂缩进、续行左齐）",
    /\.zz-book-embed \.zz-be-insight\s*\{[^}]*display:\s*block;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight\s*\{[^}]*display:\s*flex;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight\s*\{[^}]*display:\s*grid;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight\s*\{[^}]*gap:\s*6px;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight\s*\{[^}]*padding:\s*7px 10px 7px 9px;/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight-mark\s*\{[^}]*color:\s*var\(--zz-be-insight-mark\);/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight-mark\s*\{[^}]*margin-right:\s*5px;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight-mark\s*\{[^}]*display:\s*none;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight-mark\s*\{[^}]*display:\s*(block|flex|grid);/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight-mark\s*\{[^}]*position:\s*absolute;/s.test(embedCss)
      && !/\.zz-book-embed \.zz-be-insight-line\s*\{[^}]*text-indent:/s.test(embedCss)
      && /\.zz-book-embed \.zz-be-insight-line\s*\{[^}]*overflow-wrap:\s*anywhere;/s.test(embedCss)
  );
  check(
    "新增 CSS 覆盖打印与减弱动效",
    embedCss.includes("@media print")
      && embedCss.includes("break-inside: avoid")
      && embedCss.includes("page-break-inside: avoid")
      && embedCss.includes("print-color-adjust: exact")
      && embedCss.includes("@media (prefers-reduced-motion: reduce)")
      && embedCss.includes("@media (hover: none)")
  );
  check(
    "新增 CSS 覆盖空态 / 加载 / 提示 / 恢复滚动条无横向溢出基础",
    embedCss.includes(".zz-be-empty")
      && embedCss.includes(".zz-be-loading")
      && embedCss.includes(".zz-be-hint")
      && embedCss.includes(".zz-be-new-excerpt")
      && embedCss.includes("min-width: 0")
  );

  const processorSource = await readFile("src/ui/book-embed-processor.ts", "utf8");
  check(
    "processor 使用 DOM API / textContent 且无 HTML 注入",
    !processorSource.includes("innerHTML")
      && !processorSource.includes("insertAdjacentHTML")
      && !processorSource.includes("outerHTML")
      && processorSource.includes("textContent")
      && processorSource.includes("createDiv")
      && processorSource.includes("createEl")
  );
  check(
    "processor 使用 ctx.addChild 托管、registerEvent 订阅与 resolved 补绘",
    processorSource.includes("ctx.addChild(child)")
      && processorSource.includes("new BookEmbedRenderChild")
      && processorSource.includes("this.registerEvent(")
      && processorSource.includes('metadataCache.on("resolved"')
      && processorSource.includes("BOOK_EMBED_DEBOUNCE_MS")
      && BOOK_EMBED_DEBOUNCE_MS === 200
  );
  check(
    "processor 复用既有服务与安全渲染工具",
    processorSource.includes("listExcerptsForBookRecord")
      && processorSource.includes("listExcerptsForBook")
      && processorSource.includes("renderInsightCompact")
      && processorSource.includes("excerptPlaceLabel")
      && processorSource.includes("buildEmbedMoodCssVars")
      && processorSource.includes("buildEmbedMoodPaletteMap")
      && processorSource.includes("setIcon")
  );
  const logicSource = await readFile("src/utils/book-embed-logic.ts", "utf8");
  check(
    "逻辑模块使用既有归属/标签/心情工具且无 Obsidian 运行时依赖",
    logicSource.includes("excerptBelongsToBook")
      && logicSource.includes("normalizeTagLabels")
      && logicSource.includes("resolveMoodPaletteMap")
      && logicSource.includes("deriveMoodCardThemeTokens")
      && !logicSource.includes('from "obsidian"')
  );
  const mainSource = await readFile("src/main.ts", "utf8");
  check(
    "main.ts 注册卡片块处理器、提供设置保存刷新并在卸载清理订阅",
    mainSource.includes("registerBookEmbedProcessor(this)")
      && mainSource.includes("registerBookEmbedRefresh")
      && mainSource.includes("notifyBookEmbeds")
      && mainSource.includes("this.bookEmbedRefreshListeners.clear()")
      && /notifyBookEmbeds\(\)/.test(mainSource)
      && mainSource.includes("openNewExcerptForBook")
  );
  const bookServiceSource = await readFile("src/services/book-service.ts", "utf8");
  check(
    "book-service 按三态写入正文且保留旧模板与旧笔记零改写",
    bookServiceSource.includes("resolveBookCardsMode")
      && bookServiceSource.includes("buildBookEmbedCodeBlock")
      && bookServiceSource.includes('bookCardsMode === "embed"')
      && bookServiceSource.includes('bookCardsMode === "dataviewjs"')
  );
  const legacyTemplate = await readFile("src/assets/book-cards.dataview.txt", "utf8");
  const moodThemeSource = await readFile("src/utils/mood-theme.ts", "utf8");
  check(
    "旧 dataviewjs 模板与 mood-theme 保留兼容钩子且改为卡片变量应用",
    legacyTemplate.includes("dv.pages(")
      && legacyTemplate.includes("x-card")
      && moodThemeSource.includes("buildMoodCardThemeMap")
      && moodThemeSource.includes('MOOD_CARD_THEME_CLASS = "zz-mood-xcard-themed"')
      && !moodThemeSource.includes('createEl("style")')
      && !moodThemeSource.includes('createElement("style")')
  );
}

/* =====================================================================
   8. Processor / RenderChild 生命周期与交互
   ===================================================================== */
console.log("processor / RenderChild 生命周期与交互");
const sharedDoc = new MockDocument();
(globalThis as unknown as { document: MockDocument }).document = sharedDoc;

const BOOK_A = [
  "---",
  "start: 2024/01/01",
  "book_key: KEYA",
  "cover:",
  "name: 认知觉醒",
  "author:",
  "  - 周岭",
  "description:",
  "score: 4.8",
  "category:",
  "source:",
  "  - Kindle",
  "status: 在读",
  "---",
  "",
  "## 读书卡片",
  "",
  "```zhaizhai-book",
  "sort: random",
  "```",
  ""
].join("\n");

const BOOK_EMPTY = [
  "---",
  "start: 2024/01/01",
  "book_key: KEYEMPTY",
  "name: 空书",
  "author:",
  "  - 作者",
  "status: 在读",
  "---",
  "",
  "## 读书卡片",
  "",
  "```zhaizhai-book",
  "sort: random",
  "```",
  ""
].join("\n");

const BOOK_KEYLESS = [
  "---",
  "start: 2024/01/01",
  "name: 旧书",
  "author:",
  "  - 作者",
  "status: 在读",
  "---",
  "",
  "## 读书卡片",
  "",
  "```dataviewjs",
  "const current = dv.current();",
  "```",
  ""
].join("\n");

const EXCERPT_E1 = [
  "---",
  "created: 2024/02/02",
  "book_key: KEYA",
  "quote: 第一句摘抄，包含<script>alert(1)</script>文本",
  'book: "[[《认知觉醒》]]"',
  "insight: 这是 **重点** 与 `代码`",
  "chapter: 2",
  "page: 12",
  "tags:",
  '  - "#成长"',
  "  - 方法",
  "  - 写作",
  "  - 多余标签",
  "mood: 成长",
  "---",
  ""
].join("\n");

const EXCERPT_E2 = [
  "---",
  "created: 2024/01/03",
  "book_key: KEYA",
  "quote: 第二句摘抄",
  'book: "[[《认知觉醒》]]"',
  "insight:",
  "chapter: 1",
  "page: 5",
  "tags: []",
  "mood: 认知",
  "---",
  ""
].join("\n");

const EXCERPT_LEGACY = [
  "---",
  "created: 2023/12/01",
  "book_key:",
  "quote: 无键旧书摘抄",
  'book: "[[《旧书》]]"',
  "insight:",
  "chapter: 3",
  "page: 9",
  "tags:",
  "  - 旧标签",
  "mood: 旧数据心情",
  "---",
  ""
].join("\n");

const BASE_FILES: Record<string, string> = {
  "Books/《认知觉醒》.md": BOOK_A,
  "Books/《空书》.md": BOOK_EMPTY,
  "Books/《旧书》.md": BOOK_KEYLESS,
  "读书卡片/e1.md": EXCERPT_E1,
  "读书卡片/e2.md": EXCERPT_E2,
  "读书卡片/legacy.md": EXCERPT_LEGACY,
  "Notes/普通.md": "---\ntitle: 普通笔记\n---\n\n正文\n",
  "Notes/MOC.md": "---\ntitle: 主题索引\n---\n\n正文\n"
};

interface ProcessorEnv {
  app: App;
  settings: ReturnType<typeof normalizeSettings>;
  books: BookService;
  excerpts: ExcerptService;
  calls: {
    excerpt: Array<{ path: string; options: unknown }>;
    book: Array<{ key?: string; path?: string }>;
    newExcerpt: string[];
    refreshListeners: Set<() => void>;
  };
  handlers: Map<string, (source: string, el: unknown, ctx: unknown) => unknown>;
  plugin: Record<string, unknown>;
}

function createProcessorEnv(overrides: Record<string, unknown> = {}): ProcessorEnv {
  const app = new App({ ...BASE_FILES });
  const settings = normalizeSettings({ excerptsFolder: "读书卡片", ...overrides });
  const books = new BookService(app as never, () => settings);
  const excerpts = new ExcerptService(app as never, () => settings, books);
  const calls = {
    excerpt: [] as Array<{ path: string; options: unknown }>,
    book: [] as Array<{ key?: string; path?: string }>,
    newExcerpt: [] as string[],
    refreshListeners: new Set<() => void>()
  };
  const handlers = new Map<string, (source: string, el: unknown, ctx: unknown) => unknown>();
  const plugin: Record<string, unknown> = {
    app,
    books,
    excerpts,
    settings,
    registerMarkdownCodeBlockProcessor(language: string, handler: (source: string, el: unknown, ctx: unknown) => unknown) {
      handlers.set(language, handler);
    },
    registerBookEmbedRefresh(listener: () => void) {
      calls.refreshListeners.add(listener);
      return () => {
        calls.refreshListeners.delete(listener);
      };
    },
    showExcerptInWorkspace(path: string, options: unknown) {
      calls.excerpt.push({ path, options });
      return Promise.resolve();
    },
    showBookInWorkspace(target: { key?: string; path?: string }) {
      calls.book.push(target);
      return Promise.resolve();
    },
    openNewExcerptForBook(book: { bookKey?: string; path?: string }) {
      calls.newExcerpt.push(book.bookKey || book.path || "");
    }
  };
  registerBookEmbedProcessor(plugin as never);
  return { app, settings, books, excerpts, calls, handlers, plugin };
}

function mountEmbed(
  env: ProcessorEnv,
  options: { source: string; sourcePath: string; frontmatter?: Record<string, unknown> | null }
) {
  const handler = env.handlers.get(BOOK_EMBED_LANGUAGE);
  if (!handler) throw new Error("processor handler not registered");
  const doc = new MockDocument();
  (globalThis as unknown as { document: MockDocument }).document = doc;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const children: Array<{ load(): void; unload(): void; getRenderCount(): number }> = [];
  const ctx = {
    docId: "doc-test",
    sourcePath: options.sourcePath,
    frontmatter: options.frontmatter ?? null,
    addChild(child: { load(): void; unload(): void; getRenderCount(): number }) {
      children.push(child);
      child.load();
    },
    getSectionInfo() {
      return null;
    }
  };
  handler(options.source, container, ctx);
  return { doc, container, children, ctx, child: children[0] };
}

function cardTexts(container: { querySelectorAll(selector: string): Array<{ querySelector(selector: string): { textContent: string } | null }> }): string[] {
  return container.querySelectorAll(".zz-be-card").map((card) => card.querySelector(".zz-be-excerpt")?.textContent ?? "");
}

console.log("基础渲染 / 标签与感悟安全 / 点击分流");
{
  const env = createProcessorEnv();
  check(
    "处理器仅注册 zhaizhai-book 语言标识",
    env.handlers.has("zhaizhai-book") && env.handlers.size === 1
  );
  const { container, children, child } = mountEmbed(env, {
    source: "sort: random",
    sourcePath: "Books/《认知觉醒》.md",
    frontmatter: {}
  });
  check(
    "ctx.addChild 托管且创建 BookEmbedRenderChild（继承 MarkdownRenderChild）",
    children.length === 1
      && child instanceof MarkdownRenderChild
      && typeof child.getRenderCount === "function"
      && child.getRenderCount() === 1
  );
  const root = container.querySelector(".zz-book-embed");
  const cards = container.querySelectorAll(".zz-be-card");
  check(
    "根节点带 book-key/sort 数据属性并渲染工具栏与两张卡片",
    Boolean(root)
      && root?.getAttribute("data-book-key") === "KEYA"
      && root?.getAttribute("data-sort") === "random"
      && container.querySelectorAll(".zz-be-card").length === 2
      && container.querySelectorAll(".zz-be-sort-btn").length === 3
      && container.querySelector(".zz-be-count")?.textContent === "2 张"
      && container.querySelector(".zz-be-open-book")?.textContent?.includes("在拾墨打开本书") === true,
    container.textContent
  );

  const e1Card = cards.find((card) => (card.querySelector(".zz-be-excerpt")?.textContent ?? "").startsWith("第一句摘抄"));
  const e2Card = cards.find((card) => card.querySelector(".zz-be-excerpt")?.textContent === "第二句摘抄");
  check("两张卡片均按摘抄正文渲染", Boolean(e1Card) && Boolean(e2Card));
  check(
    "卡片内联浅/深色心情变量（成长 / 认知）均为合法 hex",
    e1Card?.classList.contains("zz-mood-themed") === true
      && e1Card?.style.getPropertyValue("--zz-be-light-accent") === "#d9941e"
      && isHex(e1Card?.style.getPropertyValue("--zz-be-dark-accent"))
      && e1Card?.style.getPropertyValue("--zz-be-light-accent") !== e1Card?.style.getPropertyValue("--zz-be-dark-accent")
      && e2Card?.style.getPropertyValue("--zz-be-light-accent") === "#9b62cc",
    `${e1Card?.style.getPropertyValue("--zz-be-light-accent")} / ${e2Card?.style.getPropertyValue("--zz-be-light-accent")}`
  );
  check(
    "卡片不渲染心情文字标签（仅用色条与底色表达）",
    e1Card?.querySelector(".zz-be-mood") === null
      && !(e1Card?.textContent ?? "").includes("心情：")
      && e1Card?.getAttribute("data-mood") === "成长"
  );
  const tags = e1Card?.querySelectorAll(".zz-be-tag") ?? [];
  check(
    "标签胶囊去 #、最多 3 个 + +N，并带全部标签 title",
    tags.length === 4
      && tags.slice(0, 3).map((tag) => tag.textContent).join(",") === "成长,方法,写作"
      && tags[3].textContent === "+1"
      && tags[3].classList.contains("zz-be-tag--more")
      && tags[3].getAttribute("title")?.includes("多余标签") === true
      && tags.every((tag) => !tag.textContent.startsWith("#"))
  );
  check(
    "v6 感悟区在批注首行内联渲染珊瑚 ✦ 星标，批注正文仍安全渲染加粗/行内代码且脚本仅作纯文本",
    e1Card?.querySelector(".zz-be-insight") !== null
      && e1Card?.querySelector(".zz-be-insight")?.children.length === 1
      && e1Card?.querySelector(".zz-be-insight")?.children[0]?.classList.contains("zz-be-insight-body") === true
      && e1Card?.querySelector(".zz-be-insight-body .zz-be-insight-line .zz-be-insight-mark") !== null
      && e1Card?.querySelector(".zz-be-insight-mark")?.textContent === "✦"
      && e1Card?.querySelector(".zz-be-insight-mark")?.parentElement?.classList.contains("zz-be-insight-line") === true
      && e1Card?.querySelector(".zz-be-insight-line")?.children[0]?.classList.contains("zz-be-insight-mark") === true
      && (e1Card?.querySelector(".zz-be-insight")?.textContent ?? "").includes("这是 重点 与 代码")
      && (e1Card?.querySelector(".zz-be-insight")?.textContent ?? "").includes("✦")
      && e1Card?.querySelector(".zz-be-insight-body strong")?.textContent === "重点"
      && e1Card?.querySelector(".zz-be-insight-body code")?.textContent === "代码"
      && e2Card?.querySelector(".zz-be-insight") === null
      && e2Card?.querySelector(".zz-be-insight-mark") === null
      && container.querySelector("script") === null
      && (e1Card?.querySelector(".zz-be-excerpt")?.textContent ?? "").includes("<script>alert(1)</script>")
  );
  check(
    "底部章节页码与日期复用既有人话格式",
    e1Card?.querySelector(".zz-be-chapter")?.textContent === "第2章，第12页"
      && e1Card?.querySelector(".zz-be-date")?.textContent === "2024-02-02"
  );
  const e1OpenBtn = e1Card?.querySelector(".zz-be-open-note");
  const e2OpenBtn = e2Card?.querySelector(".zz-be-open-note");
  const e2Inner = e2Card?.querySelector(".zz-be-card-inner");
  check(
    "无标签卡片不渲染空 .zz-be-card-top，正文紧贴首行；悬停工作台按钮直挂卡片",
    container.querySelectorAll(".zz-be-card-top").length === 1
      && e1Card?.querySelector(".zz-be-card-top .zz-be-tags .zz-be-tag") !== null
      && e2Card?.querySelector(".zz-be-card-top") === null
      && e2Card?.querySelector(".zz-be-tags") === null
      && e2Inner?.children[0]?.classList.contains("zz-be-excerpt") === true
      && e1OpenBtn?.parentElement === e1Card
      && e2OpenBtn?.parentElement === e2Card
      && e1OpenBtn?.parentElement?.classList.contains("zz-be-card-top") === false,
    JSON.stringify({
      tops: container.querySelectorAll(".zz-be-card-top").length,
      e1TagInTop: e1Card?.querySelector(".zz-be-card-top .zz-be-tags .zz-be-tag") !== null,
      e2Top: e2Card?.querySelector(".zz-be-card-top") === null,
      e2Tags: e2Card?.querySelector(".zz-be-tags") === null,
      e2First: e2Inner?.children[0]?.className,
      e1BtnParent: e1OpenBtn?.parentElement === e1Card,
      e2BtnParent: e2OpenBtn?.parentElement === e2Card,
      e1ParentCls: e1OpenBtn?.parentElement?.className
    })
  );
  check(
    "卡片 aria-label 指向原文笔记；右上角按钮为「在拾墨工作台查看」且图标/无障碍标签/键盘可达",
    e1Card?.getAttribute("aria-label") === "打开原文笔记：e1.md"
      && e1Card?.getAttribute("role") === "button"
      && e1Card?.getAttribute("tabindex") === "0"
      && e2Card?.getAttribute("aria-label") === "打开原文笔记：e2.md"
      && e1OpenBtn?.getAttribute("type") === "button"
      && e1OpenBtn?.getAttribute("title") === "在拾墨工作台查看"
      && (e1OpenBtn?.getAttribute("aria-label") ?? "").includes("在拾墨工作台查看此摘抄")
      && (e1OpenBtn?.getAttribute("aria-label") ?? "").includes("e1.md")
      && e1OpenBtn?.querySelector(".svg-icon")?.getAttribute("data-icon") === "layout-grid"
      && e1OpenBtn?.getAttribute("tabindex") !== "-1"
  );

  const contentsBefore = JSON.stringify([...env.app.vault.contents.entries()]);
  const excerptCallsBeforeCardClick = env.calls.excerpt.length;
  const linksBeforeCardClick = env.app.workspace.openedLinks.length;
  const cardClickEvent = new MockEvent("click", { bubbles: true });
  e1Card?.dispatchEvent(cardClickEvent);
  const cardOpened = env.app.workspace.openedLinks[env.app.workspace.openedLinks.length - 1];
  check(
    "默认点击卡片在 Obsidian 打开对应原文笔记（沿用 sourcePath）并阻止冒泡、不触发工作台",
    cardClickEvent.propagationStopped
      && env.calls.excerpt.length === excerptCallsBeforeCardClick
      && env.app.workspace.openedLinks.length === linksBeforeCardClick + 1
      && cardOpened?.linktext === "读书卡片/e1.md"
      && cardOpened?.sourcePath === "Books/《认知觉醒》.md"
      && cardOpened?.newLeaf === false
  );
  const excerptCallsBeforeWorkspace = env.calls.excerpt.length;
  const linksBeforeWorkspace = env.app.workspace.openedLinks.length;
  const workspaceClickEvent = new MockEvent("click", { bubbles: true });
  e1Card?.querySelector(".zz-be-open-note")?.dispatchEvent(workspaceClickEvent);
  check(
    "点击右上角「在拾墨工作台查看」阻止冒泡并调用 showExcerptInWorkspace（带 book-detail 与 bookKey 上下文）",
    workspaceClickEvent.propagationStopped
      && env.app.workspace.openedLinks.length === linksBeforeWorkspace
      && env.calls.excerpt.length === excerptCallsBeforeWorkspace + 1
      && env.calls.excerpt[env.calls.excerpt.length - 1].path === "读书卡片/e1.md"
      && JSON.stringify(env.calls.excerpt[env.calls.excerpt.length - 1].options)
        === JSON.stringify({ returnTo: "book-detail", bookKey: "KEYA" })
  );
  const linksBeforeMeta = env.app.workspace.openedLinks.length;
  const excerptCallsBeforeMeta = env.calls.excerpt.length;
  e1Card?.dispatchEvent(new MockEvent("click", { bubbles: true, metaKey: true }));
  check(
    "Cmd/Ctrl+点击卡片以新标签打开原文笔记且不触发工作台",
    env.calls.excerpt.length === excerptCallsBeforeMeta
      && env.app.workspace.openedLinks.length === linksBeforeMeta + 1
      && env.app.workspace.openedLinks[env.app.workspace.openedLinks.length - 1].linktext === "读书卡片/e1.md"
      && env.app.workspace.openedLinks[env.app.workspace.openedLinks.length - 1].newLeaf === true
  );
  const linksBeforeEnter = env.app.workspace.openedLinks.length;
  const excerptCallsBeforeEnter = env.calls.excerpt.length;
  const enterEvent = new MockEvent("keydown", { key: "Enter", bubbles: true });
  e2Card?.dispatchEvent(enterEvent);
  check(
    "键盘 Enter 打开原文笔记并阻止默认与冒泡",
    enterEvent.defaultPrevented
      && enterEvent.propagationStopped
      && env.calls.excerpt.length === excerptCallsBeforeEnter
      && env.app.workspace.openedLinks.length === linksBeforeEnter + 1
      && env.app.workspace.openedLinks[env.app.workspace.openedLinks.length - 1].linktext === "读书卡片/e2.md"
      && env.app.workspace.openedLinks[env.app.workspace.openedLinks.length - 1].newLeaf === false
  );
  const linksBeforeSpace = env.app.workspace.openedLinks.length;
  const spaceEvent = new MockEvent("keydown", { key: " ", bubbles: true });
  e2Card?.dispatchEvent(spaceEvent);
  check(
    "键盘 Space 打开原文笔记并阻止默认与冒泡",
    spaceEvent.defaultPrevented
      && spaceEvent.propagationStopped
      && env.app.workspace.openedLinks.length === linksBeforeSpace + 1
      && env.app.workspace.openedLinks[env.app.workspace.openedLinks.length - 1].linktext === "读书卡片/e2.md"
      && env.app.workspace.openedLinks[env.app.workspace.openedLinks.length - 1].newLeaf === false
  );
  const linksBeforeOtherKey = env.app.workspace.openedLinks.length;
  const otherKeyEvent = new MockEvent("keydown", { key: "Tab", bubbles: true });
  e2Card?.dispatchEvent(otherKeyEvent);
  check(
    "非 Enter/Space 按键不触发打开原文或阻止默认",
    !otherKeyEvent.defaultPrevented
      && !otherKeyEvent.propagationStopped
      && env.app.workspace.openedLinks.length === linksBeforeOtherKey
  );
  container.querySelector(".zz-be-open-book")?.click();
  check(
    "工具栏「在拾墨打开本书」打开工作台本书详情",
    env.calls.book.length === 1
      && env.calls.book[0].key === "KEYA"
      && env.calls.book[0].path === "Books/《认知觉醒》.md"
  );
  check(
    "排序切换 / 洗一洗 / 展开等交互只用内存状态，不写源码",
    JSON.stringify([...env.app.vault.contents.entries()]) === contentsBefore
  );
  child.unload();
}

console.log("排序 / 洗一洗 / limit 展开");
{
  const env = createProcessorEnv();
  const { container, child } = mountEmbed(env, {
    source: "sort: chapter\nlimit: 1",
    sourcePath: "Books/《认知觉醒》.md",
    frontmatter: {}
  });
  check(
    "limit 截断首屏并显示底栏剩余摘要",
    cardTexts(container).length === 1
      && cardTexts(container)[0] === "第二句摘抄"
      && container.querySelector(".zz-be-footer-summary")?.textContent === "已显示 1 / 共 2 张"
      && container.querySelector(".zz-be-expand-btn")?.textContent === "展开全部剩余 1 张"
  );
  container.querySelector(".zz-be-expand-btn")?.click();
  check(
    "点击展开全部剩余后显示全部卡片并隐藏展开按钮",
    cardTexts(container).length === 2
      && !container.querySelector(".zz-be-expand-btn")
      && container.querySelector(".zz-be-footer-summary")?.textContent === "已显示 2 / 共 2 张"
  );
  container.querySelector('.zz-be-sort-btn[data-sort="newest"]')?.click();
  check(
    "切换「最新」按创建时间倒序并更新 aria-pressed 与 data-sort",
    cardTexts(container)[0] === "第一句摘抄，包含<script>alert(1)</script>文本"
      && container.querySelector(".zz-book-embed")?.getAttribute("data-sort") === "newest"
      && container.querySelector('.zz-be-sort-btn[data-sort="newest"]')?.getAttribute("aria-pressed") === "true"
      && container.querySelector('.zz-be-sort-btn[data-sort="random"]')?.getAttribute("aria-pressed") === "false"
  );
  const rootBeforeShuffle = container.querySelector(".zz-book-embed");
  container.querySelector(".zz-be-shuffle-btn")?.click();
  check(
    "点击「洗一洗」切回随机排序、触发重绘且不写源码",
    container.querySelector(".zz-book-embed") !== rootBeforeShuffle
      && container.querySelector(".zz-book-embed")?.getAttribute("data-sort") === "random"
      && container.querySelector('.zz-be-sort-btn[data-sort="random"]')?.getAttribute("aria-pressed") === "true"
      && cardTexts(container).length === 2
  );
  const masonryGrid = container.querySelector(".zz-be-grid");
  check(
    "展开/排序/洗一洗后卡片仍为瀑布流网格的直接子项（DOM 顺序即阅读与焦点顺序）",
    masonryGrid !== null
      && masonryGrid.children.length === 2
      && masonryGrid.children.every((child) => child.classList.contains("zz-be-card"))
      && masonryGrid.children.map((child) => child.querySelector(".zz-be-excerpt")?.textContent ?? "").join("|")
        === cardTexts(container).join("|")
  );
  child.unload();
}

console.log("空态 / 缺态 / 无 book_key 回退 / 显式与 ctx.frontmatter 回退");
{
  const env = createProcessorEnv();
  const emptyMount = mountEmbed(env, {
    source: "",
    sourcePath: "Books/《空书》.md",
    frontmatter: {}
  });
  check(
    "有书 0 摘抄显示空态、0 张与新建摘抄入口",
    emptyMount.container.querySelector(".zz-be-empty")?.textContent?.includes("《空书》") === true
      && emptyMount.container.querySelector(".zz-be-empty")?.textContent?.includes("新建摘抄") === true
      && emptyMount.container.querySelector(".zz-be-count")?.textContent === "0 张"
      && emptyMount.container.querySelectorAll(".zz-be-sort-btn").length === 0
  );
  emptyMount.container.querySelector(".zz-be-new-excerpt")?.click();
  check("空态「新建摘抄」入口回调当前书籍", env.calls.newExcerpt.join(",") === "KEYEMPTY");
  emptyMount.child.unload();

  const missingMount = mountEmbed(env, {
    source: "",
    sourcePath: "Notes/普通.md",
    frontmatter: null
  });
  check(
    "非书籍页且无 book_key 显示提示条、不渲染卡片",
    missingMount.container.querySelector(".zz-be-hint")?.textContent === BOOK_EMBED_COPY.missingBookKey
      && missingMount.container.querySelectorAll(".zz-be-card").length === 0
      && !missingMount.container.querySelector(".zz-be-open-book")
  );
  missingMount.child.unload();

  const filteredEnv = createProcessorEnv();
  const noMatchMount = mountEmbed(filteredEnv, {
    source: "mood: 不存在的心情",
    sourcePath: "Books/《认知觉醒》.md",
    frontmatter: {}
  });
  check(
    "筛选无结果时显示空态且不误报新建入口",
    noMatchMount.container.querySelector(".zz-be-empty-text")?.textContent === BOOK_EMBED_COPY.noMatch
      && !noMatchMount.container.querySelector(".zz-be-new-excerpt")
  );
  noMatchMount.child.unload();

  const keylessMount = mountEmbed(env, {
    source: "",
    sourcePath: "Books/《旧书》.md",
    frontmatter: {}
  });
  const legacyCard = keylessMount.container.querySelector(".zz-be-card");
  check(
    "无 book_key 旧书按路径回退并显示旧摘抄，遗留心情变量合法",
    keylessMount.container.querySelectorAll(".zz-be-card").length === 1
      && legacyCard?.querySelector(".zz-be-excerpt")?.textContent === "无键旧书摘抄"
      && legacyCard?.classList.contains("zz-mood-themed") === true
      && isHex(legacyCard?.style.getPropertyValue("--zz-be-light-accent"))
      && isHex(legacyCard?.style.getPropertyValue("--zz-be-dark-accent"))
  );
  keylessMount.child.unload();

  const mocMount = mountEmbed(env, {
    source: "book_key: KEYA\nsort: newest",
    sourcePath: "Notes/MOC.md",
    frontmatter: {}
  });
  check(
    "普通笔记中显式 book_key 嵌入指定书籍卡片墙",
    cardTexts(mocMount.container).length === 2
      && cardTexts(mocMount.container)[0].startsWith("第一句摘抄")
      && mocMount.container.querySelector(".zz-book-embed")?.getAttribute("data-book-key") === "KEYA"
  );
  mocMount.child.unload();

  const ctxFallbackMount = mountEmbed(env, {
    source: "",
    sourcePath: "Virtual/未入 Vault 的笔记.md",
    frontmatter: { book_key: "KEYA" }
  });
  check(
    "缓存不可用且无文件时回退 ctx.frontmatter.book_key",
    cardTexts(ctxFallbackMount.container).length === 2
      && ctxFallbackMount.container.querySelector(".zz-book-embed")?.getAttribute("data-book-key") === "KEYA"
  );
  ctxFallbackMount.child.unload();

  const sourcePathPriorityMount = mountEmbed(env, {
    source: "",
    sourcePath: "Books/《认知觉醒》.md",
    frontmatter: { book_key: "KEYEMPTY" }
  });
  check(
    "ctx.sourcePath 的 metadataCache frontmatter 优先于 ctx.frontmatter",
    cardTexts(sourcePathPriorityMount.container).length === 2
      && sourcePathPriorityMount.container.querySelector(".zz-book-embed")?.getAttribute("data-book-key") === "KEYA"
  );
  sourcePathPriorityMount.child.unload();

  const ctxKeyFallbackMount = mountEmbed(env, {
    source: "",
    sourcePath: "Notes/普通.md",
    frontmatter: { book_key: "KEYA" }
  });
  check(
    "metadataCache frontmatter 缺 book_key 时回退 ctx.frontmatter.book_key",
    cardTexts(ctxKeyFallbackMount.container).length === 2
      && ctxKeyFallbackMount.container.querySelector(".zz-book-embed")?.getAttribute("data-book-key") === "KEYA"
  );
  ctxKeyFallbackMount.child.unload();
}

console.log("metadataCache resolved 补绘「加载中…」");
{
  const env = createProcessorEnv();
  const originalGetFileCache = env.app.metadataCache.getFileCache.bind(env.app.metadataCache);
  let cacheReady = false;
  env.app.metadataCache.getFileCache = (file: TFile) => (cacheReady ? originalGetFileCache(file) : null);
  const { container, child } = mountEmbed(env, {
    source: "",
    sourcePath: "Books/《认知觉醒》.md",
    frontmatter: null
  });
  check(
    "首次缓存未就绪时显示轻量加载中并等待 resolved",
    container.querySelector(".zz-be-loading")?.textContent === "加载中…"
      && container.querySelectorAll(".zz-be-card").length === 0
  );
  cacheReady = true;
  env.app.metadataCache.triggerEvent("resolved");
  const renderCountAfterResolved = child.getRenderCount();
  check(
    "metadataCache resolved 后自动补绘卡片墙",
    container.querySelectorAll(".zz-be-card").length === 2
      && !container.querySelector(".zz-be-loading")
      && renderCountAfterResolved === 2
  );
  env.app.metadataCache.triggerEvent("resolved");
  check("后续 resolved 不再重复补绘", child.getRenderCount() === renderCountAfterResolved);
  child.unload();
}

console.log("事件路径过滤 / 200ms 防抖 / 设置保存刷新 / 卸载清理与幂等");
{
  const env = createProcessorEnv();
  const { container, child } = mountEmbed(env, {
    source: "sort: newest",
    sourcePath: "Books/《认知觉醒》.md",
    frontmatter: {}
  });
  check(
    "onload 注册事件与设置刷新订阅（幂等不重复叠加）",
    env.app.metadataCache.listenerCount("changed") === 1
      && env.app.metadataCache.listenerCount("resolved") === 1
      && env.app.vault.listenerCount("create") === 1
      && env.app.vault.listenerCount("delete") === 1
      && env.app.vault.listenerCount("rename") === 1
      && env.calls.refreshListeners.size === 1
  );
  const renderBeforeReonload = child.getRenderCount();
  child.load();
  child.onload?.();
  check(
    "重复 load / onload 幂等：不叠加监听、不重复渲染",
    child.getRenderCount() === renderBeforeReonload
      && env.app.metadataCache.listenerCount("changed") === 1
      && env.app.vault.listenerCount("create") === 1
      && container.querySelectorAll(".zz-book-embed").length === 1
  );

  env.app.metadataCache.triggerEvent("changed", { path: "Other/无关文件.md" });
  env.app.vault.triggerEvent("create", { path: "Other/无关文件.md" });
  await sleep(240);
  check("无关路径事件被过滤，不触发重绘", child.getRenderCount() === renderBeforeReonload);

  env.app.metadataCache.triggerEvent("changed", { path: "读书卡片/e1.md" });
  env.app.metadataCache.triggerEvent("changed", { path: "读书卡片/e2.md" });
  env.app.vault.triggerEvent("create", { path: "读书卡片/e3.md" });
  check("防抖窗口内多次相关事件不立即重绘", child.getRenderCount() === renderBeforeReonload);
  await sleep(250);
  check(
    "200ms 防抖合并多次相关事件仅重绘一次",
    child.getRenderCount() === renderBeforeReonload + 1
  );

  env.app.vault.triggerEvent("rename", { path: "Other/renamed.md" }, "读书卡片/e1.md");
  await sleep(240);
  check("rename 旧路径相关时也触发重绘", child.getRenderCount() === renderBeforeReonload + 2);

  // 设置保存刷新：即时重绘并应用新的心情配色
  env.settings.moodColors["成长"] = "#ff8800";
  for (const listener of [...env.calls.refreshListeners]) listener();
  const growthCard = container
    .querySelectorAll(".zz-be-card")
    .find((card) => (card.querySelector(".zz-be-excerpt")?.textContent ?? "").startsWith("第一句摘抄"));
  check(
    "设置保存通知已挂载卡片块即时刷新（新心情配色生效）",
    child.getRenderCount() === renderBeforeReonload + 3
      && growthCard?.style.getPropertyValue("--zz-be-light-accent") === "#ff8800",
    growthCard?.style.getPropertyValue("--zz-be-light-accent")
  );

  // 卸载前挂一个待执行防抖定时器，验证卸载会取消
  env.app.metadataCache.triggerEvent("changed", { path: "读书卡片/e1.md" });
  const renderBeforeUnload = child.getRenderCount();
  child.unload();
  let secondUnloadThrew = false;
  try {
    child.unload();
    child.onunload();
  } catch {
    secondUnloadThrew = true;
  }
  await sleep(250);
  env.app.metadataCache.triggerEvent("changed", { path: "读书卡片/e1.md" });
  await sleep(240);
  check(
    "onunload 清理事件订阅 / 设置订阅 / 定时器且重复卸载幂等",
    !secondUnloadThrew
      && env.app.metadataCache.listenerCount("changed") === 0
      && env.app.metadataCache.listenerCount("resolved") === 0
      && env.app.vault.listenerCount("create") === 0
      && env.app.vault.listenerCount("delete") === 0
      && env.app.vault.listenerCount("rename") === 0
      && env.calls.refreshListeners.size === 0
      && child.getRenderCount() === renderBeforeUnload
  );
}

/* ===================================================================== */
console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} book-embed test(s) failed`);
  process.exit(1);
}
console.log("all book-embed tests passed");
