/**
 * 正文可选择 / 复制与卡片点击保护回归测试：
 * - 文本选区判断 helper 与 activeDocument 优先；
 * - 卡片点击调度：单击正文短延迟后仍打开，拖选松手不打开，双击 / 三击选词取消打开，
 *   选区出现 / 重渲染 / 组件关闭清理定时器与 selectionchange 监听；
 * - 工作台书架卡（.zz-book-name）、摘抄卡（.zz-quote-text）、内嵌卡（.zz-be-excerpt）
 *   与旧 dataviewjs 模板（.x-quote）的真实文本 target 覆盖；
 * - styles.css 放开正文 user-select: text（含 -webkit 前缀），控件保持不可选且无新增 !important / :has。
 */
import { readFile } from "node:fs/promises";
import { App, WorkspaceLeaf } from "./mocks/obsidian-mock.ts";
import { MockDocument, MockElement, MockEvent } from "./mocks/dom-mock.ts";
import { normalizeSettings } from "../src/settings.ts";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { ZhaiZhaiView } from "../src/ui/center-view.ts";
import { registerBookEmbedProcessor } from "../src/ui/book-embed-processor.ts";
import { BOOK_EMBED_LANGUAGE } from "../src/utils/book-embed-logic.ts";
import {
  CARD_TEXT_CLICK_DELAY_MS,
  createCardClickScheduler,
  getDocumentSelection,
  hasActiveTextSelection,
  hasTextSelection,
  isSelectableTextTarget
} from "../src/utils/text-selection.ts";
import { setLanguage } from "../src/i18n/index.ts";
import { serializeThinkingCard, type ThinkingCard } from "../src/utils/thinking-card.ts";
import { serializeCoachReview, type CoachReview } from "../src/utils/coach-review.ts";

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

const WAIT_AFTER_DELAY_MS = CARD_TEXT_CLICK_DELAY_MS + 60;
function waitCardClick(): Promise<void> {
  return sleep(WAIT_AFTER_DELAY_MS);
}

const BOOK_NOTE = [
  "---",
  "start: 2024/01/01",
  "name: 认知觉醒",
  "book_key: KEYA",
  "author:",
  "  - 周岭",
  "category: 自我管理",
  "source:",
  "  - Kindle",
  "status: 在读",
  "score: 4.8",
  "description: 一本关于认知与行动的书。",
  "---",
  "",
  "## 读书卡片",
  "",
  "```zhaizhai-book",
  "sort: random",
  "```",
  ""
].join("\n");

const THINKING_CARD: ThinkingCard = {
  topic: "主题字段",
  initial: "初始理解字段",
  kid: "给孩子解释字段",
  gap: "知识缺口字段",
  analogy: "类比字段",
  final: "最终解释字段"
};
const COACH_REVIEW: CoachReview = {
  score: 4,
  praise: "教练点评亮点",
  gaps: "教练点评深挖",
  questions: ["教练点评追问"]
};

const EXCERPT_NOTE = [
  "---",
  "created: 2024/02/02",
  "book_key: KEYA",
  "quote: 摘抄原文第一句，可以选中复制。",
  'book: "[[认知觉醒]]"',
  "insight: 批注内容也可以选中复制。",
  "chapter: 2",
  "page: 12",
  "tags:",
  "  - 成长",
  "mood: 成长",
  "---",
  "",
  serializeThinkingCard(THINKING_CARD),
  "",
  serializeCoachReview(COACH_REVIEW),
  ""
].join("\n");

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

function setSelection(doc: MockDocument, text: string, collapsed = text.length === 0): void {
  doc.defaultView.selection = { isCollapsed: collapsed, text };
}

