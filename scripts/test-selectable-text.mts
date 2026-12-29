/**
 * 正文可选择 / 复制与卡片点击保护回归测试：
 * - 文本选区判断 helper；
 * - 工作台书架卡片与摘抄卡片（书籍详情 / 摘抄列表共用）拖选后松手不触发跳转，普通点击仍生效；
 * - 笔记内嵌 zhaizhai-book 卡片与旧 dataviewjs x-card 模板同样区分选区拖拽与点击；
 * - styles.css 放开正文 user-select: text，控件保持不可选且无新增 !important / :has。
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
  hasActiveTextSelection,
  hasTextSelection,
  isSelectableTextTarget,
  shouldIgnoreCardClick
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

function mountEmbed(doc: MockDocument, files: Record<string, string>) {
  placeGlobals(doc);
  const app = new App(files);
  const settings = normalizeSettings({ excerptsFolder: "读书卡片", language: "zh" });
  const books = new BookService(app as never, () => settings);
  const excerpts = new ExcerptService(app as never, () => settings, books);
  const handlers = new Map<string, (source: string, el: unknown, ctx: unknown) => unknown>();
  const plugin: Record<string, unknown> = {
    app,
    books,
    excerpts,
    settings,
    registerMarkdownCodeBlockProcessor(language: string, handler: (source: string, el: unknown, ctx: unknown) => unknown) {
      handlers.set(language, handler);
    },
    registerBookEmbedRefresh() {
      return () => undefined;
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
  const ctx = {
    docId: "doc-select-test",
    sourcePath: "Books/认知觉醒.md",
    frontmatter: {},
    addChild(child: { load(): void; unload(): void }) {
      child.load();
    },
    getSectionInfo() {
      return null;
    }
  };
  handler("sort: random", container, ctx);
  return { app, container };
}

/* =====================================================================
   1. 选区 helper
   ===================================================================== */
console.log("文本选区判断 helper");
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
    "直接落在可选中文本节点的目标会被识别（用于避开双击 / 三击首击误触）",
    isSelectableTextTarget(textEl) === true
      && isSelectableTextTarget(blankEl) === false
      && isSelectableTextTarget(buttonEl) === false
      && isSelectableTextTarget(tagEl) === false
  );
  check(
    "shouldIgnoreCardClick 同时覆盖活动选区与文本目标",
    shouldIgnoreCardClick({ target: blankEl }, doc) === false
      && shouldIgnoreCardClick({ target: textEl }, doc) === true
      && shouldIgnoreCardClick({ target: blankEl }, doc) === false
      && (() => {
        setSelection(doc, "拖选文本");
        const ignored = shouldIgnoreCardClick({ target: blankEl }, doc);
        setSelection(doc, "");
        return ignored;
      })()
  );
}

/* =====================================================================
   2. 工作台书架卡片与摘抄卡片点击保护
   ===================================================================== */
console.log("工作台卡片：拖选不跳转 / 普通点击仍生效");
{
  const doc = new MockDocument();
  const files = {
    "Books/认知觉醒.md": BOOK_NOTE,
    "Excerpts/摘抄一.md": EXCERPT_NOTE
  };
  const ctx = createCenterView(doc, files);
  const root = ctx.root;
  const bookCard = root.querySelector(".zz-book-card");
  check(
    "书架渲染书名可读文本（由工作台根节点选择样式允许复制）",
    Boolean(bookCard) && (bookCard?.querySelector(".zz-book-name")?.textContent ?? "") === "认知觉醒"
  );

  setSelection(doc, "认知觉醒");
  click(bookCard!);
  check(
    "拖选书名后松开点击书架卡片不打开书籍详情",
    Boolean(root.querySelector(".zz-book-card"))
      && root.querySelector(".zz-book-detail-layout") === null
  );

  setSelection(doc, "");
  click(root.querySelector(".zz-book-card")!);
  const detailLayout = root.querySelector(".zz-book-detail-layout");
  check(
    "清除选区后普通点击书架卡片仍打开书籍详情",
    Boolean(detailLayout) && detailLayout?.querySelector(".zz-excerpt-card") !== null
  );

  const excerptCard = root.querySelector(".zz-excerpt-card");
  check(
    "书籍详情摘抄卡片渲染摘抄原文与批注文本",
    Boolean(excerptCard)
      && (excerptCard?.querySelector(".zz-quote-text")?.textContent ?? "").includes("摘抄原文第一句")
      && (excerptCard?.querySelector(".zz-insight-line")?.textContent ?? "").includes("批注内容")
  );

  setSelection(doc, "摘抄原文第一句");
  click(excerptCard!);
  check(
    "拖选摘抄原文后松开点击摘抄卡片不进入详情 / 编辑",
    root.querySelector(".zz-reading-grid") === null
      && root.querySelector(".zz-book-detail-layout") !== null
  );

  setSelection(doc, "");
  click(excerptCard!.querySelector(".zz-quote-text")!);
  check(
    "直接点击摘抄正文文本不触发跳转（保留双击 / 三击选词）",
    root.querySelector(".zz-reading-grid") === null
      && root.querySelector(".zz-book-detail-layout") !== null
  );

  setSelection(doc, "");
  click(excerptCard!);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const readingGrid = root.querySelector(".zz-reading-grid");
  check(
    "普通点击摘抄卡片仍进入摘抄详情并渲染思考卡片 / 教练点评文本",
    Boolean(readingGrid)
      && readingGrid?.querySelector(".zz-hero-quote") !== null
      && readingGrid?.querySelector(".zz-topic-caption") !== null
      && readingGrid?.querySelector(".zz-path-val") !== null
      && (readingGrid?.textContent ?? "").includes("教练点评亮点"),
    readingGrid?.textContent?.slice(0, 300)
  );
}

