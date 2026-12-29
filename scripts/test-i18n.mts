/**
 * Item 101 中英文本地化第一批 A（i18n 基础设施 + 语言设置 + 设置/欢迎卡/弹窗/命令/卡片块文案）测试：
 * - zh/en 字典 key 集合一致、无空值、占位符一致；
 * - resolveLocale：auto 跟随 getLanguage（zh* → zh，其余 → en，缺失/空值回退 zh）与显式 zh/en 覆盖；
 * - normalizeSettings 的 language 默认 auto / 非法回退 / 已有值与其他字段保留；
 * - 设置页「界面语言」行与三选项、英文渲染与实时切换（设置页 / 命令 / 丝带 / 视图刷新 / 持久化）；
 * - 欢迎卡、弹窗、卡片块工具栏/空态、AI 错误与 Notice 的英文文案；
 * - 数据值（status / 默认心情 / 文件名前缀 / 命令 ID / 卡片块语言）不被翻译。
 */
import {
  App,
  Notice,
  getLanguage,
  getMockElement,
  getSettingTabDocument,
  setMockLanguage,
  setRequestUrlHandler
} from "./mocks/obsidian-mock.ts";
import { MockDocument, MockElement, MockEvent } from "./mocks/dom-mock.ts";
import { DEFAULT_SETTINGS, normalizeSettings, ZhaiZhaiSettingTab } from "../src/settings.ts";
import { zh } from "../src/i18n/zh.ts";
import { en } from "../src/i18n/en.ts";
import {
  getCurrentLanguage,
  getCurrentLocale,
  onLocaleChange,
  resolveLocale,
  resolveLocaleForLanguage,
  setLanguage,
  setLanguageFromSettings,
  t,
  translate
} from "../src/i18n/index.ts";
import { statusOptions } from "../src/i18n/labels.ts";
import {
  BOOK_STATUS_OPTIONS,
  DEFAULT_EXCERPT_FILE_PREFIX,
  DEFAULT_BOOKS_FOLDER,
  DEFAULT_EXCERPTS_FOLDER
} from "../src/constants.ts";
import {
  AI_RUNTIME_LABELS,
  formatAiBaseUrlForDisplay,
  validateAiBaseUrl
} from "../src/utils/ai-config.ts";
import {
  DEFAULT_MOOD_NAMES,
  suggestMoodName,
  validateMoodRows
} from "../src/utils/mood-colors.ts";
import { validateFolderPath } from "../src/utils/folder-path.ts";
import {
  BOOK_EMBED_COPY,
  BOOK_EMBED_LANGUAGE,
  buildBookEmbedCodeBlock,
  buildEmbedOpenNoteLabel,
  buildEmbedWorkspaceLabel,
  deriveBookEmbedEmptyState,
  formatEmbedCountLabel,
  formatEmbedExpandLabel,
  formatEmbedFooterSummary
} from "../src/utils/book-embed-logic.ts";
import { renderWelcomeCard } from "../src/ui/welcome-card.ts";
import { BookFormModal } from "../src/ui/book-form-modal.ts";
import { DeleteExcerptModal } from "../src/ui/delete-excerpt-modal.ts";
import { BookCardMigrationModal } from "../src/ui/book-card-migration-modal.ts";
import { formatCardMigrationNotice } from "../src/services/book-card-migration-service.ts";
import { BookService } from "../src/services/book-service.ts";
import { ExcerptService } from "../src/services/excerpt-service.ts";
import { registerBookEmbedProcessor } from "../src/ui/book-embed-processor.ts";
import { assertModelConfig, testConnection } from "../src/services/ai/ai-transport.ts";
import ZhaiZhaiPlugin from "../src/main.ts";
import type { Book, Excerpt, ZhaiZhaiSettings } from "../src/types.ts";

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

function fire(target: { dispatchEvent(event: unknown): boolean }, type: string, init: Record<string, unknown> = {}): void {
  target.dispatchEvent(new MockEvent(type, init));
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
}

function resetZh(): void {
  setMockLanguage("zh");
  setLanguageFromSettings({ language: "auto" });
  setLanguage("zh");
  setLanguageFromSettings({ language: "auto" });
  setMockLanguage("zh");
}

function placeholderSignature(text: string): string {
  return [...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]).sort().join(",");
}

function placeGlobals(doc: MockDocument): void {
  const globals = globalThis as unknown as {
    document: unknown;
    HTMLElement: unknown;
    window: unknown;
  };
  globals.document = doc;
  globals.HTMLElement = MockElement;
  globals.window = doc.defaultView;
}

/* =====================================================================
   1. 字典完整性与 t / 插值 / 回退
   ===================================================================== */
console.log("字典完整性与 t / 插值 / 运行时回退");
{
  resetZh();
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  check(
    "zh / en 字典 key 集合完全一致",
    zhKeys.length > 100 && zhKeys.join("\n") === enKeys.join("\n"),
    `zh=${zhKeys.length} en=${enKeys.length}`
  );
  check(
    "zh / en 所有文案非空字符串",
    zhKeys.every((key) => typeof zh[key as keyof typeof zh] === "string" && zh[key as keyof typeof zh].trim().length > 0)
      && enKeys.every((key) => typeof en[key as keyof typeof en] === "string" && en[key as keyof typeof en].trim().length > 0)
  );
  check(
    "zh / en 同 key 的占位符集合一致",
    zhKeys.every((key) => placeholderSignature(zh[key as keyof typeof zh]) === placeholderSignature(en[key as keyof typeof en])),
    zhKeys.filter((key) => placeholderSignature(zh[key as keyof typeof zh]) !== placeholderSignature(en[key as keyof typeof en])).join(", ")
  );
  check(
    "默认 locale 为 zh 时 t 输出既有中文文案",
    getCurrentLocale() === "zh"
      && t("common.cancel") === "取消"
      && t("welcome.title") === "欢迎使用拾墨 Glean"
      && t("main.command.newBook") === "新建书籍"
  );
  check(
    "translate 支持英文并做 {name} / {count} 插值",
    translate("en", "common.cancel") === "Cancel"
      && translate("en", "settings.mood.errDuplicateName", { name: "Focus" }) === "Duplicate name \"Focus\""
      && translate("en", "main.notice.importLedgerLoadError", { error: "boom" }) === "Failed to read the Glean import ledger: boom"
      && t("settings.mood.errDuplicateName", { name: "专注" }) === "名称「专注」重复"
      && t("embed.emptyNoExcerptsNamed", { name: "空书" }) === "《空书》还没有摘抄卡片，可在拾墨工作台或命令面板「新建摘抄」开始记录。"
  );
  check(
    "缺少插值变量时保留占位符，未知占位符不被替换",
    translate("en", "settings.mood.deleteAria").includes("{name}")
      && translate("en", "main.command.newBook", { extra: "x" }) === "New book"
  );
  check(
    "运行时缺失 key 回退 zh 再回退 key 本身",
    (() => {
      const original = en["common.cancel" as keyof typeof en];
      try {
        (en as Record<string, string>)["common.cancel"] = "";
        const fallbackZh = translate("en", "common.cancel");
        (en as Record<string, string>)["__not_a_real_key__"] = "";
        const fallbackKey = translate("en", "__not_a_real_key__" as never);
        return fallbackZh === "取消" && fallbackKey === "__not_a_real_key__";
      } finally {
        (en as Record<string, string>)["common.cancel"] = original;
        delete (en as Record<string, string>)["__not_a_real_key__"];
      }
    })()
  );
  check(
    "设置页 GitHub 加星文案中英齐全且为自然定稿",
    t("settings.githubStar.body") === "如果 Glean 对你有帮助，欢迎到 GitHub 给项目加星。"
      && t("settings.githubStar.button") === "在 GitHub 上加星"
      && t("settings.githubStar.buttonAria") === "在 GitHub 上加星（打开 Glean 项目仓库）"
      && translate("en", "settings.githubStar.body")
        === "If Glean has been helpful to you, consider starring the project on GitHub."
      && translate("en", "settings.githubStar.button") === "Star on GitHub"
      && translate("en", "settings.githubStar.buttonAria")
        === "Star Glean on GitHub (opens the project repository)"
      && zh["settings.githubStar.body"].includes("GitHub")
      && en["settings.githubStar.body"].includes("GitHub")
  );
  check(
    "mock getLanguage 默认返回 zh",
    getLanguage() === "zh"
  );
}