function click(target: { dispatchEvent(event: MockEvent): boolean }, init: Record<string, unknown> = {}): MockEvent {
  const event = new MockEvent("click", { bubbles: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function createCenterView(doc: MockDocument, files: Record<string, string>) {
  setLanguage("zh");
  placeGlobals(doc);
  const app = new App(files);
  for (const file of app.vault.getFiles()) {
    (file as unknown as { stat: { mtime: number } }).stat = { mtime: 1 };
  }
  const settings = normalizeSettings({ language: "zh" });
  const books = new BookService(app as never, () => settings);
  const excerpts = new ExcerptService(app as never, () => settings, books);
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
      review: async (): Promise<{ score: number; praise: string; gaps: string; questions: string[] }> => ({
        score: 4,
        praise: "p",
        gaps: "g",
        questions: ["q"]
      })
    },
    openSettings: async (): Promise<void> => undefined
  };
  const leaf = new WorkspaceLeaf(app as never);
  const view = new ZhaiZhaiView(leaf as never, plugin as never);
  const container = doc.createElement("div");
  container.appendChild(doc.createElement("div"));
  container.appendChild(doc.createElement("div"));
  view.containerEl = container as unknown as HTMLElement;
  view.render();
  return { app, view, root: container.children[1] };
}

interface EmbedHandle {
  app: App;
  container: MockElement;
  child: { load(): void; unload(): void };
  refreshListeners: Set<() => void>;
}

function mountEmbed(doc: MockDocument, files: Record<string, string>): EmbedHandle {
  placeGlobals(doc);
  const app = new App(files);
  const settings = normalizeSettings({ excerptsFolder: "读书卡片", language: "zh" });
  const books = new BookService(app as never, () => settings);
  const excerpts = new ExcerptService(app as never, () => settings, books);
  const handlers = new Map<string, (source: string, el: unknown, ctx: unknown) => unknown>();
  const refreshListeners = new Set<() => void>();
  const plugin: Record<string, unknown> = {
    app,
    books,
    excerpts,
    settings,
    registerMarkdownCodeBlockProcessor(language: string, handler: (source: string, el: unknown, ctx: unknown) => unknown) {
      handlers.set(language, handler);
    },
    registerBookEmbedRefresh(listener: () => void) {
      refreshListeners.add(listener);
      return () => {
        refreshListeners.delete(listener);
      };
    },
    showExcerptInWorkspace() {
      return Promise.resolve();
    },
    showBookInWorkspace() {
      return Promise.resolve();
    },
    openNewExcerptForBook() {
      return undefined;
    }
  };
  registerBookEmbedProcessor(plugin as never);
  const handler = handlers.get(BOOK_EMBED_LANGUAGE);
  if (!handler) throw new Error("processor handler not registered");
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const children: Array<{ load(): void; unload(): void }> = [];
  const ctx = {
    docId: "doc-select-test",
    sourcePath: "Books/认知觉醒.md",
    frontmatter: {},
    addChild(child: { load(): void; unload(): void }) {
      children.push(child);
      child.load();
    },
    getSectionInfo() {
      return null;
    }
  };
  handler("sort: random", container, ctx);
  const child = children[0];
  if (!child) throw new Error("book embed child not mounted");
  return { app, container, child, refreshListeners };
}

const CENTER_FILES = {
  "Books/认知觉醒.md": BOOK_NOTE,
  "Excerpts/摘抄一.md": EXCERPT_NOTE
};
const EMBED_FILES = {
  "Books/认知觉醒.md": BOOK_NOTE,
  "读书卡片/摘抄一.md": EXCERPT_NOTE
};

/* =====================================================================
   1. 选区 helper / activeDocument / 调度器
   ===================================================================== */
console.log("文本选区判断 helper 与点击调度器");
{
  const doc = new MockDocument();
  placeGlobals(doc);
  check("null 选区返回 false", hasTextSelection(null) === false);
  check(
    "折叠选区返回 false",
    hasTextSelection({ isCollapsed: true, toString: () => "有字" }) === false
  );
  check(
    "空白选区返回 false",
    hasTextSelection({ isCollapsed: false, toString: () => "   \n\t" }) === false
  );
  check(
    "非空选区返回 true（含 isCollapsed 缺失的兼容实现）",
    hasTextSelection({ isCollapsed: false, toString: () => " 摘抄 " }) === true
      && hasTextSelection({ toString: () => "批注" }) === true
  );
  setSelection(doc, "");
  check("无选区时当前文档无活动文本选区", hasActiveTextSelection(doc) === false);
  setSelection(doc, "   ");
  check("仅空白字符不算活动选区", hasActiveTextSelection(doc) === false);
  setSelection(doc, "摘抄原文");
  check("拖选文本后活动选区为 true", hasActiveTextSelection(doc) === true);
  setSelection(doc, "摘抄原文", true);
  check("折叠选区视为无活动选区", hasActiveTextSelection(doc) === false);

  const textEl = doc.createElement("p");
  textEl.textContent = "摘抄原文";
  const blankEl = doc.createElement("article");
  blankEl.appendChild(textEl);
  const buttonEl = doc.createElement("button");
  buttonEl.textContent = "编辑";
  const tagEl = doc.createElement("span");
  tagEl.addClass("x-tag");
  tagEl.textContent = "#标签";
  check(
    "直接落在可选中文本节点的目标会被识别（用于延迟单击给双击 / 三击留取消窗口）",
    isSelectableTextTarget(textEl) === true
      && isSelectableTextTarget(blankEl) === false
      && isSelectableTextTarget(buttonEl) === false
      && isSelectableTextTarget(tagEl) === false
  );

  // activeDocument 优先，缺失时回退全局 document
  const activeDoc = new MockDocument();
  setSelection(doc, "全局文档选区");
  setSelection(activeDoc, "活跃文档选区");
  const globals = globalThis as { activeDocument?: unknown };
  const previousActive = globals.activeDocument;
  try {
    globals.activeDocument = activeDoc;
    check(
      "getDocumentSelection 优先宿主 activeDocument 选区",
      getDocumentSelection()?.toString() === "活跃文档选区"
        && hasActiveTextSelection() === true
    );
    globals.activeDocument = undefined;
    check(
      "activeDocument 缺失时回退全局 document 选区",
      getDocumentSelection()?.toString() === "全局文档选区"
        && hasActiveTextSelection() === true
    );
  } finally {
    if (previousActive === undefined) delete globals.activeDocument;
    else globals.activeDocument = previousActive;
    setSelection(doc, "");
  }

  // 调度器：单击文本短延迟打开；空白立即打开；双击 / detail>1 / 选区出现取消
  setSelection(doc, "");
  const scheduler = createCardClickScheduler({ delayMs: 20 });
  let opens = 0;
  scheduler.handleClick({ target: textEl, detail: 1 }, () => { opens += 1; });
  check(
    "调度器：单击文本进入延迟待执行且监听选区变化",
    opens === 0 && scheduler.isPending() === true && doc.listenerCount("selectionchange") === 1
  );
  await sleep(40);
  check(
    "调度器：延迟结束无取消后执行打开并清理定时器 / 监听",
    opens === 1 && scheduler.isPending() === false && doc.listenerCount("selectionchange") === 0
  );

  opens = 0;
  scheduler.handleClick({ target: blankEl, detail: 1 }, () => { opens += 1; });
  check(
    "调度器：单击空白 / 非文本目标立即打开且不挂监听",
    opens === 1 && scheduler.isPending() === false && doc.listenerCount("selectionchange") === 0
  );

  opens = 0;
  scheduler.handleClick({ target: textEl, detail: 1 }, () => { opens += 1; });
  scheduler.handleClick({ target: textEl, detail: 2 }, () => { opens += 1; });
  await sleep(40);
  check(
    "调度器：后续 click detail>1 取消待执行打开",
    opens === 0 && scheduler.isPending() === false && doc.listenerCount("selectionchange") === 0
  );

  opens = 0;
  scheduler.handleClick({ target: textEl, detail: 1 }, () => { opens += 1; });
  setSelection(doc, "新拖选文本");
  doc.dispatchEvent(new MockEvent("selectionchange"));
  check(
    "调度器：活动选区出现立即取消待执行并移除监听",
    opens === 0 && scheduler.isPending() === false && doc.listenerCount("selectionchange") === 0
  );
  setSelection(doc, "");
  await sleep(40);
  check("调度器：取消后延迟窗口过去仍不打开", opens === 0);

  opens = 0;
  setSelection(doc, "已有选区");
  scheduler.handleClick({ target: textEl, detail: 1 }, () => { opens += 1; });
  check("调度器：拖选后松手的 click 有活动选区不排队", opens === 0 && scheduler.isPending() === false);
  setSelection(doc, "");
}

/* =====================================================================
   2. 工作台书架卡片与摘抄卡片（真实文本 target）
   ===================================================================== */
console.log("工作台卡片：单击正文仍打开 / 拖选与双击不误触");
{
  const files = CENTER_FILES;
  const newCenter = () => {
    const doc = new MockDocument();
    const ctx = createCenterView(doc, files);
    return { doc, ...ctx };
  };

  // 单击书名 .zz-book-name 仍打开书籍详情（延迟后）
  const main = newCenter();
  const bookName = main.root.querySelector(".zz-book-name");
  check(
    "书架渲染书名可读文本（由工作台根节点选择样式允许复制）",
    Boolean(main.root.querySelector(".zz-book-card"))
      && bookName?.classList.contains("zz-book-name") === true
      && bookName?.textContent === "认知觉醒"
  );
  setSelection(main.doc, "");
  click(bookName!, { detail: 1 });
  check(
    "单击 .zz-book-name 文本延迟窗口内暂不打开",
    main.root.querySelector(".zz-book-detail-layout") === null
  );
  await waitCardClick();
  const detailLayout = main.root.querySelector(".zz-book-detail-layout");
  check(
    "单击 .zz-book-name 文本在延迟后仍打开书籍详情",
    Boolean(detailLayout) && detailLayout?.querySelector(".zz-excerpt-card") !== null
  );

  // 单击摘抄原文 .zz-quote-text 仍打开摘抄详情
  const excerptCard = main.root.querySelector(".zz-excerpt-card");
  check(
    "书籍详情摘抄卡片渲染摘抄原文与批注文本",
    Boolean(excerptCard)
      && (excerptCard?.querySelector(".zz-quote-text")?.textContent ?? "").includes("摘抄原文第一句")
      && (excerptCard?.querySelector(".zz-insight-line")?.textContent ?? "").includes("批注内容")
  );
  setSelection(main.doc, "");
  click(excerptCard!.querySelector(".zz-quote-text")!, { detail: 1 });
  check(
    "单击 .zz-quote-text 文本延迟窗口内暂不进入摘抄详情",
    main.root.querySelector(".zz-reading-grid") === null
      && main.root.querySelector(".zz-book-detail-layout") !== null
  );
  await waitCardClick();
  await sleep(0);
  const readingGrid = main.root.querySelector(".zz-reading-grid");
  check(
    "单击 .zz-quote-text 文本在延迟后仍进入摘抄详情并渲染思考卡片 / 教练点评文本",
    Boolean(readingGrid)
      && readingGrid?.querySelector(".zz-hero-quote") !== null
      && readingGrid?.querySelector(".zz-topic-caption") !== null
      && readingGrid?.querySelector(".zz-path-val") !== null
      && (readingGrid?.textContent ?? "").includes("教练点评亮点"),
    readingGrid?.textContent?.slice(0, 300)
  );

  // 拖选书名 / 摘抄原文后松手不打开
  const dragBook = newCenter();
  setSelection(dragBook.doc, "认知觉醒");
  click(dragBook.root.querySelector(".zz-book-name")!, { detail: 1 });
  check(
    "拖选 .zz-book-name 后松手不打开书籍详情",
    dragBook.root.querySelector(".zz-book-card") !== null
      && dragBook.root.querySelector(".zz-book-detail-layout") === null
  );
  await waitCardClick();
  check(
    "拖选书名后延迟窗口结束仍不打开",
    dragBook.root.querySelector(".zz-book-detail-layout") === null
      && dragBook.doc.listenerCount("selectionchange") === 0
  );

  const dragQuote = newCenter();
  click(dragQuote.root.querySelector(".zz-book-name")!, { detail: 1 });
  await waitCardClick();
  setSelection(dragQuote.doc, "摘抄原文第一句");
  click(dragQuote.root.querySelector(".zz-quote-text")!, { detail: 1 });
  check(
    "拖选 .zz-quote-text 后松手不进入摘抄详情",
    dragQuote.root.querySelector(".zz-reading-grid") === null
      && dragQuote.root.querySelector(".zz-book-detail-layout") !== null
  );
  await waitCardClick();
  check(
    "拖选摘抄原文后延迟窗口结束仍不进入详情",
    dragQuote.root.querySelector(".zz-reading-grid") === null
  );

  // 双击选词（dblclick 取消）
  const dblClickCtx = newCenter();
  const dblBookName = dblClickCtx.root.querySelector(".zz-book-name")!;
  click(dblBookName, { detail: 1 });
  dblBookName.dispatchEvent(new MockEvent("dblclick", { bubbles: true }));
  await waitCardClick();
  check(
    "双击 .zz-book-name 选词（dblclick 取消）不打开书籍详情",
    dblClickCtx.root.querySelector(".zz-book-detail-layout") === null
      && dblClickCtx.doc.listenerCount("selectionchange") === 0
  );

  // 双击摘抄原文选词（dblclick 取消）
  const dblQuoteCtx = newCenter();
  click(dblQuoteCtx.root.querySelector(".zz-book-name")!, { detail: 1 });
  await waitCardClick();
  const dblQuoteText = dblQuoteCtx.root.querySelector(".zz-quote-text")!;
  click(dblQuoteText, { detail: 1 });
  dblQuoteText.dispatchEvent(new MockEvent("dblclick", { bubbles: true }));
  await waitCardClick();
  check(
    "双击 .zz-quote-text 选词（dblclick 取消）不进入摘抄详情",
    dblQuoteCtx.root.querySelector(".zz-reading-grid") === null
      && dblQuoteCtx.root.querySelector(".zz-book-detail-layout") !== null
      && dblQuoteCtx.doc.listenerCount("selectionchange") === 0
  );

  // 双击第二击 detail>1 取消
  const dblSecondCtx = newCenter();
  const secondBookName = dblSecondCtx.root.querySelector(".zz-book-name")!;
  click(secondBookName, { detail: 1 });
  click(secondBookName, { detail: 2 });
  await waitCardClick();
  check(
    "双击第二击 detail>1 取消 .zz-book-name 延迟打开",
    dblSecondCtx.root.querySelector(".zz-book-detail-layout") === null
      && dblSecondCtx.doc.listenerCount("selectionchange") === 0
  );

  // 延迟期间选区出现立即取消
  const selectionCtx = newCenter();
  const selectionBookName = selectionCtx.root.querySelector(".zz-book-name")!;
  click(selectionBookName, { detail: 1 });
  setSelection(selectionCtx.doc, "认知觉醒");
  selectionCtx.doc.dispatchEvent(new MockEvent("selectionchange"));
  check(
    "文本单击延迟期间出现选区立即取消并移除监听",
    selectionCtx.doc.listenerCount("selectionchange") === 0
  );
  await waitCardClick();
  check(
    "选区出现取消后不打开书籍详情",
    selectionCtx.root.querySelector(".zz-book-detail-layout") === null
  );

  // 重渲染取消待执行打开
  const rerenderCtx = newCenter();
  setSelection(rerenderCtx.doc, "");
  click(rerenderCtx.root.querySelector(".zz-book-name")!, { detail: 1 });
  rerenderCtx.view.render();
  await waitCardClick();
  check(
    "卡片重渲染取消待执行打开并清理监听",
    rerenderCtx.root.querySelector(".zz-book-detail-layout") === null
      && rerenderCtx.doc.listenerCount("selectionchange") === 0
      && rerenderCtx.root.querySelector(".zz-book-card") !== null
  );

  // 组件关闭取消待执行打开并清理监听
  const closeCtx = newCenter();
  click(closeCtx.root.querySelector(".zz-book-name")!, { detail: 1 });
  await closeCtx.view.onClose();
  await waitCardClick();
  check(
    "工作台关闭取消待执行打开并清理监听",
    closeCtx.root.querySelector(".zz-book-detail-layout") === null
      && closeCtx.doc.listenerCount("selectionchange") === 0
  );

  // 空白 / 控件点击仍立即打开原交互
  const blankCtx = newCenter();
  click(blankCtx.root.querySelector(".zz-book-card")!);
  check(
    "点击书架卡片空白处立即打开书籍详情（不等延迟）",
    blankCtx.root.querySelector(".zz-book-detail-layout") !== null
  );
}

/* =====================================================================
   3. 笔记内嵌 zhaizhai-book 卡片（真实文本 target）
   ===================================================================== */
console.log("笔记内嵌 zhaizhai-book 卡片点击保护");
{
  const newEmbed = () => {
    const doc = new MockDocument();
    const handle = mountEmbed(doc, EMBED_FILES);
    return { doc, ...handle };
  };

  const single = newEmbed();
  const singleCard = single.container.querySelector(".zz-be-card");
  check(
    "内嵌卡片渲染摘抄原文与批注文本",
    Boolean(singleCard)
      && (singleCard?.querySelector(".zz-be-excerpt")?.textContent ?? "").includes("摘抄原文第一句")
      && (singleCard?.querySelector(".zz-be-insight")?.textContent ?? "").includes("批注内容")
  );
  setSelection(single.doc, "");
  click(singleCard!.querySelector(".zz-be-excerpt")!, { detail: 1 });
  check(
    "单击 .zz-be-excerpt 文本延迟窗口内暂不打开原文笔记",
    single.app.workspace.openedLinks.length === 0
  );
  await waitCardClick();
  const opened = single.app.workspace.openedLinks[single.app.workspace.openedLinks.length - 1];
  check(
    "单击 .zz-be-excerpt 文本在延迟后仍打开原文笔记",
    single.app.workspace.openedLinks.length === 1 && opened?.linktext === "读书卡片/摘抄一.md"
  );

  const drag = newEmbed();
  setSelection(drag.doc, "摘抄原文第一句");
  const dragEvent = click(drag.container.querySelector(".zz-be-excerpt")!, { detail: 1 });
  check(
    "拖选内嵌卡片文本后松开不打开原文笔记（仍阻止冒泡）",
    drag.app.workspace.openedLinks.length === 0 && dragEvent.propagationStopped === true
  );
  await waitCardClick();
  check(
    "拖选内嵌卡片文本后延迟窗口结束仍不打开",
    drag.app.workspace.openedLinks.length === 0 && drag.doc.listenerCount("selectionchange") === 0
  );

  const dbl = newEmbed();
  const dblExcerpt = dbl.container.querySelector(".zz-be-excerpt")!;
  click(dblExcerpt, { detail: 1 });
  dblExcerpt.dispatchEvent(new MockEvent("dblclick", { bubbles: true }));
  await waitCardClick();
  check(
    "双击 .zz-be-excerpt 选词（dblclick 取消）不打开原文笔记",
    dbl.app.workspace.openedLinks.length === 0
      && dbl.doc.listenerCount("selectionchange") === 0
  );

  const dblSecond = newEmbed();
  const secondExcerpt = dblSecond.container.querySelector(".zz-be-excerpt")!;
  click(secondExcerpt, { detail: 1 });
  click(secondExcerpt, { detail: 2 });
  await waitCardClick();
  check(
    "双击第二击 detail>1 取消 .zz-be-excerpt 延迟打开",
    dblSecond.app.workspace.openedLinks.length === 0
  );

  const blank = newEmbed();
  click(blank.container.querySelector(".zz-be-card")!);
  check(
    "点击内嵌卡片空白处立即打开原文笔记（不等延迟）",
    blank.app.workspace.openedLinks.length === 1
      && blank.app.workspace.openedLinks[0].linktext === "读书卡片/摘抄一.md"
  );

  const rerender = newEmbed();
  click(rerender.container.querySelector(".zz-be-excerpt")!, { detail: 1 });
  for (const listener of [...rerender.refreshListeners]) listener();
  await waitCardClick();
  check(
    "内嵌卡片重渲染取消待执行打开并清理监听",
    rerender.app.workspace.openedLinks.length === 0
      && rerender.doc.listenerCount("selectionchange") === 0
  );

  const unload = newEmbed();
  click(unload.container.querySelector(".zz-be-excerpt")!, { detail: 1 });
  unload.child.unload();
  await waitCardClick();
  check(
    "内嵌卡片卸载取消待执行打开并清理监听",
    unload.app.workspace.openedLinks.length === 0
      && unload.doc.listenerCount("selectionchange") === 0
  );
}

/* =====================================================================
   4. 旧 dataviewjs x-card 模板（真实 .x-quote target）
   ===================================================================== */
console.log("旧 dataviewjs x-card 模板点击保护");
{
  const templateSource = await readFile("src/assets/book-cards.dataview.txt", "utf8");
  class TemplateFakeElement {
    tag: string;
    cls: string;
    text: string;
    attrs: Record<string, string>;
    children: TemplateFakeElement[] = [];
    listeners: Array<{ type: string; handler: (event?: unknown) => void }> = [];

    constructor(tag: string, options: Record<string, unknown> = {}) {
      this.tag = tag;
      this.cls = typeof options.cls === "string" ? options.cls : "";
      this.text = typeof options.text === "string" ? options.text : "";
      this.attrs = options.attr && typeof options.attr === "object"
        ? { ...(options.attr as Record<string, string>) }
        : {};
    }

    get childNodes(): Array<{ nodeType: number; textContent: string | null } | TemplateFakeElement> {
      const nodes: Array<{ nodeType: number; textContent: string | null } | TemplateFakeElement> = [];
      if (this.text.length > 0) nodes.push({ nodeType: 3, textContent: this.text });
      for (const child of this.children) nodes.push(child);
      return nodes;
    }

    createEl(tag: string, options: Record<string, unknown> = {}): TemplateFakeElement {
      const child = new TemplateFakeElement(tag, options);
      this.children.push(child);
      return child;
    }

    addEventListener(type: string, handler: (event?: unknown) => void): void {
      this.listeners.push({ type, handler });
    }
  }
  const openedLinks: Array<{ linktext: string; sourcePath: string; newLeaf: boolean }> = [];
  const globals = globalThis as unknown as { window?: unknown };
  const previousWindow = globals.window;
  let selectionState: { isCollapsed: boolean; text: string } = { isCollapsed: true, text: "" };
  try {
    globals.window = {
      getSelection: () => selectionState,
      setTimeout: (handler: (...args: unknown[]) => void, timeout?: number) =>
        globalThis.setTimeout(handler, timeout),
      clearTimeout: (id: unknown) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>)
    };
    const code = templateSource.split("{{EXCERPTS_FOLDER}}").join("读书卡片");
    const renderTemplate = () => {
      const container = new TemplateFakeElement("div", { cls: "x-card-grid" });
      const dv = {
        current: () => ({ book_key: "KEYA" }),
        pages: () => ({
          where() {
            return this;
          },
          array: () => [{
            file: { path: "读书卡片/摘抄一.md" },
            quote: "摘抄原文第一句。",
            insight: "批注内容。",
            tags: "成长",
            chapter: 2,
            page: 12,
            mood: "成长",
            book: { path: "Books/认知觉醒.md" }
          }]
        }),
        paragraph: () => undefined,
        el: () => container
      };
      const app = {
        workspace: {
          openLinkText: (linktext: string, sourcePath: string, newLeaf: boolean): void => {
            openedLinks.push({ linktext, sourcePath, newLeaf });
          }
        }
      };
      new Function("dv", "app", code)(dv, app);
      const card = container.children.find((child) => child.cls.includes("x-card"));
      const clickHandler = card?.listeners.find((entry) => entry.type === "click")?.handler;
      const dblclickHandler = card?.listeners.find((entry) => entry.type === "dblclick")?.handler;
      const quoteEl = card?.children.find((child) => child.cls === "x-card-body")
        ?.children.find((child) => child.cls === "x-quote");
      return { card, clickHandler, dblclickHandler, quoteEl };
    };

    selectionState = { isCollapsed: true, text: "" };
    const first = renderTemplate();
    check(
      "旧模板卡片渲染摘抄原文、批注、来源与章节页码",
      Boolean(first.card) && Boolean(first.clickHandler) && Boolean(first.dblclickHandler)
        && Boolean(first.quoteEl)
        && first.quoteEl?.text.includes("摘抄原文") === true
        && first.card?.children.some((child) => child.cls === "x-card-foot"
          && child.children.some((foot) => foot.cls === "x-insight" && foot.text.includes("批注内容")))
    );

    openedLinks.length = 0;
    const single = renderTemplate();
    single.clickHandler?.({ target: single.quoteEl, detail: 1 });
    check(
      "旧模板单击 .x-quote 文本延迟窗口内暂不打开",
      openedLinks.length === 0
    );
    await waitCardClick();
    check(
      "旧模板单击 .x-quote 文本在延迟后仍触发 openLinkText",
      openedLinks.length === 1
        && openedLinks[0].linktext === "读书卡片/摘抄一.md"
        && openedLinks[0].sourcePath === ""
        && openedLinks[0].newLeaf === false
    );

    openedLinks.length = 0;
    const drag = renderTemplate();
    selectionState = { isCollapsed: false, text: "摘抄原文第一句" };
    drag.clickHandler?.({ target: drag.quoteEl, detail: 1 });
    await waitCardClick();
    check("旧模板拖选 .x-quote 文本后松开不触发 openLinkText", openedLinks.length === 0);

    openedLinks.length = 0;
    selectionState = { isCollapsed: true, text: "" };
    const dbl = renderTemplate();
    dbl.clickHandler?.({ target: dbl.quoteEl, detail: 1 });
    dbl.dblclickHandler?.({});
    await waitCardClick();
    check("旧模板双击 .x-quote 选词（dblclick 取消）不触发 openLinkText", openedLinks.length === 0);

    openedLinks.length = 0;
    const dblSecond = renderTemplate();
    dblSecond.clickHandler?.({ target: dblSecond.quoteEl, detail: 1 });
    dblSecond.clickHandler?.({ target: dblSecond.quoteEl, detail: 2 });
    await waitCardClick();
    check("旧模板双击第二击 detail>1 取消打开", openedLinks.length === 0);

    openedLinks.length = 0;
    const blank = renderTemplate();
    blank.clickHandler?.({ target: blank.card });
    check(
      "旧模板点击卡片空白处立即触发 openLinkText（不等延迟）",
      openedLinks.length === 1 && openedLinks[0].linktext === "读书卡片/摘抄一.md"
    );
  } finally {
    globals.window = previousWindow;
  }
}

