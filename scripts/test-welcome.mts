/**
 * Item 99 欢迎起步卡与单一通用默认测试（沿用现有 mock，不依赖无头浏览器）：
 * - 新装/缺键默认值（Books / Excerpts / 摘抄前缀 / wrapNameInBookBrackets false / embed / 在读）；
 * - 既有 data.json（Books / 读书卡片、wrap true、自定义目录、旧字段）原样保留；
 * - 新建与导入摘抄文件名 `摘抄_YYYY-MM-DD-HH-mm-ss.md` 及同秒 `-1` 后缀；旧 `文章摘要_` 仍可读；
 * - 欢迎起步卡显示判定、DOM 文案/零示例入口/双行动与更改目录回调；
 * - 空库顶栏 `+ 新建书籍` + 设置图标、非空库保留旧按钮；筛选空态与数据变化响应式；
 * - openSettings 安全打开/降级；欢迎卡样式静态约束。
 */
import { readFile } from "node:fs/promises";
import {
  App,
  Notice,
  WorkspaceLeaf
} from "./mocks/obsidian-mock.ts";
import { MockDocument, MockElement } from "./mocks/dom-mock.ts";
import {
  DEFAULT_EXCERPT_FILE_PREFIX,
  DEFAULT_EXCERPTS_FOLDER,
  DEFAULT_BOOKS_FOLDER
} from "../src/constants.ts";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/settings.ts";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { planImportFileNames } from "../src/utils/import-preview.ts";
import { shouldShowWelcomeCard } from "../src/utils/view-logic.ts";
import { timestampForFilename } from "../src/utils/date.ts";
import { renderWelcomeCard } from "../src/ui/welcome-card.ts";
import { ZhaiZhaiView } from "../src/ui/center-view.ts";
import ZhaiZhaiPlugin from "../src/main.ts";
import type { ImportParsedItem } from "../src/utils/import-types.ts";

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

async function withFixedNow<T>(fixedDate: Date, run: () => Promise<T> | T): Promise<T> {
  const RealDate = Date;
  const fixedMs = fixedDate.getTime();
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) {
        super(fixedMs);
      } else {
        super(...(args as [string]));
      }
    }
    static override now(): number {
      return fixedMs;
    }
  }
  (globalThis as unknown as { Date: DateConstructor }).Date = FixedDate as unknown as DateConstructor;
  try {
    return await run();
  } finally {
    (globalThis as unknown as { Date: DateConstructor }).Date = RealDate;
  }
}

function bookNote(name: string, key: string): string {
  return [
    "---",
    `name: ${name}`,
    `book_key: ${key}`,
    "author:",
    "  - 作者",
    "status: 在读",
    "---",
    ""
  ].join("\n");
}

function excerptNote(quote: string, key: string): string {
  return [
    "---",
    "created: 2024/01/01",
    `book_key: ${key}`,
    `quote: ${quote}`,
    `book: "[[${key}]]"`,
    "insight:",
    "chapter:",
    "page:",
    "tags:",
    "mood:",
    "---",
    ""
  ].join("\n");
}

/* =====================================================================
   1. 单一通用默认值与既有保存值保留
   ===================================================================== */