/* =====================================================================
   2. resolveLocale / setLanguageFromSettings / onLocaleChange
   ===================================================================== */
console.log("语言解析与全局切换");
{
  resetZh();
  check(
    "纯解析：auto + zh / zh-CN / zh-Hant / zh_CN → zh",
    resolveLocaleForLanguage("auto", "zh") === "zh"
      && resolveLocaleForLanguage("auto", "zh-CN") === "zh"
      && resolveLocaleForLanguage("auto", "zh-Hant") === "zh"
      && resolveLocaleForLanguage("auto", "zh_CN") === "zh"
      && resolveLocaleForLanguage("auto", " ZH-cn ") === "zh"
  );
  check(
    "纯解析：auto + en / en-GB / ja → en；缺失 / 空值回退 zh",
    resolveLocaleForLanguage("auto", "en") === "en"
      && resolveLocaleForLanguage("auto", "en-GB") === "en"
      && resolveLocaleForLanguage("auto", "ja") === "en"
      && resolveLocaleForLanguage("auto", "") === "zh"
      && resolveLocaleForLanguage("auto", null) === "zh"
      && resolveLocaleForLanguage("auto", undefined) === "zh"
  );
  check(
    "显式 zh / en 覆盖系统语言",
    resolveLocaleForLanguage("zh", "en") === "zh"
      && resolveLocaleForLanguage("en", "zh-CN") === "en"
      && resolveLocale("zh", "en") === "zh"
      && resolveLocale("en", "zh-CN") === "en"
  );

  setMockLanguage("zh");
  const autoZh = resolveLocale("auto");
  setMockLanguage("zh-CN");
  const autoZhCn = resolveLocale("auto");
  setMockLanguage("en");
  const autoEn = resolveLocale("auto");
  setMockLanguage("en-GB");
  const autoEnGb = resolveLocale("auto");
  setMockLanguage("ja");
  const autoJa = resolveLocale("auto");
  setMockLanguage("");
  const autoEmpty = resolveLocale("auto");
  setMockLanguage(null);
  const autoNull = resolveLocale("auto");
  check(
    "resolveLocale(auto) 读取 Obsidian getLanguage：zh / zh-CN→zh，en / en-GB / ja→en，空值→zh",
    autoZh === "zh"
      && autoZhCn === "zh"
      && autoEn === "en"
      && autoEnGb === "en"
      && autoJa === "en"
      && autoEmpty === "zh"
      && autoNull === "zh"
  );
  setMockLanguage("en");
  check("resolveLocale 的显式 zh 覆盖 en 系统语言", resolveLocale("zh") === "zh");
  setMockLanguage("zh");
  check("resolveLocale 的显式 en 覆盖 zh 系统语言", resolveLocale("en") === "en");

  resetZh();
  const seen: string[] = [];
  const unsubscribe = onLocaleChange((locale) => seen.push(locale));
  const locale1 = setLanguageFromSettings({ language: "en" });
  check(
    "setLanguageFromSettings 同步 locale 并触发 onLocaleChange",
    locale1 === "en"
      && getCurrentLocale() === "en"
      && getCurrentLanguage() === "en"
      && seen.join(",") === "en"
      && t("common.cancel") === "Cancel"
  );
  setMockLanguage("ja");
  setLanguageFromSettings({ language: "auto" });
  check(
    "auto 跟随系统语言 ja → en（locale 未变时不重复通知）",
    getCurrentLocale() === "en" && getCurrentLanguage() === "auto" && seen.join(",") === "en"
  );
  setMockLanguage("zh");
  setLanguageFromSettings({ language: "auto" });
  check(
    "auto 跟随系统语言切回 zh 时再次通知",
    getCurrentLocale() === "zh" && seen.join(",") === "en,zh" && t("common.cancel") === "取消"
  );
  unsubscribe();
  setLanguageFromSettings({ language: "en" });
  check("取消订阅后不再收到 locale 变化通知", seen.join(",") === "en,zh");
  setLanguage("zh");
}

/* =====================================================================
   3. normalizeSettings.language 与数据值不翻译
   ===================================================================== */