/* =====================================================================
   5. styles.css 与源码静态约束
   ===================================================================== */
console.log("styles.css 可选择文本与控件保护静态断言");
{
  const css = await readFile("styles.css", "utf8");
  const marker = "/* ===== 正文文本可选中复制（覆盖宿主默认 user-select: none） ===== */";
  const nextMarker = "/* ===== 导入视图英文长文案窄屏换行适配（仅 .zz-imp-shell 作用域，无 !important） ===== */";
  const start = css.indexOf(marker);
  const end = css.indexOf(nextMarker, start);
  const section = start >= 0 && end > start ? css.slice(start, end) : "";
  const sectionWithoutComments = section.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...sectionWithoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    body: match[2].trim()
  }));
  const textRule = rules.find((rule) => /user-select\s*:\s*text/.test(rule.body));
  const noneRules = rules.filter((rule) => /user-select\s*:\s*none/.test(rule.body));
  const textSelectors = textRule?.selector.split(",").map((part) => part.trim()) ?? [];
  const noneSelectors = noneRules.map((rule) => rule.selector).join("\n");

  check("styles.css 含独立的正文可选段落", start >= 0 && section.length > 300);
  check(
    "工作台 / 弹窗 / 设置页 / 内嵌卡片 / 旧 x-card 根节点启用 user-select: text（含 -webkit 前缀）",
    textSelectors.includes(".zhaizhai-view")
      && textSelectors.includes(".zhaizhai-modal")
      && textSelectors.includes(".zhaizhai-settings")
      && textSelectors.includes(".zz-book-embed")
      && textSelectors.includes("body .x-card")
      && /-webkit-user-select\s*:\s*text/.test(textRule?.body ?? "")
  );
  check(
    "按钮 / 标签芯片 / 徽标 / 图标等控件保持不可选（含 -webkit 前缀）",
    /\.zhaizhai-view button/.test(noneSelectors)
      && /\.zhaizhai-view \.zz-tag/.test(noneSelectors)
      && /\.zhaizhai-view \.zz-mini-badge/.test(noneSelectors)
      && /\.zhaizhai-view \.zz-icon/.test(noneSelectors)
      && /\.zz-book-embed button/.test(noneSelectors)
      && /\.zz-book-embed \.zz-be-tag/.test(noneSelectors)
      && /body \.x-card \.x-tag/.test(noneSelectors)
      && noneRules.every((rule) => /-webkit-user-select\s*:\s*none/.test(rule.body))
  );
  const contentClasses = [
    ".zz-quote-text",
    ".zz-hero-quote",
    ".zz-insight-line",
    ".zz-path-val",
    ".zz-final-text",
    ".zz-review-text",
    ".zz-book-name",
    ".zz-excerpt-source",
    ".zz-be-excerpt",
    ".zz-be-insight",
    ".x-quote",
    ".x-insight"
  ];
  check(
    "摘抄原文 / 批注 / 思考字段 / 教练点评 / 书名等正文类未被禁用选择",
    contentClasses.every((cls) => !noneSelectors.includes(cls))
  );
  check(
    "新增样式段零 !important、零 :has、无内联或自建 style/link",
    !section.includes("!important")
      && !section.includes(":has")
      && !section.includes("markdown-preview")
      && !section.includes("style=")
  );
  const centerSource = await readFile("src/ui/center-view.ts", "utf8");
  const importSource = await readFile("src/ui/import-view.ts", "utf8");
  const embedSource = await readFile("src/ui/book-embed-processor.ts", "utf8");
  const selectionSource = await readFile("src/utils/text-selection.ts", "utf8");
  const templateSource = await readFile("src/assets/book-cards.dataview.txt", "utf8");
  check(
    "卡片点击处理器统一通过 scheduler 延迟文本单击并在重渲染 / 关闭时取消，不写内联 userSelect",
    centerSource.includes("createCardClickScheduler()")
      && centerSource.includes("this.cardClicks.handleClick(event, action)")
      && centerSource.includes("this.cardClicks.cancel()")
      && embedSource.includes("createCardClickScheduler()")
      && embedSource.includes("this.cardClicks.handleClick(event")
      && embedSource.includes("this.cardClicks.cancel()")
      && importSource.includes("hasActiveTextSelection()")
      && !centerSource.includes("userSelect")
      && !embedSource.includes("userSelect")
      && !importSource.includes("userSelect")
  );
  check(
    "调度器使用仓库 window 定时器包装与 activeDocument 优先读取，旧模板同步延迟 / 取消",
    selectionSource.includes("scheduleTimeout")
      && selectionSource.includes("cancelTimeout")
      && selectionSource.includes("activeDocument")
      && selectionSource.includes("selectionchange")
      && !/typeof\s+document\s*!==/.test(selectionSource)
      && templateSource.includes("window.setTimeout")
      && templateSource.includes("window.clearTimeout")
      && templateSource.includes('addEventListener("dblclick"')
      && templateSource.includes("event.detail > 1")
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} selectable-text test(s) failed`);
  process.exit(1);
}
console.log("all selectable-text tests passed");