/* =====================================================================
   3. 笔记内嵌 zhaizhai-book 卡片
   ===================================================================== */
console.log("笔记内嵌 zhaizhai-book 卡片点击保护");
{
  const doc = new MockDocument();
  const files = {
    "Books/认知觉醒.md": BOOK_NOTE,
    "读书卡片/摘抄一.md": EXCERPT_NOTE
  };
  const { app, container } = mountEmbed(doc, files);
  const card = container.querySelector(".zz-be-card");
  check(
    "内嵌卡片渲染摘抄原文与批注文本",
    Boolean(card)
      && (card?.querySelector(".zz-be-excerpt")?.textContent ?? "").includes("摘抄原文第一句")
      && (card?.querySelector(".zz-be-insight")?.textContent ?? "").includes("批注内容")
  );

  setSelection(doc, "摘抄原文第一句");
  const dragEvent = click(card!);
  check(
    "拖选内嵌卡片文本后松开不打开原文笔记（仍阻止冒泡）",
    app.workspace.openedLinks.length === 0 && dragEvent.propagationStopped === true
  );

  setSelection(doc, "");
  click(card!.querySelector(".zz-be-excerpt")!);
  check(
    "直接点击内嵌卡片摘抄文本不打开原文笔记（保留双击选词）",
    app.workspace.openedLinks.length === 0
  );

  setSelection(doc, "");
  click(card!);
  const opened = app.workspace.openedLinks[app.workspace.openedLinks.length - 1];
  check(
    "清除选区后普通点击内嵌卡片空白处仍打开原文笔记",
    app.workspace.openedLinks.length === 1 && opened?.linktext === "读书卡片/摘抄一.md"
  );
}

/* =====================================================================
   4. 旧 dataviewjs x-card 模板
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
  const globals = globalThis as unknown as { window?: unknown };
  const previousWindow = globals.window;
  try {
    const code = templateSource.split("{{EXCERPTS_FOLDER}}").join("读书卡片");
    new Function("dv", "app", code)(dv, app);
    const card = container.children.find((child) => child.cls.includes("x-card"));
    const clickHandler = card?.listeners.find((entry) => entry.type === "click")?.handler;
    check(
      "旧模板卡片渲染摘抄原文、批注、来源与章节页码",
      Boolean(card) && Boolean(clickHandler)
        && card?.children.some((child) => child.cls === "x-card-body"
          && child.children.some((body) => body.cls === "x-quote" && body.text.includes("摘抄原文")))
        && card?.children.some((child) => child.cls === "x-card-foot"
          && child.children.some((foot) => foot.cls === "x-insight" && foot.text.includes("批注内容")))
    );

    globals.window = { getSelection: () => ({ isCollapsed: false, toString: () => "摘抄原文第一句" }) };
    clickHandler?.({});
    check("旧模板拖选文本后松开不触发 openLinkText", openedLinks.length === 0);

    globals.window = { getSelection: () => ({ isCollapsed: true, toString: () => "" }) };
    const quoteEl = card?.children.find((child) => child.cls === "x-card-body")?.children.find((child) => child.cls === "x-quote");
    clickHandler?.({ target: quoteEl });
    check(
      "旧模板直接点击摘抄正文文本不触发 openLinkText（保留双击选词）",
      openedLinks.length === 0
    );

    clickHandler?.({ target: card });
    check(
      "旧模板点击卡片空白处仍触发 openLinkText",
      openedLinks.length === 1
        && openedLinks[0].linktext === "读书卡片/摘抄一.md"
        && openedLinks[0].sourcePath === ""
        && openedLinks[0].newLeaf === false
    );
  } finally {
    globals.window = previousWindow;
  }
}

/* =====================================================================
   5. styles.css 静态约束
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
    "工作台 / 弹窗 / 设置页 / 内嵌卡片 / 旧 x-card 根节点启用 user-select: text",
    textSelectors.includes(".zhaizhai-view")
      && textSelectors.includes(".zhaizhai-modal")
      && textSelectors.includes(".zhaizhai-settings")
      && textSelectors.includes(".zz-book-embed")
      && textSelectors.includes("body .x-card")
  );
  check(
    "按钮 / 标签芯片 / 徽标 / 图标等控件保持不可选",
    /\.zhaizhai-view button/.test(noneSelectors)
      && /\.zhaizhai-view \.zz-tag/.test(noneSelectors)
      && /\.zhaizhai-view \.zz-mini-badge/.test(noneSelectors)
      && /\.zhaizhai-view \.zz-icon/.test(noneSelectors)
      && /\.zz-book-embed button/.test(noneSelectors)
      && /\.zz-book-embed \.zz-be-tag/.test(noneSelectors)
      && /body \.x-card \.x-tag/.test(noneSelectors)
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
  check(
    "卡片点击处理器统一通过选区 / 文本目标判断避免误触，不写内联 userSelect 样式",
    centerSource.split("shouldIgnoreCardClick(event)").length - 1 >= 2
      && embedSource.includes("shouldIgnoreCardClick(event)")
      && importSource.includes("hasActiveTextSelection()")
      && !centerSource.includes("userSelect")
      && !embedSource.includes("userSelect")
      && !importSource.includes("userSelect")
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} selectable-text test(s) failed`);
  process.exit(1);
}
console.log("all selectable-text tests passed");