console.log("设置项 language 归一化与数据约定");
{
  resetZh();
  check(
    "DEFAULT_SETTINGS.language 默认为 auto",
    DEFAULT_SETTINGS.language === "auto"
  );
  check(
    "normalizeSettings 缺键 / null 回退 language=auto",
    normalizeSettings(null).language === "auto"
      && normalizeSettings(undefined).language === "auto"
      && normalizeSettings({}).language === "auto"
  );
  check(
    "normalizeSettings 仅接受 auto / zh / en，非法值回退 auto",
    normalizeSettings({ language: "auto" }).language === "auto"
      && normalizeSettings({ language: "zh" }).language === "zh"
      && normalizeSettings({ language: "en" }).language === "en"
      && normalizeSettings({ language: "fr" }).language === "auto"
      && normalizeSettings({ language: "" }).language === "auto"
      && normalizeSettings({ language: 123 }).language === "auto"
      && normalizeSettings({ language: null }).language === "auto"
      && normalizeSettings({ language: "EN" }).language === "auto"
  );
  const preserved = normalizeSettings({
    language: "en",
    booksFolder: "我的书",
    excerptsFolder: "我的摘抄",
    moods: ["冷静", "专注"],
    moodColors: { "专注": "#FF8800" },
    defaultStatus: "读完",
    bookCardsMode: "dataviewjs",
    wrapNameInBookBrackets: true,
    homeFile: "Legacy/Home.base",
    aiModel: {
      runtime: "ollama",
      apiBaseUrl: "http://localhost:11434/v1",
      apiKey: "sk-old",
      model: "qwen2.5"
    }
  });
  check(
    "已有 data.json 的 language 与其他字段全部保留",
    preserved.language === "en"
      && preserved.booksFolder === "我的书"
      && preserved.excerptsFolder === "我的摘抄"
      && preserved.defaultStatus === "读完"
      && preserved.moods.join(",") === "冷静,专注"
      && preserved.moodColors["专注"] === "#ff8800"
      && preserved.bookCardsMode === "dataviewjs"
      && preserved.wrapNameInBookBrackets === true
      && preserved.homeFile === "Legacy/Home.base"
      && preserved.aiModel.runtime === "ollama"
      && preserved.aiModel.apiKey === "sk-old"
  );
  setLanguageFromSettings({ language: "en" });
  check(
    "界面切换到 en 后数据值不被翻译：状态值 / 默认心情 / 目录默认值 / 文件名前缀 / 卡片块语言",
    BOOK_STATUS_OPTIONS.join(",") === "在读,读完,想读,搁置"
      && DEFAULT_MOOD_NAMES.join(",") === "冷静,警醒,成长,认知,治愈"
      && DEFAULT_BOOKS_FOLDER === "Books"
      && DEFAULT_EXCERPTS_FOLDER === "Excerpts"
      && DEFAULT_EXCERPT_FILE_PREFIX === "摘抄"
      && BOOK_EMBED_LANGUAGE === "zhaizhai-book"
      && buildBookEmbedCodeBlock() === "```zhaizhai-book\nsort: random\n```\n"
      && normalizeSettings({ language: "en" }).defaultStatus === "在读"
      && normalizeSettings({ language: "en" }).moods.join(",") === DEFAULT_MOOD_NAMES.join(",")
      && suggestMoodName(["冷静"]) === "新心情"
      && statusOptions().map((option) => `${option.value}:${option.label}`).join(",")
        === "在读:Reading,读完:Finished,想读:Want to read,搁置:Shelved"
  );
  setLanguage("zh");
}

/* =====================================================================
   4. 设置页英文渲染与界面实时切换（真实插件 saveSettings + tab display）
   ===================================================================== */
