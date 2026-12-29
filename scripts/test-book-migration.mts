/**
 * Item 76 旧版摘抄卡片墙转换测试：
 * - 纯逻辑：旧版/新版 dataviewjs 卡片墙识别、CRLF、普通/自定义 dataviewjs 跳过、
 *   已有 zhaizhai-book 幂等、多个匹配块全量替换、仅替换围栏块并完整保留其余内容；
 * - 服务：扫描目录过滤（仅 booksFolder，不碰摘抄目录）、确认前零写入、确认后只处理可转换文件、
 *   单文件失败继续与统计、文件在确认前变化时跳过不误写；
 * - 命令与弹窗：onload 注册命令、命令面板名称、Modal 文件列表/跳过说明/取消/Esc/确认、
 *   监听清理、无待转换 Notice、转换完成 Notice。
 */
import { readFile } from "node:fs/promises";
import { App, Notice, TFile } from "./mocks/obsidian-mock.ts";
import { MockDocument, MockEvent } from "./mocks/dom-mock.ts";
import {
  convertLegacyCardBlock,
  detectLegacyCardBlock,
  isAlreadyConverted
} from "../src/utils/book-card-migration.ts";
import {
  executeBookCardMigration,
  formatCardMigrationNotice,
  listBookMarkdownFiles,
  openBookCardMigrationFlow,
  scanBookCardMigration
} from "../src/services/book-card-migration-service.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";
import ZhaiZhaiPlugin from "../src/main.ts";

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

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start <= timeoutMs) {
    if (predicate()) return true;
    await sleep(5);
  }
  return predicate();
}

function legacyCardWallBody(options: { moodHooks?: boolean; emDash?: boolean; comment?: boolean } = {}): string {
  const moodHooks = options.moodHooks ?? false;
  const emDash = options.emDash ?? false;
  const comment = options.comment ?? false;
  const lines = [
    "const current = dv.current();",
    "const currentBookKey = current?.book_key;",
    "if (!currentBookKey) {",
    '  dv.paragraph("当前页面没有读取到 book_key 请先设置");',
    "} else {",
    "  const pages = dv.pages('\"读书卡片\"')",
    "    .where(p => p.quote && p.book_key && p.book_key === currentBookKey)",
    "    .array();",
    ...(comment ? ["  // Fisher-Yates 洗牌：每次渲染随机卡片顺序"] : []),
    "  for (let i = pages.length - 1; i > 0; i--) {",
    "    const j = Math.floor(Math.random() * (i + 1));",
    "    [pages[i], pages[j]] = [pages[j], pages[i]];",
    "  }",
    '  const container = dv.el("div", "", { cls: "x-card-grid" });',
    "  for (const p of pages) {",
    moodHooks
      ? '    const card = container.createEl("article", { cls: "x-card x-card-clickable zz-mood", attr: { "data-zz-mood": p.mood } });'
      : '    const card = container.createEl("article", { cls: `x-card x-card-clickable ${p.mood ? "x-mood" : ""}` });',
    '    card.addEventListener("click", () => { app.workspace.openLinkText(p.file.path, "", false); });',
    emDash
      ? '    foot.createEl("div", { cls: "x-source", text: `——节选自${p.book}` });'
      : '    foot.createEl("div", { cls: "x-source", text: `--节选自${p.book}` });',
    "  }",
    "}"
  ];
  return lines.join("\n");
}

const PREFIX = "---\nname: 测试书\nbook_key: KEY-076\n---\n## 读书卡片\n\n";
const SUFFIX = "\n\n> [!quote] 教练点评\n> 这段点评应原样保留\n";
const EMBED_BLOCK = "```zhaizhai-book\nsort: random\n```";

function bookMarkdown(body: string, prefix = PREFIX, suffix = SUFFIX): string {
  return `${prefix}\`\`\`dataviewjs\n${body}\n\`\`\`${suffix}`;
}

function toCrlf(value: string): string {
  return value.replace(/\r?\n/g, "\r\n");
}