console.log("单一通用默认值（仅新装/缺键）");
{
  const fromNull = normalizeSettings(null);
  const fromEmpty = normalizeSettings({});
  check(
    "constants：默认目录 Books / Excerpts 与摘抄前缀「摘抄」",
    DEFAULT_BOOKS_FOLDER === "Books"
      && DEFAULT_EXCERPTS_FOLDER === "Excerpts"
      && DEFAULT_EXCERPT_FILE_PREFIX === "摘抄"
  );
  for (const [label, normalized] of [["null", fromNull], ["缺键", fromEmpty]] as const) {
    check(
      `normalizeSettings(${label}) 新默认：Books / Excerpts / 不加书名号 / 内置卡片墙 / 在读`,
      normalized.booksFolder === "Books"
        && normalized.excerptsFolder === "Excerpts"
        && normalized.wrapNameInBookBrackets === false
        && normalized.bookCardsMode === "embed"
        && normalized.defaultStatus === "在读"
        && normalized.includeDataviewSection === true,
      JSON.stringify(normalized)
    );
  }
  check(
    "DEFAULT_SETTINGS 与 normalizeSettings 默认保持一致",
    DEFAULT_SETTINGS.booksFolder === "Books"
      && DEFAULT_SETTINGS.excerptsFolder === "Excerpts"
      && DEFAULT_SETTINGS.wrapNameInBookBrackets === false
      && DEFAULT_SETTINGS.bookCardsMode === "embed"
      && DEFAULT_SETTINGS.defaultStatus === "在读"
  );

  const namingApp = new App({});
  const namingBooks = new BookService(namingApp as never, () => fromNull);
  const namedBook = await namingBooks.createBook({
    name: "默认命名书",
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
    "默认新书命名为「书名.md」而非《书名》.md",
    namedBook !== null && namedBook.path === "Books/默认命名书.md",
    namedBook?.path
  );
}

console.log("既有 data.json 保存值原样保留");
{
  const legacySaved = normalizeSettings({
    booksFolder: "Books",
    excerptsFolder: "读书卡片",
    wrapNameInBookBrackets: true,
    bookCardsMode: "dataviewjs",
    defaultStatus: "读完",
    moods: ["冷静", "专注"],
    moodColors: { "专注": "#FF8800" },
    includeDataviewSection: true,
    includeThinkingCallouts: false,
    homeFile: "Legacy/Home.base",
    aiModel: {
      runtime: "ollama",
      apiBaseUrl: "http://localhost:11434/v1",
      apiKey: "sk-old",
      model: "qwen2.5"
    }
  });
  check(
    "旧 data.json 的目录 / 书名号 / 卡片墙 / 状态 / 旧字段全部保持原样",
    legacySaved.booksFolder === "Books"
      && legacySaved.excerptsFolder === "读书卡片"
      && legacySaved.wrapNameInBookBrackets === true
      && legacySaved.bookCardsMode === "dataviewjs"
      && legacySaved.includeDataviewSection === true
      && legacySaved.defaultStatus === "读完"
      && legacySaved.moods.join(",") === "冷静,专注"
      && legacySaved.moodColors["专注"] === "#ff8800"
      && legacySaved.homeFile === "Legacy/Home.base"
      && legacySaved.aiModel.runtime === "ollama"
      && legacySaved.aiModel.apiBaseUrl === "http://localhost:11434/v1"
      && legacySaved.aiModel.apiKey === "sk-old"
      && legacySaved.aiModel.model === "qwen2.5"
      && !("includeThinkingCallouts" in legacySaved),
    JSON.stringify(legacySaved)
  );
  const customSaved = normalizeSettings({
    booksFolder: "我的书",
    excerptsFolder: "我的摘抄",
    wrapNameInBookBrackets: true,
    bookCardsMode: "none",
    defaultStatus: "想读"
  });
  check(
    "自定义保存值同样不被新默认覆盖",
    customSaved.booksFolder === "我的书"
      && customSaved.excerptsFolder === "我的摘抄"
      && customSaved.wrapNameInBookBrackets === true
      && customSaved.bookCardsMode === "none"
      && customSaved.defaultStatus === "想读"
  );
}

/* =====================================================================
   2. 摘抄文件命名：摘抄_YYYY-MM-DD-HH-mm-ss.md + 同秒 -1 + 旧文件可读
   ===================================================================== */
console.log("摘抄命名与旧文件兼容");
{
  const app = new App({
    "Books/命名测试书.md": bookNote("命名测试书", "NAMINGKEY"),
    "Excerpts/文章摘要_2024-01-01-08-00-00.md": excerptNote("旧前缀摘抄仍可读", "NAMINGKEY")
  });
  const settings = normalizeSettings(null);
  const books = new BookService(app as never, () => settings);
  const excerpts = new ExcerptService(app as never, () => settings, books);
  const book = books.getBookByPath("Books/命名测试书.md")!;
  const fixedNow = new Date(2026, 3, 11, 11, 45, 10);
  const expectedStamp = timestampForFilename(fixedNow);

  const createdPaths = await withFixedNow(fixedNow, async () => {
    const first = await excerpts.createExcerpt({
      book,
      quote: "新建摘抄一",
      chapter: "",
      page: "",
      insight: "",
      tags: [],
      mood: ""
    });
    const second = await excerpts.createExcerpt({
      book,
      quote: "新建摘抄二",
      chapter: "",
      page: "",
      insight: "",
      tags: [],
      mood: ""
    });
    return [first.path, second.path];
  });
  check(
    "新建摘抄文件名为 摘抄_YYYY-MM-DD-HH-mm-ss.md 且同秒追加 -1",
    createdPaths[0] === `Excerpts/摘抄_${expectedStamp}.md`
      && createdPaths[1] === `Excerpts/摘抄_${expectedStamp}-1.md`
      && app.vault.getAbstractFileByPath("Excerpts") !== null,
    createdPaths.join(" | ")
  );

  const importedDate = new Date(2024, 0, 2, 10, 0, 0);
  const imported1 = await excerpts.createImportedExcerpt({
    bookKey: "NAMINGKEY",
    bookBasename: "命名测试书",
    quote: "导入摘抄一",
    insight: "",
    created: importedDate
  });
  const imported2 = await excerpts.createImportedExcerpt({
    bookKey: "NAMINGKEY",
    bookBasename: "命名测试书",
    quote: "导入摘抄二",
    insight: "",
    created: importedDate
  });
  check(
    "导入摘抄沿用来源时间命名，前缀为 摘抄_ 且同秒追加 -1",
    imported1.path === "Excerpts/摘抄_2024-01-02-10-00-00.md"
      && imported2.path === "Excerpts/摘抄_2024-01-02-10-00-00-1.md",
    `${imported1.path} | ${imported2.path}`
  );

  const all = excerpts.listExcerpts();
  const oldExcerpt = all.find((item) => item.path === "Excerpts/文章摘要_2024-01-01-08-00-00.md");
  check(
    "旧 文章摘要_ 文件仍在默认摘抄目录正常读取与展示",
    oldExcerpt !== undefined
      && oldExcerpt.quote === "旧前缀摘抄仍可读"
      && all.some((item) => item.path === imported1.path),
    JSON.stringify(all.map((item) => item.path))
  );
  const customSettings = normalizeSettings({ excerptsFolder: "读书卡片" });
  const oldFolderApp = new App({
    "读书卡片/文章摘要_2024-01-01-08-00-00.md": excerptNote("旧目录旧前缀仍可读", "OLDKEY")
  });
  const oldFolderExcerpts = new ExcerptService(
    oldFolderApp as never,
    () => customSettings,
    new BookService(oldFolderApp as never, () => customSettings)
  );
  check(
    "既有 data.json 的旧摘抄目录 读书卡片/ 中旧文件仍可扫描",
    oldFolderExcerpts.listExcerpts().some(
      (item) => item.path === "读书卡片/文章摘要_2024-01-01-08-00-00.md" && item.quote === "旧目录旧前缀仍可读"
    )
  );

  const planItem = {
    sourceId: "s-plan",
    filenameStamp: "2024-01-02-10-00-00",
    sourceDate: new Date(2024, 0, 2, 10, 0, 0)
  } as unknown as ImportParsedItem;
  check(
    "导入预览路径规划使用 摘抄_ 前缀并处理同秒 -1 冲突",
    planImportFileNames([planItem], [], "Excerpts")["s-plan"] === "Excerpts/摘抄_2024-01-02-10-00-00.md"
      && planImportFileNames([planItem], ["Excerpts/摘抄_2024-01-02-10-00-00.md"], "Excerpts")["s-plan"]
        === "Excerpts/摘抄_2024-01-02-10-00-00-1.md"
  );
}

/* =====================================================================
   3. 欢迎起步卡判定、DOM 文案与回调
   ===================================================================== */
console.log("欢迎起步卡显示判定与 DOM 烟测");
{
  check(
    "仅空库且无筛选时显示欢迎起步卡",
    shouldShowWelcomeCard(0, 0, false) === true
      && shouldShowWelcomeCard(1, 0, false) === false
      && shouldShowWelcomeCard(0, 1, false) === false
      && shouldShowWelcomeCard(0, 0, true) === false
      && shouldShowWelcomeCard(2, 3, true) === false
  );

  const doc = new MockDocument();
  const parent = doc.createElement("div");
  doc.body.appendChild(parent);
  let importClicks = 0;
  let newBookClicks = 0;
  let settingsClicks = 0;
  renderWelcomeCard(parent as unknown as HTMLElement, {
    booksFolder: "我的书",
    excerptsFolder: "我的摘抄",
    onImport: () => { importClicks += 1; },
    onNewBook: () => { newBookClicks += 1; },
    onOpenSettings: () => { settingsClicks += 1; }
  });

  const text = parent.textContent;
  check(
    "欢迎卡包含标题 / 副标题 / 存储位置 / 两行动与底部信任说明",
    text.includes("欢迎使用拾墨 Glean")
      && text.includes("把书摘沉淀为本地 Markdown 卡片，用费曼六步与 AI 教练深化思考。")
      && text.includes("存储位置")
      && text.includes("目录不存在时将自动创建")
      && text.includes("更改目录")
      && text.includes("导入 Kindle / Apple Books 高亮")
      && text.includes("一键批量导入本地划线，自动去重且不覆盖笔记修改")
      && text.includes("新建第一本书")
      && text.includes("手动添加正在读的书，立即开始整理摘抄")
      && text.includes("全部数据保存为你库中的本地纯 Markdown 笔记，不绑定云端；AI 教练可选且默认关闭。"),
    text
  );
  check(
    "存储位置读取当前设置目录而非写死展示",
    parent.querySelector(".zz-welcome-path-books")?.textContent === "我的书/"
      && parent.querySelector(".zz-welcome-path-excerpts")?.textContent === "我的摘抄/"
      && !text.includes("Books/")
      && !text.includes("Excerpts/")
  );
  check(
    "欢迎卡不包含任何示例书 / 示例数据入口与文案",
    !text.includes("示例")
      && !text.includes("生成示例")
      && !text.includes("示例数据")
  );
  check(
    "欢迎卡结构包含书本图标 / 盾牌图标 / 更改目录箭头",
    Boolean(parent.querySelector(".zz-welcome-card"))
      && Boolean(parent.querySelector(".zz-welcome-emblem [data-icon=\"book-open\"]"))
      && Boolean(parent.querySelector(".zz-welcome-footer-icon [data-icon=\"shield\"]"))
      && Boolean(parent.querySelector(".zz-welcome-change-chevron [data-icon=\"chevron-right\"]"))
      && Boolean(parent.querySelector(".zz-welcome-action.is-primary [data-icon=\"download\"]"))
  );

  parent.querySelector(".zz-welcome-action.is-primary")?.click();
  check(
    "点击「导入 Kindle / Apple Books 高亮」触发导入回调",
    importClicks === 1 && newBookClicks === 0 && settingsClicks === 0,
    `${importClicks}/${newBookClicks}/${settingsClicks}`
  );
  parent.querySelector("[data-welcome-action=\"new-book\"]")?.click();
  check(
    "点击「新建第一本书」触发新建书籍回调",
    importClicks === 1 && newBookClicks === 1 && settingsClicks === 0,
    `${importClicks}/${newBookClicks}/${settingsClicks}`
  );
  parent.querySelector(".zz-welcome-change-btn")?.click();
  check(
    "点击「更改目录」触发打开设置回调",
    importClicks === 1 && newBookClicks === 1 && settingsClicks === 1,
    `${importClicks}/${newBookClicks}/${settingsClicks}`
  );

  const forbiddenTerms = ["渲染块", "callout", "骨架", "glean-book", "dataviewjs", "信息卡片块", "frontmatter", "schema"];
  const welcomeSource = await readFile("src/ui/welcome-card.ts", "utf8");
  check(
    "欢迎卡文案不含内部实现术语",
    forbiddenTerms.every((term) => !text.includes(term))
      && forbiddenTerms.every((term) => !welcomeSource.includes(term))
  );
}

/* =====================================================================
   4. 工作台 DOM：空库顶栏 / 欢迎卡 / 筛选空态 / 数据变化响应式
   ===================================================================== */
console.log("工作台空库 / 非空库 / 筛选空态 DOM 烟测");
{
  const doc = new MockDocument();
  const globals = globalThis as unknown as {
    document: unknown;
    HTMLElement: unknown;
    window: unknown;
  };
  globals.document = doc;
  globals.HTMLElement = MockElement;
  globals.window = doc.defaultView;

  function createView(files: Record<string, string>, overrides: Record<string, unknown> = {}) {
    const app = new App(files);
    const settings = normalizeSettings(overrides);
    const books = new BookService(app as never, () => settings);
    const excerpts = new ExcerptService(app as never, () => settings, books);
    const openedSettings: Array<string | undefined> = [];
    const plugin = {
      app,
      settings,
      books,
      excerpts,
      manifest: { id: "zhaizhai" },
      openSettings: async (field?: string): Promise<void> => {
        openedSettings.push(field);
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
      view,
      container,
      root: container.children[1],
      openedSettings
    };
  }

  const empty = createView({});
  const emptyText = empty.root.textContent;
  const emptyTopbar = empty.root.querySelector(".zz-topbar");
  check(
    "空库书架显示欢迎起步卡且默认展示 Books/ 与 Excerpts/",
    Boolean(empty.root.querySelector(".zz-welcome-card"))
      && emptyText.includes("欢迎使用拾墨 Glean")
      && emptyText.includes("Books/")
      && emptyText.includes("Excerpts/")
  );
  check(
    "空库顶栏主按钮为 + 新建书籍（而非 + 新建摘抄）",
    Boolean(emptyTopbar)
      && emptyTopbar?.querySelector(".zz-btn-primary")?.textContent?.includes("新建书籍") === true
      && !emptyTopbar?.textContent?.includes("新建摘抄")
      && empty.root.querySelectorAll(".zz-topbar-actions .zz-btn").length === 2,
    emptyTopbar?.textContent
  );
  const emptySettingsBtn = emptyTopbar?.querySelector(".zz-topbar-settings-btn");
  check(
    "空库顶栏右侧显示设置图标按钮（aria-label 打开拾墨设置）",
    Boolean(emptySettingsBtn)
      && emptySettingsBtn?.getAttribute("aria-label") === "打开拾墨设置"
      && Boolean(emptySettingsBtn?.querySelector("[data-icon=\"settings\"]"))
  );
  emptySettingsBtn?.click();
  check(
    "点击顶栏设置图标调用插件 openSettings",
    empty.openedSettings.length === 1 && empty.openedSettings[0] === undefined,
    JSON.stringify(empty.openedSettings)
  );
  empty.root.querySelector(".zz-welcome-change-btn")?.click();
  check(
    "欢迎卡「更改目录」调用插件 openSettings 并定位书籍目录",
    empty.openedSettings.length === 2 && empty.openedSettings[1] === "booksFolder",
    JSON.stringify(empty.openedSettings)
  );

  // 空库处于筛选状态：保留既有「没有匹配的书籍 + 重置筛选」空态
  (empty.view as unknown as { bookSearch: string }).bookSearch = "不存在的书";
  empty.view.render();
  const filteredText = empty.container.children[1].textContent;
  check(
    "空库有搜索筛选条件时隐藏欢迎卡并保留重置筛选空态",
    !empty.container.children[1].querySelector(".zz-welcome-card")
      && filteredText.includes("没有匹配的书籍。")
      && filteredText.includes("重置筛选")
  );
  const resetBtn = empty.container.children[1]
    .querySelectorAll("button")
    .find((button) => button.textContent === "重置筛选");
  resetBtn?.click();
  check(
    "重置筛选后空库恢复欢迎起步卡",
    Boolean(empty.container.children[1].querySelector(".zz-welcome-card"))
  );

  // 外部写入首本书后重绘：欢迎卡消失，切回正常书架
  await empty.app.vault.create(
    "Books/第一本书.md",
    bookNote("第一本书", "FIRSTBOOKKEY")
  );
  empty.view.render();
  const afterBookRoot = empty.container.children[1];
  check(
    "新增首本书后重绘自动切回正常书架（欢迎卡消失）",
    !afterBookRoot.querySelector(".zz-welcome-card")
      && Boolean(afterBookRoot.querySelector(".zz-book-card"))
      && afterBookRoot.querySelector(".zz-book-name")?.textContent === "第一本书"
  );

  // 有摘抄但无书籍：同样不显示欢迎卡
  const excerptsOnly = createView({
    "Excerpts/摘抄_2024-01-02-10-00-00.md": excerptNote("只有摘抄", "ONLYEXCERPTKEY")
  });
  const excerptsOnlyRoot = excerptsOnly.container.children[1];
  check(
    "仅有摘抄（无书籍）时不显示欢迎起步卡且保留既有空态",
    !excerptsOnlyRoot.querySelector(".zz-welcome-card")
      && excerptsOnlyRoot.textContent.includes("还没有书籍，点击右上角「新建书籍」开始记录。")
  );

  // 非空库：保留原有三按钮行为，设置图标常驻，筛选无结果不出现欢迎卡
  const nonEmpty = createView({
    "Books/已有书.md": bookNote("已有书", "EXISTKEY"),
    "Excerpts/摘抄_2024-01-02-10-00-00.md": excerptNote("已有摘抄", "EXISTKEY")
  });
  const nonEmptyRoot = nonEmpty.container.children[1];
  const nonEmptyTopbar = nonEmptyRoot.querySelector(".zz-topbar");
  check(
    "非空库保持原有导入 / 新建书籍 / 新建摘抄按钮，主按钮仍为新建摘抄",
    Boolean(nonEmptyTopbar)
      && nonEmptyTopbar?.textContent?.includes("导入") === true
      && nonEmptyTopbar?.textContent?.includes("新建书籍") === true
      && nonEmptyTopbar?.querySelector(".zz-btn-primary")?.textContent?.includes("新建摘抄") === true
      && Boolean(nonEmptyTopbar?.querySelector(".zz-topbar-settings-btn"))
  );
  check(
    "非空库不显示欢迎起步卡",
    !nonEmptyRoot.querySelector(".zz-welcome-card")
  );
  (nonEmpty.view as unknown as { bookSearch: string }).bookSearch = "找不到";
  nonEmpty.view.render();
  check(
    "非空库筛选无结果时仍走既有「没有匹配的书籍」空态而非欢迎卡",
    !nonEmpty.container.children[1].querySelector(".zz-welcome-card")
      && nonEmpty.container.children[1].textContent.includes("没有匹配的书籍。")
  );
}

/* =====================================================================
   5. 插件 openSettings 安全打开 / 降级
   ===================================================================== */
console.log("插件 openSettings 安全打开与 Notice 降级");
{
  const plugin = new ZhaiZhaiPlugin();
  const calls: string[] = [];
  const focused: Array<string | undefined> = [];
  (plugin as unknown as { app: unknown }).app = {
    setting: {
      open: () => calls.push("open"),
      openTabById: (id: string) => calls.push(`tab:${id}`)
    }
  };
  (plugin as unknown as { manifest: unknown }).manifest = { id: "zhaizhai" };
  (plugin as unknown as { settingTab: unknown }).settingTab = {
    focusFolderInput: (field: string): boolean => {
      focused.push(field);
      return true;
    }
  };
  Notice.messages.length = 0;
  await plugin.openSettings();
  check(
    "openSettings 调用 Obsidian 设置页 API 定位拾墨设置 tab",
    calls.join(",") === "open,tab:zhaizhai" && Notice.messages.length === 0,
    `${calls.join(",")} / ${Notice.messages.join("|")}`
  );
  await plugin.openSettings("excerptsFolder");
  check(
    "openSettings(focusField) 聚焦对应目录输入框",
    focused.join(",") === "excerptsFolder"
      && calls.length === 4
      && calls[2] === "open"
      && calls[3] === "tab:zhaizhai"
  );

  (plugin as unknown as { app: unknown }).app = {};
  Notice.messages.length = 0;
  await plugin.openSettings();
  check(
    "设置页 API 不可用时 Notice 降级提示且不抛错",
    Notice.messages.length === 1 && Notice.messages[0].includes("无法打开拾墨设置"),
    JSON.stringify(Notice.messages)
  );

  const originalError = console.error;
  console.error = () => undefined;
  try {
    (plugin as unknown as { app: unknown }).app = {
      setting: {
        open: () => {
          throw new Error("setting api failed");
        },
        openTabById: () => undefined
      }
    };
    Notice.messages.length = 0;
    let threw = false;
    try {
      await plugin.openSettings();
    } catch {
      threw = true;
    }
    check(
      "设置页 API 抛错时安全捕获并 Notice 降级",
      !threw && Notice.messages.length === 1 && Notice.messages[0].includes("无法打开拾墨设置")
    );
  } finally {
    console.error = originalError;
  }
}

/* =====================================================================
   6. 欢迎卡样式静态断言
   ===================================================================== */
console.log("欢迎卡样式静态约束");
{
  const css = await readFile("styles.css", "utf8");
  const startMarker = "/* ===== 欢迎起步卡（空库首屏，严格限定 .zz-welcome-* 作用域） ===== */";
  const endMarker = "/* ===== 欢迎起步卡结束 ===== */";
  const start = css.indexOf(startMarker);
  const end = css.indexOf(endMarker, start);
  const welcomeCss = start >= 0 && end > start ? css.slice(start, end) : "";
  check("styles.css 含独立欢迎起步卡样式段", welcomeCss.length > 1000, `len=${welcomeCss.length}`);
  check(
    "欢迎卡宽屏居中 max-width 710px 且双行动 1.18fr / 1fr 并排",
    welcomeCss.includes("max-width: 710px")
      && welcomeCss.includes("grid-template-columns: 1.18fr 1fr")
      && welcomeCss.includes(".zz-welcome-card")
      && welcomeCss.includes(".zz-welcome-storage")
      && welcomeCss.includes(".zz-welcome-actions")
      && welcomeCss.includes(".zz-welcome-action.is-primary")
      && welcomeCss.includes(".zz-welcome-footer")
  );
  check(
    "欢迎卡浅 / 深色可读样式存在",
    welcomeCss.includes(".theme-dark .zhaizhai-view .zz-welcome-card")
      && welcomeCss.includes(".theme-dark .zhaizhai-view .zz-welcome-action.is-primary")
      && welcomeCss.includes("var(--zz-accent)")
      && welcomeCss.includes("var(--zz-text)")
  );
  check(
    "欢迎卡 ≤600px 窄屏换行与全宽单列堆叠",
    welcomeCss.includes("@container zz (max-width: 600px)")
      && welcomeCss.includes("@media (max-width: 600px)")
      && /\.zz-welcome-actions\s*\{[^}]*grid-template-columns:\s*1fr/s.test(welcomeCss)
      && /\.zz-welcome-storage\s*\{[^}]*flex-direction:\s*column/s.test(welcomeCss)
      && /\.zz-welcome-change-btn\s*\{[^}]*align-self:\s*flex-start/s.test(welcomeCss)
  );
  check(
    "欢迎卡按钮具备可见 focus-visible 焦点环",
    welcomeCss.includes(".zz-welcome-action:focus-visible")
      && welcomeCss.includes(".zz-welcome-change-btn:focus-visible")
      && welcomeCss.includes("outline: 2px solid var(--zz-accent)")
  );
  check(
    "欢迎卡样式零 !important 且无全局 / 笔记 / 卡片块选择器",
    !welcomeCss.includes("!important")
      && !welcomeCss.includes("markdown-preview")
      && !welcomeCss.includes("Properties")
      && !welcomeCss.includes(".zz-book-embed")
      && !welcomeCss.includes(":root")
      && !/^\s*body\b/m.test(welcomeCss)
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} welcome test(s) failed`);
  process.exit(1);
}
console.log("all welcome tests passed");