console.log("设置页英文渲染与切换");
{
  resetZh();

  function makeSettingsSetup(language: "auto" | "en" = "en", overrides: Partial<ZhaiZhaiSettings> = {}) {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      language,
      aiModel: {
        runtime: "disabled",
        apiBaseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        model: "gpt-4o-mini"
      },
      ...overrides
    });
    let saveCount = 0;
    const plugin = {
      settings,
      saveSettings: async (): Promise<void> => {
        saveCount += 1;
      }
    };
    const app = new App({});
    const tab = new ZhaiZhaiSettingTab(
      app as unknown as ConstructorParameters<typeof ZhaiZhaiSettingTab>[0],
      plugin as unknown as ZhaiZhaiPlugin
    );
    return { tab, plugin, saves: () => saveCount };
  }

  setLanguageFromSettings({ language: "en" });
  const { tab, saves: saveCount } = makeSettingsSetup("en");
  tab.display();
  const container = getMockElement(tab.containerEl);
  const tabDoc = getSettingTabDocument(tab.containerEl);
  placeGlobals(tabDoc);

  const headings = container.querySelectorAll(".zz-settings-heading").map((element) => element.textContent);
  check(
    "en 设置页四分区标题为英文（目录→General）",
    headings.length === 4
      && headings[0] === "General"
      && headings[1] === "Excerpts & Books"
      && headings[2] === "AI Coach"
      && headings[3].includes("Advanced & Compatibility"),
    headings.join(" | ")
  );
  const languageSetting = container.querySelector(".zz-setting-language");
  const languageSelect = languageSetting?.querySelector(".zz-language-select");
  const languageOptions = languageSelect?.querySelectorAll("option") ?? [];
  check(
    "en 设置页第一项为 Interface language 下拉与三选项（Follow Obsidian / 简体中文 / English）",
    languageSetting?.querySelector(".setting-item-name")?.textContent === "Interface language"
      && (languageSetting?.querySelector(".setting-item-description")?.textContent ?? "").includes("Changes apply immediately")
      && languageSelect?.value === "en"
      && languageOptions.map((option) => option.value).join(",") === "auto,zh,en"
      && languageOptions.map((option) => option.textContent).join(",") === "Follow Obsidian,简体中文,English",
    languageOptions.map((option) => `${option.value}=${option.textContent}`).join(" | ")
  );
  const githubStarLink = container.querySelector(".zz-github-star-button");
  check(
    "en 设置页底部 GitHub 加星区文案与 aria 为英文且链接仍指向固定仓库",
    container.querySelector(".zz-github-star-text")?.textContent
      === "If Glean has been helpful to you, consider starring the project on GitHub."
      && container.querySelector(".zz-github-star-repo")?.textContent === "phoenine/obsidian-glean"
      && container.querySelector(".zz-github-star-button-label")?.textContent === "Star on GitHub"
      && githubStarLink?.getAttribute("href") === "https://github.com/phoenine/obsidian-glean"
      && githubStarLink?.getAttribute("aria-label") === "Star Glean on GitHub (opens the project repository)"
      && githubStarLink?.getAttribute("target") === "_blank"
      && githubStarLink?.getAttribute("rel") === "noopener noreferrer"
  );
  const names = container.querySelectorAll(".setting-item-name").map((element) => element.textContent);
  check(
    "en 设置项名称与顺序：Interface language 在最前、Books / Excerpts folder 等为英文",
    names.indexOf("Interface language") >= 0
      && names.indexOf("Interface language") < names.indexOf("Books folder")
      && names.includes("Books folder")
      && names.includes("Excerpts folder")
      && names.includes("Default status")
      && names.includes("Mood options")
      && names.includes("AI provider")
      && names.includes("API URL")
      && names.includes("API Key")
      && names.includes("Model")
      && names.includes("Test connection")
      && names.includes("Include excerpt card wall in new books")
      && names.includes("Wrap book titles in 《》")
      && names.indexOf("Books folder") < names.indexOf("Excerpts folder")
      && names.indexOf("Excerpts folder") < names.indexOf("Default status"),
    names.join(" | ")
  );
  const statusSelect = container.querySelector(".zz-default-status-select");
  const statusOptionEls = statusSelect?.querySelectorAll("option") ?? [];
  check(
    "en 设置页状态下拉显示英文标签但 option value 仍保存中文原值",
    statusOptionEls.map((option) => option.value).join(",") === "在读,读完,想读,搁置"
      && statusOptionEls.map((option) => option.textContent).join(",") === "Reading,Finished,Want to read,Shelved"
      && statusSelect?.value === "在读",
    statusOptionEls.map((option) => `${option.value}=${option.textContent}`).join(" | ")
  );
  const booksInput = container.querySelector(".zz-books-folder-input");
  const excerptsInput = container.querySelector(".zz-excerpts-folder-input");
  check(
    "en 设置页目录说明 / placeholder 为英文且回显当前设置值",
    (container.querySelector(".zz-setting-books-folder .setting-item-description")?.textContent ?? "")
      .includes("Folder where new book notes are stored")
      && booksInput?.placeholder === "e.g. Books"
      && excerptsInput?.placeholder === "e.g. Excerpts"
      && booksInput?.value === "Books"
      && excerptsInput?.value === "Excerpts"
  );
  const moodNames = container.querySelectorAll(".zz-mood-name-input").map((input) => (input as unknown as { value: string }).value);
  check(
    "en 设置页心情数据值（默认 5 项中文名）不被翻译，编辑器按钮与计数为英文",
    moodNames.join(",") === DEFAULT_MOOD_NAMES.join(",")
      && container.querySelector(".zz-mood-add-btn")?.textContent === "Add mood"
      && container.querySelector(".zz-mood-reset-btn")?.textContent === "Reset to defaults"
      && container.querySelector(".zz-mood-count")?.textContent === "5 items"
      && container.querySelector(".zz-mood-preview-label")?.textContent === "Live card tag preview"
      && container.querySelector(".zz-mood-list")?.getAttribute("aria-label") === "Mood options list"
  );
  const runtimeSelect = container.querySelector(".zz-ai-runtime-select");
  const runtimeOptionEls = runtimeSelect?.querySelectorAll("option") ?? [];
  check(
    "en 设置页 AI 服务商选项英文显示但 value 不变，说明/按钮/占位符/显隐均为英文",
    runtimeOptionEls.map((option) => option.value).join(",") === "openai-compatible,ollama,lm-studio,disabled"
      && runtimeOptionEls.map((option) => option.textContent).join(",")
        === "OpenAI-compatible,Ollama (local),LM Studio (local),Off"
      && container.querySelector(".zz-ai-disabled-hint")?.textContent === "Select a provider and confirm to enable"
      && container.querySelector(".zz-secret-input")?.placeholder === "Enter API Key"
      && container.querySelector(".zz-secret-toggle")?.getAttribute("aria-label") === "Show API Key"
      && container.querySelector(".zz-ai-test-btn")?.textContent === "Test connection"
      && (container.querySelector(".zz-setting-ai-api-key .setting-item-description")?.textContent ?? "")
        .includes("data.json and not encrypted")
  );
  const bookCardsSelect = container.querySelector(".zz-book-cards-select");
  const bookCardOptions = bookCardsSelect?.querySelectorAll("option") ?? [];
  const details = container.querySelector("details.zz-settings-collapsible");
  check(
    "en 高级与兼容折叠区与卡片墙下拉选项为英文，value 保持 embed/none/dataviewjs",
    details?.querySelector(".zz-collapsible-meta")?.textContent === "2 compatibility settings"
      && bookCardOptions.map((option) => option.value).join(",") === "embed,none,dataviewjs"
      && bookCardOptions.map((option) => option.textContent).join(",")
        === "Glean built-in card wall (recommended),Do not add (keeps notes clean),Dataview-compatible block (legacy)"
      && details?.querySelector(".zz-book-cards-hint")?.textContent === "Requires the Dataview plugin"
  );

  // 心情校验提示英文 + 行内错误 + 计数
  const firstMoodInput = container.querySelector(".zz-mood-name-input");
  if (firstMoodInput) {
    (firstMoodInput as unknown as { value: string }).value = "";
    fire(firstMoodInput, "input");
  }
  check(
    "en 心情校验错误与汇总计数均为英文",
    container.querySelector(".zz-mood-error")?.textContent === "Name cannot be empty"
      && container.querySelector(".zz-mood-status-hint")?.textContent === "1 to fix"
      && container.querySelector(".zz-mood-name-input")?.classList.contains("is-invalid") === true
  );
  check(
    "en 心情校验纯函数返回英文提示",
    validateMoodRows([]).generalError === "Keep at least 1 mood"
      && validateMoodRows([{ name: "Focus", color: "red" }]).rowErrors[0].includes("Invalid color")
      && validateMoodRows([{ name: "Focus", color: "#112233" }, { name: "Focus", color: "#445566" }]).rowErrors[0]
        === "Duplicate name \"Focus\""
  );

  // 目录校验 Notice 英文
  const invalidSaves = saveCount();
  Notice.messages.length = 0;
  if (booksInput) {
    (booksInput as unknown as { value: string }).value = "/absolute/path";
    fire(booksInput, "input");
  }
  check(
    "en 非法目录被拦截并由 Notice 输出英文校验错误",
    Notice.messages.length === 1
      && Notice.messages[0].startsWith("Invalid books folder: ")
      && Notice.messages[0].includes("Absolute paths are not allowed")
      && saveCount() === invalidSaves
      && validateFolderPath("").error === "Folder cannot be empty (to avoid writing to the vault root)"
  );

  // AI 启用隐私确认弹窗英文（标题/按钮/要点）
  runtimeSelect.value = "ollama";
  fire(runtimeSelect, "change");
  const aiModal = tabDoc.body.querySelector(".zz-ai-enable-modal");
  const aiModalText = aiModal?.textContent ?? "";
  check(
    "en 启用 AI 服务商隐私确认弹窗标题 / 说明 / 按钮为英文",
    Boolean(aiModal)
      && aiModalText.includes("Enable AI provider?")
      && aiModalText.includes("You are about to enable \"Ollama (local)\"")
      && aiModalText.includes("Once enabled")
      && aiModalText.includes("stored only in local plugin data.json")
      && aiModalText.includes("switch back to \"Off\"")
      && aiModal?.querySelector(".zz-ai-enable-cancel")?.textContent === "Cancel"
      && aiModal?.querySelector(".zz-ai-enable-confirm")?.textContent === "Agree and enable"
  );
  aiModal?.querySelector(".zz-ai-enable-cancel")?.click();

  // 启用服务商后切换 API Key 显隐：英文 aria-label/title
  runtimeSelect.value = "ollama";
  fire(runtimeSelect, "change");
  tabDoc.body.querySelector(".zz-ai-enable-confirm")?.click();
  container.querySelector(".zz-secret-toggle")?.click();
  check(
    "en 切换 API Key 显隐后 aria-label 为 Hide API Key",
    container.querySelector(".zz-secret-toggle")?.getAttribute("aria-label") === "Hide API Key"
      && container.querySelector(".zz-secret-toggle")?.getAttribute("title") === "Hide API Key"
      && container.querySelector(".zz-secret-input")?.type === "text"
  );

  // 设置页下拉切换语言（即使宿主 saveSettings 替身不主动同步 i18n，也立即按新语言重绘）
  const switchedSelect = container.querySelector(".zz-language-select");
  if (switchedSelect) {
    switchedSelect.value = "zh";
    fire(switchedSelect, "change");
    await flushMicrotasks();
  }
  check(
    "设置页把语言切回 zh 后立即重绘为中文文案",
    getCurrentLocale() === "zh"
      && container.querySelectorAll(".zz-settings-heading")[0]?.textContent === "目录"
      && container.querySelector(".zz-setting-language .setting-item-name")?.textContent === "界面语言"
      && container.querySelector(".zz-language-select")?.value === "zh"
      && container.querySelector(".zz-default-status-select")?.querySelectorAll("option")[0]?.textContent === "在读"
  );
  check(
    "语言切回 zh 后 GitHub 加星区文案同步恢复中文",
    container.querySelector(".zz-github-star-text")?.textContent
      === "如果 Glean 对你有帮助，欢迎到 GitHub 给项目加星。"
      && container.querySelector(".zz-github-star-button-label")?.textContent === "在 GitHub 上加星"
      && container.querySelector(".zz-github-star-button")?.getAttribute("aria-label")
        === "在 GitHub 上加星（打开 Glean 项目仓库）"
  );
  tab.hide();
  setLanguage("zh");
}

