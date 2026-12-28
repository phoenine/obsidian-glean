/**
 * Item 104 中英文本地化批次 B（主工作台 center-view 与相关界面文案）测试：
 * - 新增 center.* 字典 key 完整、zh/en 一一对应、占位符一致、英文无残留中文与内部术语；
 * - 数据格式不翻译：思考卡片 / 教练点评持久化 Markdown、状态值、默认心情名保持中文；
 * - 英文下工作台关键视图渲染（顶栏/空库欢迎、书架、书籍详情、摘抄详情思考卡与教练点评、
 *   心情与标签聚合总览/钻取、读书统计 KPI 与图表标题），以及切回中文后的文案恢复；
 * - 纯逻辑 helper（聚合面包屑 / 心情提示 / 统计分布 / 月份星期）按 locale 输出；
 * - center-view 源码无残留硬编码界面中文（仅保留 CSS 状态 token 名）。
 */
import { readFile } from "node:fs/promises";
import { App, WorkspaceLeaf } from "./mocks/obsidian-mock.ts";
import { MockDocument, MockElement } from "./mocks/dom-mock.ts";
import { normalizeSettings } from "../src/settings.ts";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { ZhaiZhaiView } from "../src/ui/center-view.ts";
import { zh } from "../src/i18n/zh.ts";
import { en } from "../src/i18n/en.ts";
import { getCurrentLocale, setLanguage, setLanguageFromSettings, t } from "../src/i18n/index.ts";
import { statusLabel, statusOptions, thinkingFieldHint, thinkingFieldLabel } from "../src/i18n/labels.ts";
import { BOOK_STATUS_OPTIONS } from "../src/constants.ts";
import { DEFAULT_MOOD_NAMES } from "../src/utils/mood-colors.ts";
import {
  THINKING_FIELDS,
  parseThinkingCard,
  serializeThinkingCard,
  type ThinkingCard
} from "../src/utils/thinking-card.ts";
import {
  parseCoachReview,
  replaceCoachReview,
  serializeCoachReview,
  type CoachReview
} from "../src/utils/coach-review.ts";
import {
  aggregateMoods,
  exploreBreadcrumbLabel,
  exploreGroupName,
  exploreSelectionForMood,
  exploreSelectionForTag,
  exploreSelectionForUntagged,
  getMoodHint,
  MOOD_UNSET_KEY
} from "../src/utils/explore-logic.ts";
import {
  buildCategoryDistribution,
  buildHeatmap,
  buildMoodDistribution,
  buildStatusDistribution,
  buildWeeklySeries,
  buildYearDistribution,
  statsMonthLabel,
  statsWeekdayName
} from "../src/utils/stats-logic.ts";
import type { Book, Excerpt } from "../src/types.ts";

let failures = 0;
let assertions = 0;