function settingsWith(overrides: Record<string, unknown> = {}): typeof DEFAULT_SETTINGS {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

/* =====================================================================
   1. 旧版 / 新版模板识别与精确替换
   ===================================================================== */
console.log("旧版 / 新版卡片墙模板识别与精确替换");
{
  const oldBody = legacyCardWallBody({ comment: true, emDash: false });
  const oldContent = bookMarkdown(oldBody);
  const expectedOld = `${PREFIX}${EMBED_BLOCK}${SUFFIX}`;

  check("旧版模板（无 zz-mood / --节选自 / 注释）被识别为卡片墙", detectLegacyCardBlock(oldContent));
  check("已有 zhaizhai-book 判定为未转换前 false", !isAlreadyConverted(oldContent));
  const oldResult = convertLegacyCardBlock(oldContent);
  check(
    "旧版块替换为 ```zhaizhai-book（sort: random）且仅替换围栏块",
    oldResult.status === "converted"
      && oldResult.content === expectedOld
      && oldResult.convertedCount === 1
      && oldResult.preservedCustomCount === 0,
    JSON.stringify(oldResult)
  );
  check(
    "转换后保留 frontmatter / 标题 / 块前后空行 / 文末教练点评",
    oldResult.content.startsWith(PREFIX)
      && oldResult.content.endsWith(SUFFIX)
      && oldResult.content.includes("> [!quote] 教练点评\n> 这段点评应原样保留\n")
  );
  check(
    "转换后不再被识别为旧卡片墙，且 isAlreadyConverted 为 true",
    !detectLegacyCardBlock(oldResult.content) && isAlreadyConverted(oldResult.content)
  );
  const oldAgain = convertLegacyCardBlock(oldResult.content);
  check(
    "同一文件再次转换幂等（already-converted 且内容不变）",
    oldAgain.status === "already-converted" && oldAgain.content === oldResult.content
  );

  const newTemplate = await readFile("src/assets/book-cards.dataview.txt", "utf8");
  const newBody = newTemplate.split("{{EXCERPTS_FOLDER}}").join("读书卡片");
  check(
    "当前资产中的新模板同时含 zz-mood 与 data-zz-mood（用于区分新旧模板）",
    newBody.includes("zz-mood") && newBody.includes("data-zz-mood") && newBody.includes("x-card")
  );
  const newContent = bookMarkdown(newBody);
  check("新版模板（含 zz-mood / data-zz-mood / ——节选自）同样被识别为卡片墙", detectLegacyCardBlock(newContent));
  const newResult = convertLegacyCardBlock(newContent);
  check(
    "新版模板同样精确替换为 zhaizhai-book 块并保留全文其他内容",
    newResult.status === "converted"
      && newResult.content === expectedOld
      && newResult.convertedCount === 1,
    JSON.stringify(newResult)
  );

  const moodHooksBody = legacyCardWallBody({ moodHooks: true, emDash: true });
  const moodHooksResult = convertLegacyCardBlock(bookMarkdown(moodHooksBody));
  check(
    "带 zz-mood / data-zz-mood / ——节选自 的旧版变体同样可转换",
    moodHooksResult.status === "converted" && moodHooksResult.content === expectedOld
  );
  check(
    "旧版与新版模板源码确实不同但转换结果一致",
    oldBody !== newBody
      && moodHooksBody.includes("data-zz-mood")
      && oldBody.includes("--节选自")
      && moodHooksBody.includes("——节选自")
  );

  const noTrailingNewline = `${PREFIX}${EMBED_BLOCK}`;
  const noTrailingSource = `${PREFIX}\`\`\`dataviewjs\n${oldBody}\n\`\`\``;
  const noTrailingResult = convertLegacyCardBlock(noTrailingSource);
  check(
    "文件末尾无换行时也精确保留（不额外追加换行）",
    noTrailingResult.status === "converted" && noTrailingResult.content === noTrailingNewline
  );
}

/* =====================================================================
   2. CRLF / 空行 / 围栏变体
   ===================================================================== */
console.log("CRLF / 空行 / 围栏变体");
{
  const body = legacyCardWallBody({ comment: true });
  const lfContent = bookMarkdown(body);
  const expectedLf = `${PREFIX}${EMBED_BLOCK}${SUFFIX}`;
  const crlfContent = toCrlf(lfContent);
  check("CRLF 正文可识别旧卡片墙", detectLegacyCardBlock(crlfContent));
  const crlfResult = convertLegacyCardBlock(crlfContent);
  check(
    "CRLF 转换结果保留 CRLF，插入块使用 CRLF，无裸 LF",
    crlfResult.status === "converted"
      && crlfResult.content === toCrlf(expectedLf)
      && !/(?<!\r)\n/.test(crlfResult.content)
      && crlfResult.content.includes("```zhaizhai-book\r\nsort: random\r\n```"),
    JSON.stringify(crlfResult.content)
  );
  const crlfAgain = convertLegacyCardBlock(crlfResult.content);
  check(
    "CRLF 已转换内容再次调用幂等",
    crlfAgain.status === "already-converted" && crlfAgain.content === crlfResult.content
  );

  const spacedContent = `# 标题\n\n\n\`\`\`dataviewjs\n${body}\n\`\`\`\n\n\n正文继续\n`;
  const spacedResult = convertLegacyCardBlock(spacedContent);
  check(
    "围栏前后多个空行与后续正文原样保留",
    spacedResult.status === "converted"
      && spacedResult.content === `# 标题\n\n\n${EMBED_BLOCK}\n\n\n正文继续\n`
  );

  const tildeContent = `前言\n\n~~~dataviewjs\n${body}\n~~~\n\n后记\n`;
  check("波浪线围栏的旧卡片墙也可识别并转换", detectLegacyCardBlock(tildeContent));
  check(
    "转换波浪线围栏块后替换为标准 ```zhaizhai-book 块",
    convertLegacyCardBlock(tildeContent).content === `前言\n\n${EMBED_BLOCK}\n\n后记\n`
  );
}

/* =====================================================================
   3. 普通 / 自定义 dataviewjs 跳过与多块处理
   ===================================================================== */
console.log("普通 / 自定义 dataviewjs 跳过与多块处理");
{
  const plainDataview = "---\nname: 普通笔记\n---\n```dataviewjs\nconst pages = dv.pages('\"笔记\"').where(p => p.tag);\ndv.table(pages);\n```\n";
  check("无 x-card 的普通 dataviewjs 不被误识别", !detectLegacyCardBlock(plainDataview));
  const plainResult = convertLegacyCardBlock(plainDataview);
  check(
    "普通 dataviewjs 返回 custom-dataviewjs 且内容不变",
    plainResult.status === "custom-dataviewjs" && plainResult.content === plainDataview
  );

  const customCard = "```dataviewjs\nconst el = dv.el(\"div\", \"我的卡片\", { cls: \"x-card\" });\ndv.paragraph(el);\n```\n";
  check(
    "含 x-card 但无 dv.pages / dv.current+book_key 的自定义块不误识别",
    !detectLegacyCardBlock(customCard)
      && convertLegacyCardBlock(customCard).status === "custom-dataviewjs"
      && convertLegacyCardBlock(customCard).content === customCard
  );

  const customCurrentNoKey = "```dataviewjs\nconst current = dv.current();\ndv.el(\"div\", current.file.name, { cls: \"x-card\" });\n```\n";
  check(
    "含 x-card 与 dv.current 但无 book_key 的自定义块被跳过",
    convertLegacyCardBlock(customCurrentNoKey).status === "custom-dataviewjs"
      && convertLegacyCardBlock(customCurrentNoKey).content === customCurrentNoKey
  );

  const nonDataview = "```js\nconst marker = \"x-card dv.pages dv.current book_key\";\n```\n";
  check(
    "非 dataviewjs 围栏块即使含关键字也不处理",
    !detectLegacyCardBlock(nonDataview)
      && convertLegacyCardBlock(nonDataview).status === "no-legacy-block"
      && convertLegacyCardBlock(nonDataview).content === nonDataview
  );

  check(
    "无代码块 / 空内容返回 no-legacy-block 且不改变内容",
    !detectLegacyCardBlock("# 只有正文\n")
      && convertLegacyCardBlock("# 只有正文\n").status === "no-legacy-block"
      && convertLegacyCardBlock("# 只有正文\n").content === "# 只有正文\n"
      && !detectLegacyCardBlock("")
      && convertLegacyCardBlock("").status === "no-legacy-block"
      && convertLegacyCardBlock("").content === ""
  );

  const customBlock = "```dataviewjs\nconst pages = dv.pages('\"笔记\"');\ndv.list(pages);\n```";
  const mixed = `${PREFIX}${customBlock}\n\n中间说明\n\n\`\`\`dataviewjs\n${legacyCardWallBody({ moodHooks: true })}\n\`\`\`${SUFFIX}`;
  const mixedResult = convertLegacyCardBlock(mixed);
  check(
    "同一文件同时含自定义与旧卡片墙时只替换旧卡片墙并保留自定义块",
    mixedResult.status === "converted"
      && mixedResult.convertedCount === 1
      && mixedResult.preservedCustomCount === 1
      && mixedResult.content === `${PREFIX}${customBlock}\n\n中间说明\n\n${EMBED_BLOCK}${SUFFIX}`,
    JSON.stringify(mixedResult)
  );

  const multiBodyA = legacyCardWallBody({ comment: true, emDash: false });
  const multiBodyB = legacyCardWallBody({ moodHooks: true, emDash: true });
  const multi = `${PREFIX}${"```dataviewjs"}\n${multiBodyA}\n\`\`\`\n\n## 第二段\n\n\`\`\`dataviewjs\n${multiBodyB}\n\`\`\`\n\n结语保留\n`;
  const multiResult = convertLegacyCardBlock(multi);
  check(
    "多个旧卡片墙块全部替换，段落标题与结语原样保留",
    multiResult.status === "converted"
      && multiResult.convertedCount === 2
      && multiResult.content === `${PREFIX}${EMBED_BLOCK}\n\n## 第二段\n\n${EMBED_BLOCK}\n\n结语保留\n`,
    JSON.stringify(multiResult)
  );
  check(
    "多个块转换后不含 dataviewjs 旧模板，再次调用幂等",
    !multiResult.content.includes("dv.pages")
      && !multiResult.content.includes("x-card")
      && convertLegacyCardBlock(multiResult.content).status === "already-converted"
      && convertLegacyCardBlock(multiResult.content).content === multiResult.content
  );

  const alreadyWithLegacy = `${PREFIX}${EMBED_BLOCK}\n\n\`\`\`dataviewjs\n${legacyCardWallBody()}\n\`\`\`${SUFFIX}`;
  const alreadyWithLegacyResult = convertLegacyCardBlock(alreadyWithLegacy);
  check(
    "已有 zhaizhai-book 的正文直接跳过（不再改写其中其他块）",
    alreadyWithLegacyResult.status === "already-converted"
      && alreadyWithLegacyResult.content === alreadyWithLegacy
  );
  check(
    "仅含 zhaizhai-book 的正文已转换且不误判为旧卡片墙",
    isAlreadyConverted(`${PREFIX}${EMBED_BLOCK}${SUFFIX}`)
      && !detectLegacyCardBlock(`${PREFIX}${EMBED_BLOCK}${SUFFIX}`)
  );
}

/* Frontmatter literal blocks can contain examples using Markdown fences. */
console.log("Frontmatter 保护");
{
  const literalHeader = [
    "---", "name: 示例书", "book_key: KEY-FM", "example: |",
    "  ```dataviewjs", "  const pages = dv.pages();",
    '  dv.el("div", pages.length, { cls: "x-card" });',
    "  ```", "---", ""
  ].join("\n");
  const headerOnly = literalHeader + "# 正文\n";
  check(
    "frontmatter YAML 块标量中的示例 dataviewjs 不算正文卡片墙",
    !detectLegacyCardBlock(headerOnly)
      && convertLegacyCardBlock(headerOnly).status === "no-legacy-block"
      && convertLegacyCardBlock(headerOnly).content === headerOnly
  );
  const noteWithWall = bookMarkdown(legacyCardWallBody(), literalHeader + "## 读书卡片\n\n", SUFFIX);
  const expected = literalHeader + "## 读书卡片\n\n" + EMBED_BLOCK + SUFFIX;
  check(
    "有正文旧卡片墙时原样保留 frontmatter 的示例代码",
    convertLegacyCardBlock(noteWithWall).content === expected
      && convertLegacyCardBlock(noteWithWall).convertedCount === 1
  );
  const exampleEmbedHeader = [
    "---", "name: 示例书", "example: |",
    "  ```zhaizhai-book", "  sort: random", "  ```", "---", ""
  ].join("\n");
  const withActualWall = bookMarkdown(legacyCardWallBody(), exampleEmbedHeader + "## 读书卡片\n\n", SUFFIX);
  check(
    "frontmatter 内的示例新块不会跳过正文旧块转换并保留 CRLF",
    !isAlreadyConverted(withActualWall)
      && convertLegacyCardBlock(toCrlf(withActualWall)).content === toCrlf(exampleEmbedHeader + "## 读书卡片\n\n" + EMBED_BLOCK + SUFFIX)
  );

  const app = new App({
    "Books/示例.md": headerOnly,
    "Books/正文卡片墙.md": noteWithWall
  });
  const plan = await scanBookCardMigration(app, settingsWith());
  check(
    "实际迁移预览只列出正文有卡片墙的书籍",
    plan.convertible.length === 1 && plan.convertible[0].path === "Books/正文卡片墙.md"
  );
  const result = await executeBookCardMigration(app, plan);
  const headerFile = app.vault.getAbstractFileByPath("Books/示例.md");
  const actualFile = app.vault.getAbstractFileByPath("Books/正文卡片墙.md");
  check(
    "实际迁移仅转换正文，不破坏用户 frontmatter",
    result.converted === 1
      && headerFile instanceof TFile && await app.vault.read(headerFile) === headerOnly
      && actualFile instanceof TFile && await app.vault.read(actualFile) === expected
  );
}

/* =====================================================================
   4. 扫描目录过滤与预览计划
   ===================================================================== */
console.log("扫描目录过滤与预览计划");
const legacyMd = (name: string, extra = ""): string =>
  bookMarkdown(legacyCardWallBody({ comment: true }), `---\nname: ${name}\nbook_key: KEY-${name}\n---\n## 读书卡片\n\n`, `\n\n${extra || "> 笔记保留\n"}`);
const tinyEmbedMd = (name: string): string =>
  `---\nname: ${name}\n---\n## 读书卡片\n\n${EMBED_BLOCK}\n`;
const plainMd = (name: string): string => `---\nname: ${name}\n---\n## 读书卡片\n\n暂无内容。\n`;
const customMd = (): string => "---\nname: 自定义\n---\n```dataviewjs\ndv.paragraph(\"自定义视图\");\n```\n";

const scanSettings = settingsWith();
const scanFiles: Record<string, string> = {
  "Books/《旧书甲》.md": legacyMd("旧书甲"),
  "Books/《旧书乙》.md": legacyMd("旧书乙"),
  "Books/子目录/《旧书丙》.md": legacyMd("旧书丙"),
  "Books/《已转换》.md": tinyEmbedMd("已转换"),
  "Books/《自定义》.md": customMd(),
  "Books/《普通》.md": plainMd("普通"),
  "Books/说明.txt": legacyMd("非Markdown"),
  "读书卡片/摘抄旧内容.md": legacyMd("摘抄目录"),
  "Other/外部旧书.md": legacyMd("外部目录")
};

{
  const app = new App(scanFiles);
  const files = listBookMarkdownFiles(app, scanSettings);
  const paths = files.map((file) => file.path).sort();
  const expectedPaths = [
    "Books/《旧书甲》.md",
    "Books/《旧书乙》.md",
    "Books/子目录/《旧书丙》.md",
    "Books/《已转换》.md",
    "Books/《自定义》.md",
    "Books/《普通》.md"
  ].sort();
  check(
    "扫描仅包含 booksFolder 下的 Markdown（含子目录），排除摘抄目录、外部目录与非 md",
    paths.length === expectedPaths.length
      && paths.every((path, index) => path === expectedPaths[index]),
    JSON.stringify(paths)
  );
  check(
    "扫描结果不含摘抄目录与外部目录文件",
    paths.every((path) => path.startsWith("Books/"))
      && !paths.includes("读书卡片/摘抄旧内容.md")
      && !paths.includes("Other/外部旧书.md")
  );

  const plan = await scanBookCardMigration(app, scanSettings);
  check(
    "预览计划统计可转换 / 已是新块 / 自定义 / 无卡片墙数量",
    plan.convertible.length === 3
      && plan.alreadyConverted === 1
      && plan.customDataviewjs === 1
      && plan.noLegacyBlock === 1
      && plan.scanned === 6
      && plan.readErrors.length === 0,
    JSON.stringify({
      convertible: plan.convertible.map((target) => target.path),
      alreadyConverted: plan.alreadyConverted,
      customDataviewjs: plan.customDataviewjs,
      noLegacyBlock: plan.noLegacyBlock,
      scanned: plan.scanned
    })
  );
  const convertiblePaths = plan.convertible.map((target) => target.path).sort();
  check(
    "可转换列表只包含三本旧卡片墙书籍且附带文件名",
    convertiblePaths.join("|") === ["Books/《旧书甲》.md", "Books/《旧书乙》.md", "Books/子目录/《旧书丙》.md"].sort().join("|")
      && plan.convertible.every((target) => target.name.endsWith(".md") && target.file instanceof TFile)
  );

  const nestedSettings = settingsWith({ booksFolder: "Books", excerptsFolder: "Books/读书卡片" });
  const nestedApp = new App({
    "Books/《旧书甲》.md": legacyMd("旧书甲"),
    "Books/读书卡片/摘抄嵌套.md": legacyMd("嵌套摘抄")
  });
  const nestedPaths = listBookMarkdownFiles(nestedApp, nestedSettings).map((file) => file.path);
  check(
    "摘抄目录嵌套在书籍目录内时也被排除",
    nestedPaths.length === 1 && nestedPaths[0] === "Books/《旧书甲》.md",
    JSON.stringify(nestedPaths)
  );

  const customFolderSettings = settingsWith({ booksFolder: "我的书", excerptsFolder: "摘抄" });
  const customFolderApp = new App({
    "我的书/《自定义目录书》.md": legacyMd("自定义目录书"),
    "Books/《默认目录书》.md": legacyMd("默认目录书")
  });
  const customFolderPaths = listBookMarkdownFiles(customFolderApp, customFolderSettings).map((file) => file.path);
  check(
    "支持 settings.booksFolder 自定义目录且不扫描默认 Books 目录",
    customFolderPaths.length === 1 && customFolderPaths[0] === "我的书/《自定义目录书》.md",
    JSON.stringify(customFolderPaths)
  );

  const errorApp = new App(scanFiles);
  const originalRead = errorApp.vault.read.bind(errorApp.vault);
  errorApp.vault.read = async (file: TFile) => {
    if (file.path === "Books/《旧书乙》.md") throw new Error("读取失败模拟");
    return originalRead(file);
  };
  const errorPlan = await scanBookCardMigration(errorApp, scanSettings);
  check(
    "单个文件读取失败时记录错误并继续扫描其余文件",
    errorPlan.readErrors.length === 1
      && errorPlan.readErrors[0].includes("Books/《旧书乙》.md")
      && errorPlan.readErrors[0].includes("读取失败模拟")
      && errorPlan.convertible.length === 2
      && errorPlan.convertible.every((target) => target.path !== "Books/《旧书乙》.md")
  );
}

/* =====================================================================
   5. 命令注册、确认弹窗与确认前后写入行为
   ===================================================================== */
console.log("命令注册、确认弹窗与确认前后写入行为");
{
  const mockDocument = new MockDocument();
  (globalThis as unknown as { document: unknown }).document = mockDocument;
  Notice.messages.length = 0;

  const app = new App(scanFiles);
  const initialContents = new Map(app.vault.contents);
  const processedPaths: string[] = [];
  const originalProcess = app.vault.process.bind(app.vault);
  app.vault.process = async (file: TFile, fn: (data: string) => string) => {
    processedPaths.push(file.path);
    return originalProcess(file, fn);
  };

  const plugin = new ZhaiZhaiPlugin(
    app as unknown as never,
    { id: "zhaizhai", dir: ".obsidian/plugins/zhaizhai" } as never
  ) as unknown as {
    onload(): Promise<void>;
    settings: typeof DEFAULT_SETTINGS;
    commands: Array<{ id: string; name?: string; callback?: () => unknown }>;
  };
  await plugin.onload();

  const command = plugin.commands.find((entry) => entry.id === "convert-legacy-book-card-walls");
  check(
    "onload 注册命令 convert-legacy-book-card-walls 且名称为「拾墨：转换旧版卡片墙」",
    Boolean(command)
      && command?.name === "拾墨：转换旧版卡片墙"
      && typeof command?.callback === "function",
    JSON.stringify(plugin.commands.map((entry) => ({ id: entry.id, name: entry.name })))
  );
  check(
    "原有命令仍保留（打开拾墨工作台 / 新建书籍 / 新建摘抄）",
    plugin.commands.some((entry) => entry.id === "open-sidebar")
      && plugin.commands.some((entry) => entry.id === "new-book")
      && plugin.commands.some((entry) => entry.id === "new-excerpt")
  );
  check(
    "插件加载与命令注册过程不写入任何笔记，设置保持默认三态",
    processedPaths.length === 0
      && plugin.settings.bookCardsMode === "embed"
      && [...app.vault.contents.entries()].every(([path, content]) => initialContents.get(path) === content)
  );

  // 第一次打开弹窗：确认前零写入 → 点击取消
  await command?.callback?.();
  const modalEl = mockDocument.querySelector(".zz-card-migration-modal");
  check("执行命令后打开确认弹窗且仍未写入任何文件", modalEl !== null && processedPaths.length === 0);
  check(
    "弹窗列出可转换文件数与三个文件名（滚动列表）",
    modalEl !== null
      && modalEl.querySelectorAll(".zz-card-migration-file").length === 3
      && modalEl.querySelector(".zz-card-migration-list") !== null
      && ["《旧书甲》.md", "《旧书乙》.md", "《旧书丙》.md"].every((name) =>
        (modalEl.querySelectorAll(".zz-card-migration-file").map((row) => row.textContent).join("|")).includes(name)
      ),
    modalEl ? modalEl.textContent : "no modal"
  );
  check(
    "弹窗文案包含数量、跳过说明、不可撤销提示与按钮文字",
    modalEl !== null
      && (modalEl.querySelector(".zz-card-migration-summary")?.textContent ?? "").includes("3 本")
      && (modalEl.querySelector(".zz-card-migration-warning")?.textContent ?? "").includes("不可撤销")
      && (modalEl.querySelector(".zz-card-migration-skip")?.textContent ?? "").includes("已是新卡片墙 1 本")
      && (modalEl.querySelector(".zz-card-migration-skip")?.textContent ?? "").includes("自定义 dataviewjs 1 本")
      && (modalEl.querySelector(".zz-card-migration-skip")?.textContent ?? "").includes("无卡片墙 1 本")
      && modalEl.querySelector(".zz-card-migration-cancel")?.textContent === "取消"
      && modalEl.querySelector(".zz-card-migration-confirm")?.textContent === "转换 3 本书"
  );
  const cancelBtn = modalEl?.querySelector(".zz-card-migration-cancel");
  const confirmBtn = modalEl?.querySelector(".zz-card-migration-confirm");
  const keydownModalEl = modalEl;
  check(
    "弹窗打开时注册 modalEl keydown 监听与按钮点击监听",
    keydownModalEl !== null
      && keydownModalEl.listenerCount("keydown") === 1
      && cancelBtn?.listenerCount("click") === 1
      && confirmBtn?.listenerCount("click") === 1
  );
  cancelBtn?.click();
  await sleep(10);
  check(
    "点击取消关闭弹窗、清理监听且零写入",
    processedPaths.length === 0
      && mockDocument.querySelector(".zz-card-migration-modal") === null
      && keydownModalEl !== null
      && !keydownModalEl.isConnected
      && keydownModalEl.listenerCount("keydown") === 0
      && cancelBtn?.listenerCount("click") === 0
      && confirmBtn?.listenerCount("click") === 0
      && [...app.vault.contents.entries()].every(([path, content]) => initialContents.get(path) === content)
      && !Notice.messages.some((message) => message.startsWith("已转换"))
  );

  // 第二次打开弹窗：Esc 关闭
  await command?.callback?.();
  const escModal = mockDocument.querySelector(".zz-card-migration-modal");
  check("再次执行命令可重新打开弹窗", escModal !== null && processedPaths.length === 0);
  escModal?.dispatchEvent(new MockEvent("keydown", { key: "Escape", bubbles: true }));
  check(
    "按 Esc 关闭弹窗并清理监听且零写入",
    processedPaths.length === 0
      && mockDocument.querySelector(".zz-card-migration-modal") === null
      && escModal !== null
      && escModal.listenerCount("keydown") === 0
  );

  // 第三次打开弹窗：点击确认后转换
  Notice.messages.length = 0;
  await command?.callback?.();
  const runModal = mockDocument.querySelector(".zz-card-migration-modal");
  const runConfirm = runModal?.querySelector(".zz-card-migration-confirm");
  const runCancel = runModal?.querySelector(".zz-card-migration-cancel");
  const runModalRef = runModal;
  check(
    "确认前没有发生任何 vault.process 写入，弹窗与按钮就绪",
    runModal !== null
      && runConfirm !== null
      && processedPaths.length === 0
      && [...app.vault.contents.entries()].every(([path, content]) => initialContents.get(path) === content)
  );
  runConfirm?.click();
  await waitFor(() => Notice.messages.some((message) => message.startsWith("已转换")));
  await sleep(20);

  const processedSorted = [...processedPaths].sort();
  const expectedProcessed = ["Books/《旧书甲》.md", "Books/《旧书乙》.md", "Books/子目录/《旧书丙》.md"].sort();
  check(
    "确认后只对可转换的 3 本书调用 vault.process，不碰摘抄目录 / 外部目录 / 非 md",
    processedSorted.length === expectedProcessed.length
      && processedSorted.every((path, index) => path === expectedProcessed[index]),
    JSON.stringify(processedPaths)
  );
  check(
    "转换成功的文件写入 zhaizhai-book 块并保留 frontmatter / 标题 / 尾注",
    ["Books/《旧书甲》.md", "Books/《旧书乙》.md"].every((path) => {
      const content = app.vault.contents.get(path) ?? "";
      return content.includes(EMBED_BLOCK)
        && !content.includes("x-card")
        && !content.includes("dataviewjs")
        && content.startsWith("---\nname: ")
        && content.includes("## 读书卡片")
        && content.includes("> 笔记保留");
    })
  );
  const nestedConverted = app.vault.contents.get("Books/子目录/《旧书丙》.md") ?? "";
  check(
    "子目录中的书籍同样转换成功",
    nestedConverted.includes(EMBED_BLOCK)
      && !nestedConverted.includes("dataviewjs")
      && nestedConverted.includes("## 读书卡片")
  );
  check(
    "跳过文件（已转换 / 自定义 / 普通 / 摘抄目录 / 外部目录）内容完全不变",
    ["Books/《已转换》.md", "Books/《自定义》.md", "Books/《普通》.md", "Books/说明.txt", "读书卡片/摘抄旧内容.md", "Other/外部旧书.md"]
      .every((path) => app.vault.contents.get(path) === initialContents.get(path))
  );
  check(
    "转换完成 Notice 显示成功 / 失败 / 跳过数量",
    Notice.messages.length === 1 && Notice.messages[0] === "已转换 3 本，失败 0 本（跳过 3 本）",
    JSON.stringify(Notice.messages)
  );
  check(
    "确认后弹窗自动关闭并清理监听，无需手动切换设置",
    mockDocument.querySelector(".zz-card-migration-modal") === null
      && runModalRef !== null
      && !runModalRef.isConnected
      && runModalRef.listenerCount("keydown") === 0
      && runConfirm?.listenerCount("click") === 0
      && runCancel?.listenerCount("click") === 0
      && plugin.settings.bookCardsMode === "embed"
  );

  // 无可转换文件：Notice 提示且不打开弹窗
  const noConvertApp = new App({
    "Books/《已转换》.md": tinyEmbedMd("已转换"),
    "Books/《自定义》.md": customMd(),
    "Books/《普通》.md": plainMd("普通"),
    "读书卡片/摘抄旧内容.md": legacyMd("摘抄目录")
  });
  const noConvertInitial = new Map(noConvertApp.vault.contents);
  let noConvertWrites = 0;
  noConvertApp.vault.process = async () => {
    noConvertWrites += 1;
  };
  Notice.messages.length = 0;
  await openBookCardMigrationFlow({ app: noConvertApp as unknown as never, settings: scanSettings as never });
  check(
    "没有可转换文件时 Notice 提示且不打开弹窗、不写文件",
    Notice.messages.length === 1
      && Notice.messages[0] === "没有需要转换的旧版卡片墙"
      && mockDocument.querySelector(".zz-card-migration-modal") === null
      && noConvertWrites === 0
      && [...noConvertApp.vault.contents.entries()].every(([path, content]) => noConvertInitial.get(path) === content),
    JSON.stringify(Notice.messages)
  );
}

/* =====================================================================
   6. 失败继续与统计
   ===================================================================== */
console.log("失败继续与统计");
{
  const app = new App({
    "Books/《甲》.md": legacyMd("甲"),
    "Books/《乙》.md": legacyMd("乙"),
    "Books/《丙》.md": legacyMd("丙"),
    "Books/《已转换》.md": tinyEmbedMd("已转换")
  });
  const initial = new Map(app.vault.contents);
  const settings = settingsWith();
  const plan = await scanBookCardMigration(app, settings);
  const attempted: string[] = [];
  const originalProcess = app.vault.process.bind(app.vault);
  app.vault.process = async (file: TFile, fn: (data: string) => string) => {
    attempted.push(file.path);
    if (file.path === "Books/《乙》.md") throw new Error("disk full");
    return originalProcess(file, fn);
  };
  const capturedErrors: string[] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    capturedErrors.push(args.map((arg) => String(arg)).join(" "));
  };
  let result: Awaited<ReturnType<typeof executeBookCardMigration>>;
  try {
    result = await executeBookCardMigration(app, plan);
  } finally {
    console.error = originalConsoleError;
  }
  check(
    "单文件失败后继续处理其余文件并统计成功 / 失败 / 跳过",
    result.converted === 2
      && result.failed.length === 1
      && result.failed[0].path === "Books/《乙》.md"
      && result.failed[0].message.includes("disk full")
      && result.skipped === 1,
    JSON.stringify(result)
  );
  check(
    "失败文件保留原样，其余文件正常转换，已转换文件保持不动",
    app.vault.contents.get("Books/《乙》.md") === initial.get("Books/《乙》.md")
      && (app.vault.contents.get("Books/《甲》.md") ?? "").includes(EMBED_BLOCK)
      && (app.vault.contents.get("Books/《丙》.md") ?? "").includes(EMBED_BLOCK)
      && app.vault.contents.get("Books/《已转换》.md") === initial.get("Books/《已转换》.md")
  );
  check(
    "失败时仍然尝试全部可转换文件并记录错误日志",
    attempted.length === 3
      && attempted.includes("Books/《乙》.md")
      && capturedErrors.some((line) => line.includes("Books/《乙》.md") && line.includes("disk full"))
  );
  check(
    "Notice 摘要格式按成功 / 失败 / 跳过数量拼接",
    formatCardMigrationNotice(result) === "已转换 2 本，失败 1 本（跳过 1 本）"
      && formatCardMigrationNotice({ converted: 1, failed: [], skipped: 0 }) === "已转换 1 本，失败 0 本"
      && formatCardMigrationNotice({ converted: 0, failed: [{ path: "x", message: "e" }], skipped: 2 }) === "已转换 0 本，失败 1 本（跳过 2 本）"
  );

  const changedApp = new App({
    "Books/《甲》.md": legacyMd("甲"),
    "Books/《乙》.md": legacyMd("乙")
  });
  const changedPlan = await scanBookCardMigration(changedApp, settings);
  const changedBefore = changedApp.vault.contents.get("Books/《甲》.md") ?? "";
  const convertedA = convertLegacyCardBlock(changedBefore).content;
  changedApp.vault.contents.set("Books/《甲》.md", convertedA);
  const changedResult = await executeBookCardMigration(changedApp, changedPlan);
  check(
    "预览后文件已被手动转换时确认阶段跳过该文件（不误改且计入跳过）",
    changedResult.converted === 1
      && changedResult.failed.length === 0
      && changedResult.skipped === 1
      && changedApp.vault.contents.get("Books/《甲》.md") === convertedA
      && (changedApp.vault.contents.get("Books/《乙》.md") ?? "").includes(EMBED_BLOCK)
  );
}

/* ===================================================================== */
console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} book-migration test(s) failed`);
  process.exit(1);
}
console.log("all book-migration tests passed");