/* =====================================================================
   5. 真实插件：语言切换即时更新命令名 / 丝带 tooltip / 视图与卡片块刷新 / 持久化
   ===================================================================== */
console.log("插件级语言切换联动（命令 / 丝带 / 刷新 / 持久化）");
{
  resetZh();
  const doc = new MockDocument();
  placeGlobals(doc);
  const app = new App({});
  const plugin = new ZhaiZhaiPlugin(
    app as unknown as never,
    { id: "zhaizhai", dir: ".obsidian/plugins/zhaizhai" } as never
  ) as unknown as {
    onload(): Promise<void>;
    onunload(): void;
    settings: ZhaiZhaiSettings;
    commands: Array<{ id: string; name?: string; callback?: () => unknown }>;
    ribbons: Array<{ icon: string; title: string; callback: () => unknown; element?: MockElement }>;
    saveSettings(): Promise<void>;
    loadData(): Promise<unknown>;
    refreshViews(path?: string): void;
    registerBookEmbedRefresh(listener: () => void): () => void;
    openSettings(focusField?: string): Promise<void>;
    app: unknown;
    [key: string]: unknown;
  };
  await plugin.onload();

  const commandName = (id: string): string | undefined => plugin.commands.find((entry) => entry.id === id)?.name;
  const ribbonEl = plugin.ribbons[0]?.element;
  check(
    "onload 默认 zh：命令名与丝带 tooltip 为既有中文",
    plugin.commands.length === 4
      && commandName("open-sidebar") === "打开拾墨工作台"
      && commandName("new-book") === "新建书籍"
      && commandName("new-excerpt") === "新建摘抄"
      && commandName("convert-legacy-book-card-walls") === "拾墨：转换旧版卡片墙"
      && plugin.ribbons.length === 1
      && plugin.ribbons[0]?.icon === "book-open"
      && ribbonEl?.getAttribute("aria-label") === "打开拾墨"
  );

  let refreshCalls = 0;
  const originalRefresh = plugin.refreshViews.bind(plugin);
  plugin.refreshViews = (path?: string): void => {
    refreshCalls += 1;
    originalRefresh(path);
  };
  const embedLocales: string[] = [];
  plugin.registerBookEmbedRefresh(() => {
    embedLocales.push(getCurrentLocale());
  });

  plugin.settings.language = "en";
  await plugin.saveSettings();
  await flushMicrotasks();
  check(
    "saveSettings 切到 en 后即时更新 locale / 四条命令名 / 丝带 tooltip / 数据持久化",
    getCurrentLocale() === "en"
      && plugin.commands.length === 4
      && commandName("open-sidebar") === "Open Glean workspace"
      && commandName("new-book") === "New book"
      && commandName("new-excerpt") === "New excerpt"
      && commandName("convert-legacy-book-card-walls") === "Glean: convert legacy card walls"
      && plugin.commands.every((entry) => typeof entry.callback === "function")
      && plugin.commands.map((entry) => entry.id).sort().join(",")
        === "convert-legacy-book-card-walls,new-book,new-excerpt,open-sidebar"
      && ribbonEl?.getAttribute("aria-label") === "Open Glean"
      && plugin.settings.booksFolder === "Books"
      && plugin.settings.moods.join(",") === DEFAULT_MOOD_NAMES.join(",")
  );
  const savedData = (await plugin.loadData()) as ZhaiZhaiSettings;
  check(
    "语言切换写回 data.json 且不改动其他已保存值",
    savedData.language === "en"
      && savedData.booksFolder === "Books"
      && savedData.defaultStatus === "在读"
      && savedData.moods.join(",") === DEFAULT_MOOD_NAMES.join(",")
  );
  check(
    "语言切换会刷新工作台视图与已挂载卡片块（卡片块回调时 locale 已为 en）",
    refreshCalls >= 1 && embedLocales.includes("en")
  );

  // 插件级 openSettings 降级 Notice 英文
  Notice.messages.length = 0;
  await plugin.openSettings();
  check(
    "en 下 openSettings 降级 Notice 为英文",
    Notice.messages.length === 1
      && Notice.messages[0].includes("Could not open Glean settings")
      && Notice.messages[0].includes("Community plugins")
  );

  // 切回中文
  plugin.settings.language = "zh";
  await plugin.saveSettings();
  check(
    "切回 zh 后命令名与丝带恢复中文",
    getCurrentLocale() === "zh"
      && commandName("open-sidebar") === "打开拾墨工作台"
      && commandName("new-book") === "新建书籍"
      && commandName("convert-legacy-book-card-walls") === "拾墨：转换旧版卡片墙"
      && ribbonEl?.getAttribute("aria-label") === "打开拾墨"
      && plugin.commands.length === 4
  );

  // auto 跟随 mock 系统语言
  setMockLanguage("en");
  plugin.settings.language = "auto";
  await plugin.saveSettings();
  check(
    "auto 跟随系统语言 en：locale 与命令名切到英文",
    getCurrentLocale() === "en"
      && commandName("new-book") === "New book"
      && ribbonEl?.getAttribute("aria-label") === "Open Glean"
  );
  setMockLanguage("zh");
  plugin.settings.language = "auto";
  await plugin.saveSettings();
  check(
    "auto 跟随系统语言 zh：恢复中文",
    getCurrentLocale() === "zh" && commandName("new-book") === "新建书籍"
  );

  // 设置页切换语言联动真实插件：重渲染设置页 + 更新命令/丝带 + refreshViews
  const tab = new ZhaiZhaiSettingTab(
    app as never,
    plugin as unknown as ZhaiZhaiPlugin
  );
  tab.display();
  const tabContainer = getMockElement(tab.containerEl);
  const tabDoc = tabContainer.ownerDocument;
  check(
    "设置页在 zh 下初始渲染：目录标题与语言下拉当前值 auto",
    tabContainer.querySelectorAll(".zz-settings-heading")[0]?.textContent === "目录"
      && tabContainer.querySelector(".zz-language-select")?.value === "auto"
      && tabContainer.querySelector(".zz-setting-language .setting-item-name")?.textContent === "界面语言"
  );
  const refreshBeforeSwitch = refreshCalls;
  const select = tabContainer.querySelector(".zz-language-select");
  if (select) {
    select.value = "en";
    fire(select, "change");
    await flushMicrotasks();
  }
  check(
    "设置页把语言切到 en：立即重渲染设置页、locale/命令/丝带同步更新并刷新视图",
    getCurrentLocale() === "en"
      && tabContainer.querySelectorAll(".zz-settings-heading")[0]?.textContent === "General"
      && tabContainer.querySelector(".zz-language-select")?.value === "en"
      && tabContainer.querySelector(".zz-setting-language .setting-item-name")?.textContent === "Interface language"
      && commandName("new-book") === "New book"
      && ribbonEl?.getAttribute("aria-label") === "Open Glean"
      && refreshCalls > refreshBeforeSwitch
  );
  const savedAfterTab = (await plugin.loadData()) as ZhaiZhaiSettings;
  check("设置页切换后的语言已持久化", savedAfterTab.language === "en");
  let detachCalls = 0;
  const mockWorkspace = (app as unknown as { workspace: { detachLeavesOfType: () => void } }).workspace;
  const originalDetach = mockWorkspace.detachLeavesOfType;
  mockWorkspace.detachLeavesOfType = () => {
    detachCalls += 1;
    throw new Error("onunload must not detach leaves");
  };
  let unloadThrew = false;
  try {
    plugin.onunload();
  } catch {
    unloadThrew = true;
  } finally {
    mockWorkspace.detachLeavesOfType = originalDetach;
  }
  check(
    "onunload 不再 detach 拾墨标签页（保留用户位置）且卸载不抛异常",
    detachCalls === 0 && !unloadThrew,
    `detachCalls=${detachCalls}, unloadThrew=${unloadThrew}`
  );
  setMockLanguage("zh");
  setLanguage("zh");
}