function check(name: string, condition: boolean, detail?: string): void {
  assertions += 1;
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ''}`);
  }
}

const CJK_RE = /[\u4e00-\u9fff]/;

function placeholderSignature(text: string): string {
  return [...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]).sort().join(",");
}

function hasCjk(text: string): boolean {
  return CJK_RE.test(text);
}

function stripUserData(text: string): string {
  let out = text;
  for (const mood of DEFAULT_MOOD_NAMES) out = out.split(mood).join("");
  return out;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 24; i += 1) await Promise.resolve();
}

function resetZh(): void {
  setLanguageFromSettings({ language: "auto" });
  setLanguage("zh");
  setLanguageFromSettings({ language: "auto" });
}

function placeGlobals(doc: MockDocument): void {
  const globals = globalThis as unknown as {
    document: unknown;
    HTMLElement: unknown;
    Option: unknown;
    window: unknown;
  };
  globals.document = doc;
  globals.HTMLElement = MockElement;
  globals.Option = class MockOption {
    text: string;
    textContent: string;
    value: string;
    constructor(text = "", value = "") {
      this.text = String(text);
      this.textContent = String(text);
      this.value = String(value);
    }
  };
  globals.window = doc.defaultView;
}

function bookNote(): string {
  return [
    "---",
    "name: Atomic Habits",
    "book_key: KEYATOM",
    "author:",
    "  - James Clear",
    "category: Habits",
    "source:",
    "  - Kindle",
    "status: 在读",
    "score: 4",
    "start: 2024/02/10",
    "description: A practical guide to habit formation.",
    "---",
    ""
  ].join("\n");
}

function excerptNote(): string {
  const card: ThinkingCard = {
    topic: "Habit loop",
    initial: "Cue and reward",
    kid: "Like brushing teeth",
    gap: "How to design cues",
    analogy: "Compound interest",
    final: "Systems beat goals"
  };
  const review: CoachReview = {
    score: 4,
    praise: "Clear analogy",
    gaps: "Add an example",
    questions: ["What cue triggers you?"]
  };
  return [
    "---",
    "created: 2024/02/10",
    "book_key: KEYATOM",
    "quote: Small habits compound over time.",
    'book: "[[Atomic Habits]]"',
    "insight: |-",
    "  Focus on systems, not goals.",
    "  Track cues daily.",
    "chapter: 2",
    "page: 12",
    "tags:",
    "  - habits",
    "  - focus",
    "mood:",
    "---",
    "",
    serializeThinkingCard(card),
    "",
    serializeCoachReview(review),
    ""
  ].join("\n");
}

function makeFiles(): Record<string, string> {
  return {
    "Books/Atomic Habits.md": bookNote(),
    "Excerpts/excerpt.md": excerptNote()
  };
}

function createView(doc: MockDocument, files: Record<string, string>, language: "zh" | "en") {
  setLanguage(language);
  const app = new App(files);
  // 真实 Obsidian 的 TFile 带 stat.mtime；测试给 mock TFile 补上固定 mtime，保证正文缓存可复用。
  for (const file of app.vault.getFiles()) {
    (file as unknown as { stat: { mtime: number } }).stat = { mtime: 1 };
  }
  const settings = normalizeSettings({ language });
  const books = new BookService(app as never, () => settings);
  const excerpts = new ExcerptService(app as never, () => settings, books);
  let settingsOpened = 0;
  const plugin = {
    app,
    settings,
    books,
    excerpts,
    manifest: { id: "zhaizhai" },
    imports: {
      beginInPluginDelete: (): void => undefined,
      endInPluginDelete: (): void => undefined,
      recordDeletedCard: async (): Promise<void> => undefined
    },
    thinkingAi: {
      recommendAnalogies: async (): Promise<string[]> => [],
      review: async (): Promise<CoachReview> => ({ score: 4, praise: "p", gaps: "g", questions: ["q"] })
    },
    openSettings: async (): Promise<void> => {
      settingsOpened += 1;
    }
  };
  const leaf = new WorkspaceLeaf(app as never);
  const view = new ZhaiZhaiView(leaf as never, plugin as never);
  const container = doc.createElement("div");
  container.appendChild(doc.createElement("div"));
  container.appendChild(doc.createElement("div"));
  view.containerEl = container as unknown as HTMLElement;
  view.render();
  return {
    app,
    settings,
    books,
    excerpts,
    plugin,
    view,
    container,
    root: container.children[1],
    settingsOpened: () => settingsOpened
  };
}

function book(partial: Partial<Book> & Pick<Book, "name">): Book {
  return {
    file: null as unknown as Book["file"],
    path: `Books/${partial.name}.md`,
    bookKey: partial.name,
    author: [],
    source: [],
    excerptCount: 0,
    ...partial
  };
}

function excerpt(partial: Partial<Excerpt> & Pick<Excerpt, "path">): Excerpt {
  return {
    file: null as unknown as Excerpt["file"],
    ...partial
  };
}

/* =====================================================================
   1. 字典完整性：center.* key、占位符、英文无残留中文 / 内部术语
   ===================================================================== */
console.log("center.* 字典完整性与英文约束");
{
  resetZh();
  const zhCenterKeys = Object.keys(zh).filter((key) => key.startsWith("center.")).sort();
  const enCenterKeys = Object.keys(en).filter((key) => key.startsWith("center.")).sort();
  check(
    "新增 center.* 字典 key 在 zh / en 一一对应且数量充足",
    zhCenterKeys.length > 200 && zhCenterKeys.join("\n") === enCenterKeys.join("\n"),
    `zh=${zhCenterKeys.length} en=${enCenterKeys.length}`
  );
  check(
    "center.* 英文文案全部非空且不含中文字符",
    zhCenterKeys.every((key) => {
      const value = en[key as keyof typeof en];
      return typeof value === "string" && value.trim().length > 0 && !hasCjk(value);
    }),
    zhCenterKeys.filter((key) => hasCjk(en[key as keyof typeof en])).join(", ")
  );
  check(
    "center.* zh / en 占位符集合逐 key 一致",
    zhCenterKeys.every((key) => placeholderSignature(zh[key as keyof typeof zh]) === placeholderSignature(en[key as keyof typeof en])),
    zhCenterKeys.filter((key) => placeholderSignature(zh[key as keyof typeof zh]) !== placeholderSignature(en[key as keyof typeof en])).join(", ")
  );
  const forbiddenTerms = ["frontmatter", "callout", "mtime", "schema", "book_key", "zhaizhai-book"];
  const termHits = zhCenterKeys.filter((key) => forbiddenTerms.some((term) => en[key as keyof typeof en].toLowerCase().includes(term)));
  check(
    "center.* 英文文案不含内部实现术语",
    termHits.length === 0,
    termHits.join(", ")
  );
  setLanguage("en");
  check(
    "核心英文标签：导航 / 思考卡 / 教练点评 / 状态 / 统计术语统一",
    t("center.nav.books") === "Bookshelf"
      && t("center.nav.excerpts") === "All excerpts"
      && t("center.nav.explore") === "Moods & tags"
      && t("center.nav.stats") === "Stats"
      && t("center.thinking.title") === "Thinking card"
      && t("center.review.title") === "Coach review"
      && t("center.review.praise") === "Highlights"
      && t("center.review.gaps") === "Go deeper"
      && t("center.review.questions") === "Questions to ponder"
      && t("center.stats.title") === "Reading stats"
  );
  resetZh();
}

/* =====================================================================
   2. 数据格式不翻译 + 纯逻辑 helper 按 locale 输出
   ===================================================================== */
console.log("数据格式不翻译与纯逻辑本地化");
{
  setLanguage("en");
  const card: ThinkingCard = {
    topic: "T",
    initial: "I",
    kid: "K",
    gap: "G",
    analogy: "A",
    final: "F"
  };
  const serializedCard = serializeThinkingCard(card);
  const serializedReview = serializeCoachReview({
    score: 4.5,
    praise: "p",
    gaps: "g",
    questions: ["q"]
  });
  const replaced = replaceCoachReview("# Note\n\nText\n", {
    score: 3.5,
    praise: "p",
    gaps: "g",
    questions: []
  });
  check(
    "en 下思考卡片序列化仍写中文标题与英文 callout 标题（Topic / Initial Understanding 等）",
    serializedCard.startsWith("## 思考卡片")
      && serializedCard.includes("> [!note] Topic")
      && serializedCard.includes("> [!abstract] Initial Understanding")
      && serializedCard.includes("> [!tip] Explanation for a kid")
      && serializedCard.includes("> [!warning] Knowledge Gap")
      && serializedCard.includes("> [!example] Analogy")
      && serializedCard.includes("> [!success] Final Explanation")
  );
  check(
    "en 下思考卡片 parse / serialize 往返一致且字段标题未被翻译",
    JSON.stringify(parseThinkingCard(serializedCard)) === JSON.stringify(card)
      && THINKING_FIELDS.map((field) => field.title).join(",")
        === "Topic,Initial Understanding,Explanation for a kid,Knowledge Gap,Analogy,Final Explanation"
  );
  check(
    "en 下教练点评序列化 / 解析仍使用中文持久化标记（教练点评 / 亮点 / 可再深挖 / 可以想想）",
    serializedReview.startsWith("> [!quote] 教练点评")
      && serializedReview.includes("> **亮点**")
      && serializedReview.includes("> **可再深挖**")
      && serializedReview.includes("> **可以想想**")
      && JSON.stringify(parseCoachReview(serializedReview))
        === JSON.stringify({ score: 4.5, praise: "p", gaps: "g", questions: ["q"] })
      && replaced.includes("> [!quote] 教练点评")
      && parseCoachReview(replaced)?.score === 3.5
  );
  check(
    "en 下显示标签本地化但与持久化格式解耦：Highlights / coach 标题为英文，写入仍为中文",
    t("center.review.praise") === "Highlights"
      && t("center.review.title") === "Coach review"
      && parseCoachReview(serializeCoachReview({ score: 4, praise: t("center.review.praise"), gaps: "", questions: [] }))?.praise
        === "Highlights"
  );
  check(
    "en 下状态值仍保存中文原值，仅显示标签为英文",
    BOOK_STATUS_OPTIONS.join(",") === "在读,读完,想读,搁置"
      && statusLabel("在读") === "Reading"
      && statusOptions().map((option) => `${option.value}:${option.label}`).join(",")
        === "在读:Reading,读完:Finished,想读:Want to read,搁置:Shelved"
      && normalizeSettings({ language: "en" }).defaultStatus === "在读"
  );
  check(
    "en 下默认心情名与数据值不翻译，心情提示 / 未设心情标签本地化",
    DEFAULT_MOOD_NAMES.join(",") === "冷静,警醒,成长,认知,治愈"
      && getMoodHint("治愈") === "Soothe · Accept"
      && getMoodHint("专注") === "Custom mood"
      && aggregateMoods(DEFAULT_MOOD_NAMES, [excerpt({ path: "e.md", mood: "治愈" })], {}).items[4]?.mood === "治愈"
      && aggregateMoods(DEFAULT_MOOD_NAMES, [excerpt({ path: "e.md", mood: "" })], {}).unset.label === "No mood"
  );
  check(
    "en 下思考字段展示标签 / 提示本地化，THINKING_FIELDS 原常量保持中文",
    thinkingFieldLabel("topic") === "Topic"
      && thinkingFieldLabel("initial") === "Initial understanding"
      && thinkingFieldHint("final").includes("explain this passage in full")
      && THINKING_FIELDS.map((field) => field.label).join(",") === "主题,初理解,讲给孩子,知识缺口,类比,最终解释"
  );
  check(
    "en 下聚合面包屑与分组名本地化，心情 / 标签数据原样保留",
    exploreBreadcrumbLabel(exploreSelectionForMood("治愈")) === "Mood · 治愈"
      && exploreBreadcrumbLabel(exploreSelectionForMood(MOOD_UNSET_KEY)) === "Mood · No mood"
      && exploreBreadcrumbLabel(exploreSelectionForTag("focus")) === "Tag · focus"
      && exploreBreadcrumbLabel(exploreSelectionForUntagged()) === "Tag · Untagged"
      && exploreBreadcrumbLabel({ view: "overview", mood: null, tags: [], untagged: false }) === "Moods & tags"
      && exploreGroupName(exploreSelectionForMood(MOOD_UNSET_KEY)) === "No mood"
      && exploreGroupName(exploreSelectionForUntagged()) === "Untagged"
  );
  const statusDist = buildStatusDistribution([
    book({ name: "A", status: "在读" }),
    book({ name: "B", status: "" })
  ]);
  const yearDist = buildYearDistribution([book({ name: "A", start: "2024/02/10" }), book({ name: "B" })]);
  const categoryDist = buildCategoryDistribution([book({ name: "A", category: "Habits" }), book({ name: "B" })], []);
  const moodDist = buildMoodDistribution(DEFAULT_MOOD_NAMES, [excerpt({ path: "e.md", mood: "" })], {});
  const emptyWeeks = buildWeeklySeries(new Map(), new Date(2026, 11, 24), "1m");
  const heat = buildHeatmap(new Map(), new Date(2026, 11, 24), "rolling12m", []);
  check(
    "en 下统计分布标签本地化（状态 key 不变 / 年份 / 分类 / 未设心情 / 当前周 / 星期 / 月份）",
    statusDist.items.map((item) => `${item.key}:${item.label}`).join(",") === "在读:Reading,__unset__:Status not set"
      && yearDist.map((item) => item.label).join(",") === "2024,Year not set"
      && categoryDist.map((item) => item.label).join(",") === "Habits,Uncategorized"
      && moodDist[moodDist.length - 1]?.label === "No mood"
      && emptyWeeks[emptyWeeks.length - 1]?.label === "This week"
      && heat.cells[0]?.weekday === "Mon"
      && heat.monthMarks.some((mark) => mark.label === "Dec 25")
      && statsWeekdayName(4) === "Thu"
      && statsMonthLabel(12) === "Dec"
      && statsMonthLabel(12, 2025) === "Dec 25"
  );
  setLanguage("zh");
  check(
    "zh 下原有逻辑文案保持逐字一致",
    getMoodHint("治愈") === "安抚 · 接纳"
      && getMoodHint("专注") === "自定义心情"
      && exploreBreadcrumbLabel(exploreSelectionForMood("治愈")) === "心情 · 治愈"
      && exploreBreadcrumbLabel(exploreSelectionForMood(MOOD_UNSET_KEY)) === "心情 · 未设心情"
      && exploreBreadcrumbLabel(exploreSelectionForTag("focus")) === "标签 · focus"
      && exploreGroupName(exploreSelectionForUntagged()) === "无标签"
      && statsWeekdayName(0) === "周日"
      && statsMonthLabel(12) === "12月"
      && statsMonthLabel(12, 2025) === "25/12月"
      && buildStatusDistribution([book({ name: "A", status: "在读" })]).items[0]?.label === "在读"
      && buildYearDistribution([book({ name: "A", start: "2024/02/10" })])[0]?.label === "2024 年"
      && buildCategoryDistribution([book({ name: "A", category: "" })], [])[0]?.label === "未分类"
      && buildMoodDistribution(DEFAULT_MOOD_NAMES, [excerpt({ path: "e.md", mood: "" })], {})[5]?.label === "未设心情"
  );
  resetZh();
}

/* =====================================================================
   3. 空库英文渲染：顶栏 / 导航 / 欢迎卡
   ===================================================================== */
console.log("工作台空库英文渲染");
{
  const doc = new MockDocument();
  placeGlobals(doc);
  const empty = createView(doc, {}, "en");
  const text = empty.root.textContent;
  const topbar = empty.root.querySelector(".zz-topbar");
  const navLabels = empty.root.querySelectorAll(".zz-nav-tab").map((tab) => tab.textContent);
  check(
    "en 空库顶栏：Glean 品牌 / 英文导航四 Tab / Import / New book / 设置 aria",
    topbar?.querySelector(".zz-brand-title")?.textContent === "Glean"
      && topbar?.querySelector(".zz-brand-sub")?.textContent === "Read · Excerpt · Reflect"
      && topbar?.querySelector(".zz-nav-tabs")?.getAttribute("aria-label") === "Glean main navigation"
      && navLabels[0] === "Bookshelf0"
      && navLabels[1] === "All excerpts0"
      && navLabels[2] === "Moods & tags"
      && navLabels[3] === "Stats"
      && topbar?.querySelector(".zz-btn-import")?.textContent === "Import"
      && topbar?.querySelector(".zz-btn-import")?.getAttribute("title") === "Import highlights from Kindle / Apple Books"
      && topbar?.querySelector(".zz-topbar-new-book")?.textContent === "New book"
      && !topbar?.textContent?.includes("New excerpt")
      && topbar?.querySelector(".zz-topbar-settings-btn")?.getAttribute("aria-label") === "Open Glean settings",
    `${navLabels.join(" | ")} / ${topbar?.textContent}`
  );
  check(
    "en 空库欢迎卡为英文且整页无残留中文",
    text.includes("Welcome to Glean")
      && text.includes("Import Kindle / Apple Books highlights")
      && text.includes("Add your first book")
      && !hasCjk(text),
    text
  );
  check(
    "en 视图标题 getDisplayText 为 Glean，zh 恢复为拾墨",
    empty.view.getDisplayText() === "Glean"
      && (() => {
        setLanguage("zh");
        const zhText = empty.view.getDisplayText();
        setLanguage("en");
        return zhText === "拾墨";
      })()
  );
  empty.root.querySelector(".zz-brand")?.click();
  check("en 点击品牌回到书架仍触发重渲染", getCurrentLocale() === "en" && Boolean(empty.root.querySelector(".zz-welcome-card")));
}

/* =====================================================================
   4. 书架 / 书籍详情英文渲染
   ===================================================================== */
console.log("书架与书籍详情英文渲染");
{
  const doc = new MockDocument();
  placeGlobals(doc);
  const viewCtx = createView(doc, makeFiles(), "en");
  const root = viewCtx.root;
  const navLabels = root.querySelectorAll(".zz-nav-tab").map((tab) => tab.textContent);
  const chipLabels = root.querySelectorAll(".zz-chip-btn").map((chip) => chip.textContent);
  const chipValues = root.querySelectorAll(".zz-chip-btn").map((chip) => chip.getAttribute("data-status-filter"));
  const bookCard = root.querySelector(".zz-book-card");
  check(
    "en 书架：导航计数 / 统计卡 / 搜索占位符 / 标题 / 状态筛选英文",
    navLabels[0] === "Bookshelf1"
      && navLabels[1] === "All excerpts1"
      && root.querySelector(".zz-stats-card")?.getAttribute("aria-label") === "Reading stats"
      && root.querySelectorAll(".zz-stat").map((stat) => stat.textContent).join("|")
        === "Books1|Reading1|Excerpts1"
      && root.querySelector(".zz-search-wrap input")?.getAttribute("placeholder")
        === "Search title / author / category / year…"
      && root.querySelector(".zz-library-title")?.textContent === "My bookshelf · 1"
      && chipLabels.join(",") === "All,Reading,Finished,Want to read,Shelved"
      && chipValues.join(",") === "all,在读,读完,想读,搁置",
    `${navLabels.join(" | ")} / ${chipLabels.join(" | ")} / ${root.querySelectorAll(".zz-stat").map((s) => s.textContent).join("|")}`
  );
  check(
    "en 书架卡片：状态标签英文、摘抄计数单数、评分 / 年份 / 作者 / 分类英文提示",
    bookCard?.querySelector(".zz-pill")?.textContent === "Reading"
      && bookCard?.querySelector(".zz-excerpt-count")?.textContent === "1 excerpt"
      && bookCard?.querySelector(".zz-rating")?.getAttribute("aria-label") === "Rated 4 out of 5"
      && bookCard?.querySelector(".zz-rating")?.getAttribute("title")?.includes("shown as 4 stars")
      && bookCard?.querySelector(".zz-year-badge")?.getAttribute("title") === "Started reading on 2024/02/10"
      && bookCard?.querySelector(".zz-book-author")?.textContent === "James Clear"
      && bookCard?.querySelector(".zz-cat-badge")?.textContent === "Habits",
    JSON.stringify({
      pill: bookCard?.querySelector(".zz-pill")?.textContent,
      count: bookCard?.querySelector(".zz-excerpt-count")?.textContent,
      ratingAria: bookCard?.querySelector(".zz-rating")?.getAttribute("aria-label"),
      ratingTitle: bookCard?.querySelector(".zz-rating")?.getAttribute("title"),
      yearTitle: bookCard?.querySelector(".zz-year-badge")?.getAttribute("title"),
      author: bookCard?.querySelector(".zz-book-author")?.textContent,
      category: bookCard?.querySelector(".zz-cat-badge")?.textContent
    })
  );
  check(
    "en 书架卡片与界面无残留中文（状态值仍存中文但仅显示 Reading）",
    !hasCjk(root.textContent),
    root.textContent
  );

  (viewCtx.view as unknown as { bookSearch: string }).bookSearch = "zzz";
  viewCtx.view.render();
  check(
    "en 书架筛选无结果：英文空态与重置按钮",
    viewCtx.root.textContent.includes("No matching books.")
      && viewCtx.root.textContent.includes("Reset filters")
  );
  viewCtx.root.querySelectorAll("button").find((button) => button.textContent === "Reset filters")?.click();
  check("en 重置筛选后恢复书架卡片", Boolean(viewCtx.root.querySelector(".zz-book-card")));

  viewCtx.view.openBook({ path: "Books/Atomic Habits.md" });
  const detailRoot = viewCtx.root;
  const crumb = detailRoot.querySelector(".zz-crumb-link");
  const metaKeys = detailRoot.querySelectorAll(".zz-meta-key").map((key) => key.textContent);
  check(
    "en 书籍详情：面包屑 / 返回提示 / 存储徽标 / 操作按钮 / 摘抄区标题与搜索",
    crumb?.textContent === "Bookshelf"
      && crumb?.getAttribute("title") === "Back to Bookshelf"
      && detailRoot.querySelector(".zz-storage-badge")?.getAttribute("title")
        === "Stored in the original note; edits save back automatically"
      && detailRoot.querySelector(".zz-subbar-actions")?.textContent?.includes("Edit book") === true
      && detailRoot.querySelector(".zz-subbar-actions")?.textContent?.includes("New excerpt") === true
      && detailRoot.querySelector(".zz-section-title")?.textContent === "Excerpts (1)"
      && detailRoot.querySelector(".zz-section-head input")?.getAttribute("placeholder")
        === "Search excerpts in this book…"
  );
  check(
    "en 书籍详情信息卡：字段标签 Author / Category / Source / Started / Description 与状态英文",
    metaKeys.join(",") === "Author,Category,Source,Started"
      && detailRoot.querySelector(".zz-meta-row .zz-meta-val")?.textContent === "James Clear"
      && detailRoot.querySelector(".zz-book-hero-status .zz-pill")?.textContent === "Reading"
      && detailRoot.querySelector(".zz-book-desc-label")?.textContent === "Description"
      && detailRoot.querySelector(".zz-book-desc-box .zz-meta-val")?.textContent === "A practical guide to habit formation.",
    JSON.stringify({
      metaKeys,
      author: detailRoot.querySelector(".zz-meta-row .zz-meta-val")?.textContent,
      status: detailRoot.querySelector(".zz-book-hero-status .zz-pill")?.textContent,
      descLabel: detailRoot.querySelector(".zz-book-desc-label")?.textContent,
      desc: detailRoot.querySelector(".zz-book-desc-box .zz-meta-val")?.textContent
    })
  );
  check("en 书籍详情无残留中文", !hasCjk(detailRoot.textContent), detailRoot.textContent);
}

/* =====================================================================
   5. 摘抄详情英文渲染：思考卡片 / 教练点评 / 编辑态 / 中文恢复
   ===================================================================== */
console.log("摘抄详情英文渲染（思考卡与教练点评）");
{
  const doc = new MockDocument();
  placeGlobals(doc);
  const viewCtx = createView(doc, makeFiles(), "en");
  viewCtx.view.openExcerpt("Excerpts/excerpt.md", { returnTo: "books" });
  await flushMicrotasks();
  const root = viewCtx.root;
  const text = root.textContent;
  const infoCard = root.querySelector(".zz-excerpt-hero-card");
  const thinkingCard = root.querySelectorAll(".zz-card-head-title")
    .find((el) => el.textContent?.includes("Thinking card"))
    ?.closest(".zz-card-head")?.parentElement;
  const reviewCard = root.querySelector(".zz-coach-card");
  check(
    "en 摘抄详情：面包屑 / 存储提示 / 上下张 / 删除按钮 / 位置标签 / 感悟小标题",
    root.querySelector(".zz-crumb-current")?.textContent === "Excerpt details"
      && root.querySelector(".zz-storage-badge")?.getAttribute("title")
        === "Saves here write back to this Markdown file automatically"
      && root.querySelector(".zz-subbar-actions")?.getAttribute("title") === null
      && root.querySelectorAll(".zz-subbar-actions .zz-icon-btn").length >= 2
      && root.querySelector(".zz-subbar-actions .zz-btn-danger-ghost")?.textContent === "Delete"
      && root.querySelector(".zz-subbar-actions .zz-btn-danger-ghost")?.getAttribute("title")
        === "Delete this excerpt card"
      && text.includes("Small habits compound over time.")
      && text.includes("Ch. 2, p. 12")
      && text.includes("Reflections & notes")
      && infoCard?.querySelector(".zz-book-link-btn")?.getAttribute("title")
        === "Open this book's details here (without leaving Glean)"
      && infoCard?.querySelector(".zz-book-link-btn")?.textContent === "Atomic Habits"
      && infoCard?.querySelector(".zz-tag")?.getAttribute("title") === "View all excerpts tagged \"habits\""
  );
  check(
    "en 思考卡片：标题 / 状态徽标 / 编辑 aria / 六步标签与内容 / 最终解释标签",
    Boolean(thinkingCard)
      && thinkingCard?.querySelector(".zz-card-head-title")?.textContent?.includes("Thinking card") === true
      && thinkingCard?.querySelector(".zz-mini-badge")?.textContent === "Saved"
      && thinkingCard?.querySelector(".zz-card-head .zz-icon-btn")?.getAttribute("aria-label") === "Edit thinking card"
      && text.includes("Habit loop")
      && text.includes("Initial understanding")
      && text.includes("Explain to a kid")
      && text.includes("Knowledge gap")
      && text.includes("Analogy")
      && text.includes("Compound interest")
      && text.includes("Final explanation")
      && text.includes("Systems beat goals")
  );
  check(
    "en 教练点评：标题 / 星标 aria / 亮点 / 可再深挖 / 可以想想 / 脚注为英文",
    Boolean(reviewCard)
      && reviewCard?.querySelector(".zz-card-head-title")?.textContent?.includes("Coach review") === true
      && reviewCard?.querySelector(".zz-stars")?.getAttribute("aria-label") === "Rated 4 out of 5"
      && reviewCard?.querySelectorAll(".zz-review-tag").map((tag) => tag.textContent).join(",")
        === "Highlights,Go deeper,Questions to ponder"
      && reviewCard?.textContent?.includes("Clear analogy") === true
      && reviewCard?.textContent?.includes("Add an example") === true
      && reviewCard?.textContent?.includes("What cue triggers you?") === true
      && reviewCard?.textContent?.includes("Socratic guidance · never writes for you") === true
      && reviewCard?.textContent?.includes("Saved review") === true
  );
  check(
    "en 摘抄详情整页无残留中文（用户数据为英文）",
    !hasCjk(text),
    text
  );

  // 编辑思考卡片：英文标签 / 占位提示 / 保存与取消
  const currentExcerpt = viewCtx.excerpts.listExcerpts()[0];
  (viewCtx.view as unknown as { toggleThinkingEditing(excerpt: Excerpt): void }).toggleThinkingEditing(currentExcerpt);
  const editingRoot = viewCtx.root;
  const fieldLabels = editingRoot.querySelectorAll(".zz-field-grid .zz-field-label")
    .map((label) => label.textContent);
  const textareas = editingRoot.querySelectorAll(".zz-field-grid textarea");
  check(
    "en 思考卡片编辑态：标签本地化且不重复英文 title，提示 placeholder 英文，保存 / 取消按钮英文",
    fieldLabels.join("|") === "Topic|Initial understanding|Explain to a kid|Knowledge gap|Analogy|Final explanation"
      && textareas.length === 6
      && textareas[0]?.getAttribute("placeholder") === "What is this passage about? Try summing it up in one sentence."
      && textareas[4]?.getAttribute("placeholder") === "What familiar thing is this like? Use an everyday comparison."
      && editingRoot.textContent.includes("Save thinking")
      && editingRoot.textContent.includes("Cancel")
      && !editingRoot.textContent.includes("· Topic")
      && !hasCjk(editingRoot.textContent),
    `${fieldLabels.join(" | ")} / ${editingRoot.textContent}`
  );
  (viewCtx.view as unknown as { toggleThinkingEditing(excerpt: Excerpt): void }).toggleThinkingEditing(currentExcerpt);

  // 语言切回中文并重渲染：既有中文文案与位置格式保持不变
  setLanguage("zh");
  viewCtx.view.render();
  const zhRoot = viewCtx.root;
  check(
    "切回 zh 后重渲染恢复中文：摘抄详情 / 思考卡片 / 教练点评 / 亮点 / 第2章，第12页",
    zhRoot.textContent.includes("摘抄详情")
      && zhRoot.textContent.includes("思考卡片")
      && zhRoot.textContent.includes("教练点评")
      && zhRoot.textContent.includes("亮点")
      && zhRoot.textContent.includes("可再深挖")
      && zhRoot.textContent.includes("可以想想")
      && zhRoot.textContent.includes("第2章，第12页")
      && zhRoot.querySelector(".zz-crumb-current")?.textContent === "摘抄详情",
    zhRoot.textContent
  );
  setLanguage("en");
  viewCtx.view.render();
  check(
    "再次切回 en 后重渲染恢复英文（不缓存文案）",
    viewCtx.root.querySelector(".zz-crumb-current")?.textContent === "Excerpt details"
      && viewCtx.root.textContent.includes("Thinking card")
      && viewCtx.root.textContent.includes("Coach review")
  );
}

/* =====================================================================
   6. 心情与标签聚合英文渲染
   ===================================================================== */
console.log("心情与标签聚合英文渲染");
{
  const doc = new MockDocument();
  placeGlobals(doc);
  const viewCtx = createView(doc, makeFiles(), "en");
  viewCtx.root.querySelector('[data-nav="explore"]')?.click();
  const root = viewCtx.root;
  const text = root.textContent;
  const metricLabels = root.querySelectorAll(".zz-explore-metric-label").map((el) => el.textContent);
  const tagChips = root.querySelectorAll(".zz-tag-chip");
  check(
    "en 聚合总览：概览标题 / 副标题 / 指标单位 / 面板标题 / 提示 / 排序按钮",
    root.querySelector(".zz-explore-summary-title")?.textContent === "Browse across books by mood and tag"
      && root.querySelector(".zz-explore-summary-sub")?.textContent
        === "Look beyond single books and revisit excerpts across your library by mood or topic."
      && metricLabels.join(",") === "excerpt,book,moods,tags"
      && text.includes("Browse by mood")
      && text.includes("Click any mood card to view its excerpts across books")
      && text.includes("No mood · 1")
      && text.includes("Browse by tag · 2")
      && text.includes("Untagged · 0") === false
      && root.querySelectorAll(".zz-seg-btn").map((btn) => btn.textContent).join(",") === "By frequency,By name",
    `${metricLabels.join(" | ")} / ${text}`
  );
  check(
    "en 聚合总览标签：标签 chip 文案与 tooltip 英文 / 心情提示英文（心情名数据保留中文）",
    tagChips.length === 2
      && tagChips.map((chip) => chip.textContent).sort().join(",") === "focus1,habits1"
      && tagChips.every((chip) => chip.getAttribute("title") === "1 excerpt · across 1 book")
      && text.includes("Soothe · Accept")
      && text.includes("Custom mood") === false
  );
  check("en 聚合总览无残留中文（仅允许默认心情名等用户数据）", !hasCjk(stripUserData(text)), stripUserData(text));

  (viewCtx.view as unknown as { openExploreMood(mood: string): void }).openExploreMood(MOOD_UNSET_KEY);
  await flushMicrotasks();
  await flushMicrotasks();
  const drillRoot = viewCtx.root;
  const drillText = drillRoot.textContent;
  check(
    "en 聚合钻取：面包屑 / 未设心情标题 / 计数 / 搜索与筛选 / 卡片计数 / 详情提示",
    drillRoot.querySelector(".zz-crumb-link")?.textContent === "Explore overview"
      && drillRoot.querySelector(".zz-crumb-link")?.getAttribute("title") === "Back to Explore overview"
      && drillRoot.querySelector(".zz-explore-active-title")?.textContent === "No mood"
      && drillRoot.querySelector(".zz-explore-context-meta")?.textContent === "1 excerpt · across 1 book"
      && drillRoot.querySelector(".zz-explore-detail-search input")?.getAttribute("placeholder")
        === "Search within this group by quote / reflection / book…"
      && drillRoot.querySelector(".zz-filter-count")?.textContent === "1 card"
      && drillText.includes("All books (1)")
      && drillText.includes("Newest first")
      && drillText.includes("Cross-book details · click any tag to open its tag view")
      && drillText.includes("Thinking card")
      && drillText.includes("Coach review"),
    drillText
  );
  check("en 聚合钻取无残留中文（仅允许默认心情名等用户数据）", !hasCjk(stripUserData(drillText)), stripUserData(drillText));
}

/* =====================================================================
   7. 读书统计英文渲染
   ===================================================================== */
console.log("读书统计英文渲染");
{
  const doc = new MockDocument();
  placeGlobals(doc);
  const viewCtx = createView(doc, makeFiles(), "en");
  viewCtx.root.querySelector('[data-nav="stats"]')?.click();
  await flushMicrotasks();
  await flushMicrotasks();
  const root = viewCtx.root;
  const text = root.textContent;
  const kpiLabels = root.querySelectorAll(".zz-kpi-head").map((head) => head.children[0]?.textContent ?? "");
  const chartTitles = root.querySelectorAll(".zz-chart-title").map((el) => el.textContent);
  check(
    "en 统计页：标题 / 副标题 / KPI 标题 / 图表标题 / 热力图图例 / 周趋势底部说明",
    root.querySelector(".zz-stats-title")?.textContent === "Reading stats"
      && root.querySelector(".zz-stats-sub")?.textContent
        === "Generated live from your books and excerpts · no extra logging or manual reading-time tracking"
      && kpiLabels.join(",") === "Total excerpts,Books & status,Active days (last 12 months),Thinking card completion"
      && chartTitles.join("|").includes("Weekly excerpt trend")
      && chartTitles.join("|").includes("Activity calendar heatmap")
      && chartTitles.join("|").includes("Book status distribution")
      && chartTitles.join("|").includes("Reading year distribution")
      && chartTitles.join("|").includes("Book category distribution")
      && chartTitles.join("|").includes("Mood distribution")
      && chartTitles.join("|").includes("Thinking cards & coach reviews")
      && chartTitles.join("|").includes("Top 2 tags")
      && text.includes("Grouped by calendar weeks (Mon–Sun)")
      && root.querySelector(".zz-heat-legend")?.textContent?.includes("Less") === true
      && root.querySelector(".zz-heat-legend")?.textContent?.includes("More") === true,
    `${kpiLabels.join(" | ")} / ${chartTitles.join(" | ")}`
  );
  check(
    "en 统计页分布与工具提示为英文：状态 Reading（key 存中文）/ 年份 / 分类 / 未设心情 / 思考六步",
    root.querySelector(".zz-donut-legend")?.textContent?.includes("Reading")
      && root.querySelector(".zz-donut-legend")?.textContent?.includes("book · 100%") === true
      && text.includes("Habits")
      && text.includes("No mood")
      && text.includes("Six-step completion breakdown")
      && root.querySelectorAll(".zz-think-step-row").length === 6
      && root.querySelectorAll(".zz-think-step-label").map((el) => el.textContent).join(",")
        === "Topic,Initial understanding,Explain to a kid,Knowledge gap,Analogy,Final explanation",
    text
  );
  check(
    "en 统计页除用户数据（默认心情名）外无残留中文",
    !hasCjk(stripUserData(text)),
    stripUserData(text)
  );
  setLanguage("zh");
  viewCtx.view.render();
  const zhText = viewCtx.root.textContent;
  check(
    "切回 zh 后统计页重渲染恢复中文：读书统计 / 总摘抄数 / 近 12 月活跃天数 / 每周摘抄趋势 / 心情分布",
    zhText.includes("读书统计")
      && zhText.includes("总摘抄数")
      && zhText.includes("近 12 月活跃天数")
      && zhText.includes("每周摘抄趋势")
      && zhText.includes("心情分布")
      && viewCtx.root.querySelector(".zz-stats-title")?.textContent === "读书统计"
  );
}

/* =====================================================================
   8. 源码与样式约束：无残留硬编码中文 / 窄屏适配作用域
   ===================================================================== */
console.log("源码与样式静态约束");
{
  const source = await readFile("src/ui/center-view.ts", "utf8");
  const offending = source.split("\n").map((line, index) => ({ line, index: index + 1 }))
    .filter(({ line }) => {
      const trimmed = line.trim();
      if (!CJK_RE.test(line)) return false;
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return false;
      if (line.includes("var(--st-")) return false;
      return true;
    });
  check(
    "center-view.ts 除注释与 CSS 状态 token 名外无硬编码中文",
    offending.length === 0,
    offending.map((item) => `${item.index}: ${item.line.trim()}`).join("\n")
  );
  const css = await readFile("styles.css", "utf8");
  const marker = "/* ===== 工作台英文长文案窄屏换行适配（仅 .zhaizhai-view 作用域，无 !important） ===== */";
  const sectionStart = css.indexOf(marker);
  const sectionEnd = css.indexOf("/* ===== 拾墨卡片块", sectionStart);
  const section = sectionStart >= 0 && sectionEnd > sectionStart
    ? css.slice(sectionStart, sectionEnd)
    : "";
  const sectionBody = section.slice(section.indexOf("\n"));
  check(
    "styles.css 英文窄屏适配仅作用 .zhaizhai-view 且无 !important / 无笔记污染",
    sectionStart >= 0
      && section.length > 100
      && !sectionBody.includes("!important")
      && !sectionBody.includes("markdown-preview")
      && !sectionBody.includes(".zz-book-embed")
      && !sectionBody.includes(":root")
      && sectionBody.includes(".zhaizhai-view .zz-workspace .zz-nav-tabs")
      && sectionBody.includes("flex-wrap: wrap")
  );
}

/* =====================================================================
   9. 末尾恢复默认 zh
   ===================================================================== */
{
  resetZh();
  check(
    "测试结束恢复默认 auto + zh",
    getCurrentLocale() === "zh" && t("center.nav.books") === "书架"
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} i18n center test(s) failed`);
  process.exit(1);
}
console.log("all i18n center tests passed");