/* =====================================================================
   6. 欢迎卡英文渲染
   ===================================================================== */
console.log("欢迎起步卡英文渲染");
{
  setMockLanguage("zh");
  setLanguageFromSettings({ language: "en" });
  const doc = new MockDocument();
  const parent = doc.createElement("div");
  doc.body.appendChild(parent);
  let settingsClicks = 0;
  renderWelcomeCard(parent as unknown as HTMLElement, {
    booksFolder: "我的书",
    excerptsFolder: "我的摘抄",
    onImport: () => undefined,
    onNewBook: () => undefined,
    onOpenSettings: () => { settingsClicks += 1; }
  });
  const text = parent.textContent;
  check(
    "en 欢迎卡标题 / 副标题 / 存储位置 / 双行动 / 底部说明为英文",
    text.includes("Welcome to Glean")
      && text.includes("Turn book highlights into local Markdown cards")
      && text.includes("Storage")
      && text.includes("Folders are created automatically if missing")
      && text.includes("Change folders")
      && text.includes("Import Kindle / Apple Books highlights")
      && text.includes("Batch-import local highlights")
      && text.includes("Add your first book")
      && text.includes("Add a book you are reading")
      && text.includes("All data is saved as plain local Markdown notes")
  );
  check(
    "en 欢迎卡「与」为 and、目录仍读取当前设置值且更改目录 aria 为英文",
    parent.querySelector(".zz-welcome-path-sep")?.textContent === "and"
      && parent.querySelector(".zz-welcome-path-books")?.textContent === "我的书/"
      && parent.querySelector(".zz-welcome-path-excerpts")?.textContent === "我的摘抄/"
      && parent.querySelector(".zz-welcome-change-btn")?.getAttribute("aria-label") === "Change folders"
      && !text.includes("欢迎使用拾墨")
  );
  parent.querySelector(".zz-welcome-change-btn")?.click();
  check("en 欢迎卡更改目录回调仍触发", settingsClicks === 1);
  setLanguage("zh");
}

/* =====================================================================
   7. 弹窗英文渲染（书籍表单 / 删除摘抄确认 / 卡片墙迁移）
   ===================================================================== */
console.log("弹窗英文渲染");
{
  setMockLanguage("zh");
  setLanguageFromSettings({ language: "en" });
  const doc = new MockDocument();
  placeGlobals(doc);

  const pluginStub = {
    app: new App({}),
    settings: normalizeSettings({ language: "en" }),
    books: { listBooks: (): Book[] => [] },
    excerpts: { listExcerpts: (): Excerpt[] => [] },
    showBookInWorkspace: async (): Promise<void> => undefined,
    showExcerptInWorkspace: async (): Promise<void> => undefined
  } as unknown as ZhaiZhaiPlugin;

  const bookModal = new BookFormModal(pluginStub);
  bookModal.open();
  const bookModalEl = doc.body.querySelector(".modal");
  const bookModalText = bookModalEl?.textContent ?? "";
  const bookStatusSelect = bookModalEl?.querySelector("select");
  const bookStatusOptions = bookStatusSelect?.querySelectorAll("option") ?? [];
  check(
    "en 新建书籍弹窗标题 / 字段 / 按钮为英文，状态 option value 保持中文原值",
    bookModalEl !== null
      && bookModalEl?.querySelector(".modal-title")?.textContent === "New book"
      && bookModalText.includes("Title")
      && bookModalText.includes("Author")
      && bookModalText.includes("Create book")
      && bookModalText.includes("Cancel")
      && bookStatusOptions.map((option) => option.value).join(",") === "在读,读完,想读,搁置"
      && bookStatusOptions.map((option) => option.textContent).join(",") === "Reading,Finished,Want to read,Shelved",
    bookModalText
  );
  // 空书名保存：英文 Notice
  Notice.messages.length = 0;
  const createBtn = bookModalEl?.querySelectorAll("button").find((button) => button.textContent === "Create book");
  createBtn?.click();
  await flushMicrotasks();
  check("en 新建书籍空书名 Notice 为英文", Notice.messages[0] === "Please enter a book title");
  bookModal.close();

  const deleteModal = new DeleteExcerptModal(pluginStub, {
    excerpt: { file: {} as never, path: "Excerpts/e.md", quote: "", chapter: 2, page: 12, tags: [], insight: "感悟" },
    book: null,
    thinking: null,
    review: null,
    onConfirm: async () => true
  });
  deleteModal.open();
  const deleteModalEl = doc.body.querySelector(".zz-delete-modal");
  const deleteText = deleteModalEl?.textContent ?? "";
  check(
    "en 删除摘抄确认弹窗标题 / 未关联书籍 / 位置 / 同时包含 / 按钮为英文",
    deleteModalEl !== null
      && deleteText.includes("Delete this excerpt?")
      && deleteText.includes("No linked book")
      && deleteText.includes("Ch. 2, p. 12")
      && deleteText.includes("(No excerpt text)")
      && deleteText.includes("Also includes:")
      && deleteText.includes("Reflection")
      && deleteModalEl?.querySelector(".zz-delete-modal-foot button")?.textContent === "Cancel"
      && deleteText.includes("Delete"),
    deleteText
  );
  deleteModal.close();

  const migrationModal = new BookCardMigrationModal({} as never, {
    plan: {
      convertible: [],
      alreadyConverted: 1,
      customDataviewjs: 2,
      noLegacyBlock: 3,
      scanned: 6,
      readErrors: []
    },
    onConfirm: async () => undefined
  });
  migrationModal.open();
  const migrationEl = doc.body.querySelector(".zz-card-migration-modal");
  const migrationText = migrationEl?.textContent ?? "";
  check(
    "en 旧版卡片墙迁移弹窗标题 / 摘要 / 跳过统计 / 按钮为英文",
    migrationEl !== null
      && migrationText.includes("Convert legacy excerpt card walls")
      && migrationText.includes("Found 0 book notes")
      && migrationText.includes("cannot be undone")
      && migrationText.includes("Already using the new card wall: 1")
      && migrationText.includes("Custom dataviewjs: 2")
      && migrationText.includes("No card wall: 3")
      && migrationText.includes("Skipped:")
      && migrationEl?.querySelector(".zz-card-migration-cancel")?.textContent === "Cancel"
      && migrationEl?.querySelector(".zz-card-migration-confirm")?.textContent === "Convert 0 books",
    migrationText
  );
  migrationModal.close();
  check(
    "en 卡片墙迁移结果摘要与无可转换 Notice 为英文",
    formatCardMigrationNotice({ converted: 2, failed: [{ path: "x", message: "e" }], skipped: 1 })
      === "Converted 2, failed 1 (skipped 1)"
      && formatCardMigrationNotice({ converted: 1, failed: [], skipped: 0 }) === "Converted 1, failed 0"
      && validateFolderPath("Books/*bad").error === "Folder name contains illegal characters: *bad"
  );
  setLanguage("zh");
}

/* =====================================================================
   8. 卡片块英文渲染（工具栏 / 计数 / 卡片 aria / 空态）
   ===================================================================== */
console.log("卡片块英文渲染");
{
  setMockLanguage("zh");
  setLanguageFromSettings({ language: "en" });
  const bookNote = [
    "---",
    "name: 《认知觉醒》",
    "book_key: KEYEN",
    "author:",
    "  - 作者",
    "status: 在读",
    "---",
    ""
  ].join("\n");
  const emptyBookNote = [
    "---",
    "name: 空书",
    "book_key: KEYEMPTY",
    "author:",
    "  - 作者",
    "status: 在读",
    "---",
    ""
  ].join("\n");
  const excerptNote = [
    "---",
    "created: 2024/02/02",
    "book_key: KEYEN",
    'quote: 第一句摘抄',
    'book: "[[《认知觉醒》]]"',
    "insight:",
    "chapter: 2",
    "page: 12",
    "tags:",
    "  - 成长",
    "  - 方法",
    "  - 写作",
    "  - 多余标签",
    "mood: 成长",
    "---",
    ""
  ].join("\n");
  const app = new App({
    "Books/《认知觉醒》.md": bookNote,
    "Books/《空书》.md": emptyBookNote,
    "Excerpts/e1.md": excerptNote
  });
  const settings = normalizeSettings({ language: "en" });
  const books = new BookService(app as never, () => settings);
  const excerpts = new ExcerptService(app as never, () => settings, books);
  const handlers = new Map<string, (source: string, el: unknown, ctx: unknown) => unknown>();
  const host = {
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
  registerBookEmbedProcessor(host as never);
  const doc = new MockDocument();
  placeGlobals(doc);

  function mount(source: string, sourcePath: string) {
    const handler = handlers.get("zhaizhai-book");
    if (!handler) throw new Error("embed processor not registered");
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const handlerCtx = {
      docId: "i18n-test",
      sourcePath,
      frontmatter: null,
      addChild(child: { load(): void }) {
        child.load();
      },
      getSectionInfo() {
        return null;
      }
    };
    handler(source, container, handlerCtx);
    return container;
  }

  const filled = mount("sort: random", "Books/《认知觉醒》.md");
  const sortTexts = filled.querySelectorAll(".zz-be-sort-btn").map((button) => button.textContent);
  check(
    "en 卡片块工具栏：打开本书 / 排序按钮 / 洗一洗 aria / 计数 / 卡片 aria / 全部标签 title 为英文",
    filled.querySelector(".zz-be-open-book")?.textContent?.includes("Open this book in Glean") === true
      && sortTexts.join(",") === "Random,Newest,By chapter"
      && filled.querySelector(".zz-be-shuffle-btn")?.getAttribute("aria-label") === "Shuffle, reshuffle randomly"
      && filled.querySelector(".zz-be-count")?.textContent === "1 card"
      && filled.querySelector(".zz-be-card")?.getAttribute("aria-label") === "Open original note: e1.md"
      && filled.querySelector(".zz-be-chapter")?.textContent === "Ch. 2, p. 12"
      && filled.querySelector(".zz-be-open-note")?.getAttribute("title") === "View in Glean workspace"
      && (filled.querySelector(".zz-be-open-note")?.getAttribute("aria-label") ?? "").includes("View this excerpt in Glean workspace: e1.md")
      && filled.querySelector(".zz-be-tag--more")?.getAttribute("title") === "All tags: 成长, 方法, 写作, 多余标签",
    filled.textContent
  );
  const empty = mount("sort: random", "Books/《空书》.md");
  check(
    "en 卡片块空态：无摘抄文案 / 新建摘抄按钮 / 0 计数为英文",
    (empty.querySelector(".zz-be-empty-text")?.textContent ?? "")
      .includes("“空书” has no excerpt cards yet")
      && empty.querySelector(".zz-be-new-excerpt")?.textContent === "New excerpt"
      && empty.querySelector(".zz-be-count")?.textContent === "0 cards"
  );
  check(
    "en 卡片块纯逻辑文案：BOOK_EMBED_COPY / 计数 / 展开 / 空态 / aria 均为英文",
    BOOK_EMBED_COPY.loading === "Loading…"
      && BOOK_EMBED_COPY.missingBookKey.includes("No book_key was found")
      && BOOK_EMBED_COPY.noMatch === "No excerpts match the current filters."
      && BOOK_EMBED_COPY.openBookButton === "Open this book in Glean"
      && BOOK_EMBED_COPY.shuffleButton === "Shuffle"
      && BOOK_EMBED_COPY.openNoteButton === "Open original note"
      && BOOK_EMBED_COPY.openWorkspaceButton === "View in Glean workspace"
      && BOOK_EMBED_COPY.sortLabels.random === "Random"
      && BOOK_EMBED_COPY.sortLabels.chapter === "By chapter"
      && formatEmbedCountLabel(1) === "1 card"
      && formatEmbedCountLabel(6) === "6 cards"
      && formatEmbedFooterSummary(3, 6) === "Showing 3 of 6"
      && formatEmbedExpandLabel(2) === "Show all remaining 2"
      && buildEmbedOpenNoteLabel("读书卡片/文章摘要_1.md") === "Open original note: 文章摘要_1.md"
      && buildEmbedWorkspaceLabel("读书卡片/文章摘要_1.md") === "View this excerpt in Glean workspace: 文章摘要_1.md"
      && buildEmbedWorkspaceLabel("") === "View this excerpt in Glean workspace"
      && deriveBookEmbedEmptyState({ loading: true, hasBook: false, bookExcerptCount: 0, filteredCount: 0 })?.message === "Loading…"
      && deriveBookEmbedEmptyState({ hasBook: false, bookExcerptCount: 0, filteredCount: 0 })?.kind === "missing-book-key"
      && deriveBookEmbedEmptyState({ hasBook: true, bookName: "空书", bookExcerptCount: 0, filteredCount: 0 })?.message
        === "“空书” has no excerpt cards yet. Start recording from the Glean workspace or the \"New excerpt\" command."
      && deriveBookEmbedEmptyState({ hasBook: true, bookExcerptCount: 2, filteredCount: 0 })?.message
        === "No excerpts match the current filters."
  );
  setLanguage("zh");
}

/* =====================================================================
   9. AI 校验 / transport 英文文案且脱敏不变
   ===================================================================== */
console.log("AI 错误与测试连接英文输出（保持脱敏）");
{
  setMockLanguage("zh");
  setLanguageFromSettings({ language: "en" });
  check(
    "en AI 配置校验与运行时标签为英文",
    validateAiBaseUrl("").error === "API URL cannot be empty"
      && validateAiBaseUrl(" http://localhost").error.includes("whitespace")
      && validateAiBaseUrl("ftp://example.com").error.includes("http://")
      && validateAiBaseUrl("https://user:pass@api.example.com/v1").error.includes("username or password")
      && validateAiBaseUrl("https://api.example.com/v1?key=secret").error.includes("query parameters")
      && validateAiBaseUrl("https://api.example.com/v1%3Fkey=secret").error.includes("encoded ?")
      && formatAiBaseUrlForDisplay("ftp://example.com/v1") === "this address"
      && AI_RUNTIME_LABELS["openai-compatible"] === "OpenAI-compatible"
      && AI_RUNTIME_LABELS["ollama"] === "Ollama (local)"
      && AI_RUNTIME_LABELS["lm-studio"] === "LM Studio (local)"
      && AI_RUNTIME_LABELS["disabled"] === "Off"
  );
  let disabledError = "";
  try {
    assertModelConfig({
      runtime: "disabled",
      apiBaseUrl: "http://localhost:11434/v1",
      apiKey: "",
      model: "qwen2.5"
    });
  } catch (error) {
    disabledError = error instanceof Error ? error.message : String(error);
  }
  check("en assertModelConfig 关闭态错误为英文", disabledError === "AI coach is disabled. You can enable it in settings.");

  const disabledResult = await testConnection({
    runtime: "disabled",
    apiBaseUrl: "http://localhost:11434/v1",
    apiKey: "sk-en-secret",
    model: "qwen2.5"
  });
  check(
    "en testConnection 关闭态错误为英文",
    disabledResult.ok === false
      && disabledResult.message === "AI coach is disabled. Select a provider and confirm enabling it first."
  );

  const requests: string[] = [];
  setRequestUrlHandler(async (param) => {
    requests.push(param.url);
    return { status: 200, text: "{}", json: { data: [] } };
  });
  const okResult = await testConnection({
    runtime: "openai-compatible",
    apiBaseUrl: "http://localhost:11434/v1",
    apiKey: "sk-en-secret",
    model: "qwen2.5"
  });
  setRequestUrlHandler(async () => ({ status: 401, text: "invalid key sk-en-secret" }));
  const authResult = await testConnection({
    runtime: "openai-compatible",
    apiBaseUrl: "http://localhost:11434/v1",
    apiKey: "sk-en-secret",
    model: "qwen2.5"
  });
  setRequestUrlHandler(null);
  check(
    "en 测试连接成功 / 401 文案为英文且仍脱敏不泄露 API Key",
    requests.length === 1
      && okResult.ok === true
      && /^Connection succeeded \(HTTP 200, \d+ms\)$/.test(okResult.message)
      && authResult.ok === false
      && authResult.message.includes("Connection failed: the service rejected the request (HTTP 401)")
      && authResult.message.includes("API Key")
      && !authResult.message.includes("sk-en-secret")
  );
  setLanguage("zh");
}

/* =====================================================================
   10. 末尾恢复默认 zh，保证测试结束无残留
   ===================================================================== */
{
  resetZh();
  check(
    "测试结束恢复默认 auto + zh",
    getCurrentLocale() === "zh" && getCurrentLanguage() === "auto" && t("common.cancel") === "取消"
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} i18n test(s) failed`);
  process.exit(1);
}
console.log("all i18n tests passed");
