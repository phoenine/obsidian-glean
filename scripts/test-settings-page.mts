/**
 * Item 68 设置页重新设计测试（静态结构 + 真实交互逻辑，不依赖无头浏览器）：
 * - 旧 data.json 含 includeThinkingCallouts 静默忽略且不丢其他设置；
 * - 四分区白话标题 / 文案 / 无内部术语 / 思考卡开关移除；
 * - 高级与兼容默认折叠与两项开关；
 * - AI 服务商切换下游置灰禁用、API Key 默认隐藏与显隐切换；
 * - 心情紧凑单行编辑器、单实例色板弹层、校验、hex 规范化、添加/删除/恢复默认；
 * - hide / display 清理监听器与弹层 DOM 幂等。
 */
import { readFile } from "node:fs/promises";
import {
  App,
  Notice,
  getMockElement,
  getSettingTabDocument,
  setRequestUrlHandler
} from "./mocks/obsidian-mock.ts";
import { MockEvent } from "./mocks/dom-mock.ts";
import { DEFAULT_SETTINGS, normalizeSettings, ZhaiZhaiSettingTab } from "../src/settings.ts";
import {
  DEFAULT_MOOD_COLORS,
  DEFAULT_MOOD_NAMES,
  MOOD_COLOR_SWATCHES,
  normalizeHexColor
} from "../src/utils/mood-colors.ts";
import type ZhaiZhaiPlugin from "../src/main.ts";
import type { ZhaiZhaiSettings } from "../src/types.ts";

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

function makeAiConfig(overrides: Partial<ZhaiZhaiSettings["aiModel"]> = {}): ZhaiZhaiSettings["aiModel"] {
  return {
    runtime: "disabled",
    apiBaseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o-mini",
    ...overrides
  };
}

function makePlugin(overrides: Partial<ZhaiZhaiSettings> = {}): {
  plugin: { settings: ZhaiZhaiSettings; saveSettings: () => Promise<void> };
  saves: () => number;
} {
  const settings = normalizeSettings({
    ...DEFAULT_SETTINGS,
    ...overrides,
    aiModel: overrides.aiModel ?? makeAiConfig()
  });
  let saveCount = 0;
  const plugin = {
    settings,
    saveSettings: async (): Promise<void> => {
      saveCount += 1;
    }
  };
  return { plugin, saves: () => saveCount };
}

function setup(overrides: Partial<ZhaiZhaiSettings> = {}) {
  const { plugin, saves } = makePlugin(overrides);
  const app = new App({});
  const tab = new ZhaiZhaiSettingTab(
    app as unknown as ConstructorParameters<typeof ZhaiZhaiSettingTab>[0],
    plugin as unknown as ZhaiZhaiPlugin
  );
  tab.display();
  const container = getMockElement(tab.containerEl);
  const doc = getSettingTabDocument(tab.containerEl);
  const win = doc.defaultView;
  return { tab, plugin, container, doc, win, saves };
}

function fire(target: { dispatchEvent(event: unknown): boolean }, type: string, init: Record<string, unknown> = {}): void {
  target.dispatchEvent(new MockEvent(type, init));
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function setInputValue(input: ReturnType<typeof getMockElement>, value: string): void {
  input.value = value;
  fire(input, "input");
}

function settingByName(container: ReturnType<typeof getMockElement>, name: string) {
  const item = container.querySelectorAll(".setting-item").find(
    (element) => element.querySelector(".setting-item-name")?.textContent === name
  );
  if (!item) throw new Error(`未找到设置项：${name}`);
  return item;
}

function settingDescText(container: ReturnType<typeof getMockElement>, name: string): string {
  return settingByName(container, name).querySelector(".setting-item-description")?.textContent ?? "";
}

function moodRow(container: ReturnType<typeof getMockElement>, index: number) {
  const row = container.querySelectorAll(".zz-mood-item")[index];
  if (!row) throw new Error(`未找到第 ${index + 1} 行心情`);
  return row;
}

const uiForbiddenTerms = ["渲染块", "callout", "骨架", "glean-book", "dataviewjs", "信息卡片块"];
const sourceForbiddenTerms = ["渲染块", "callout", "骨架", "glean-book", "信息卡片块"];

console.log("旧 data.json 兼容：includeThinkingCallouts 静默忽略");
{
  let normalized: ZhaiZhaiSettings | null = null;
  let threw = false;
  try {
    normalized = normalizeSettings({
      booksFolder: "我的书",
      excerptsFolder: "我的摘抄",
      moods: ["冷静", "专注"],
      moodColors: { "专注": "#FF8800" },
      defaultStatus: "读完",
      includeThinkingCallouts: false,
      includeDataviewSection: false,
      wrapNameInBookBrackets: false,
      homeFile: "Custom/Home.base",
      aiModel: {
        runtime: "ollama",
        apiBaseUrl: "http://localhost:11434/v1",
        apiKey: "sk-test",
        model: "qwen2.5"
      }
    });
  } catch {
    threw = true;
  }
  check("含 includeThinkingCallouts 的旧 data.json 归一化不报错", !threw && normalized !== null);
  check(
    "归一化结果与默认设置均不再暴露 includeThinkingCallouts",
    normalized !== null
      && !Object.prototype.hasOwnProperty.call(normalized, "includeThinkingCallouts")
      && !("includeThinkingCallouts" in normalized)
      && !("includeThinkingCallouts" in DEFAULT_SETTINGS)
      && !JSON.stringify(normalized).includes("includeThinkingCallouts")
  );
  check(
    "旧 data.json 的其他设置全部保留不丢",
    normalized !== null
      && normalized.booksFolder === "我的书"
      && normalized.excerptsFolder === "我的摘抄"
      && normalized.defaultStatus === "读完"
      && normalized.moods.join(",") === "冷静,专注"
      && normalized.moodColors["专注"] === "#ff8800"
      && normalizeHexColor(normalized.moodColors["冷静"]) === "#3e84e6"
      && normalized.includeDataviewSection === false
      && normalized.wrapNameInBookBrackets === false
      && normalized.homeFile === "Custom/Home.base"
      && normalized.aiModel.runtime === "ollama"
      && normalized.aiModel.apiBaseUrl === "http://localhost:11434/v1"
      && normalized.aiModel.apiKey === "sk-test"
      && normalized.aiModel.model === "qwen2.5",
    JSON.stringify(normalized)
  );
}

console.log("四分区白话重构与静态结构");
{
  const { tab, plugin, container, doc, saves } = setup();
  check("容器 class 为 zhaizhai-settings", container.classList.contains("zhaizhai-settings"));
  check(
    "移除顶部 h2、导语与旧 settingsSection 卡片包装",
    !container.querySelector("h2")
      && !container.querySelector(".zz-settings-intro")
      && !container.querySelector(".zz-settings-section")
      && !container.querySelector(".zz-settings-section-header")
  );

  const headings = container.querySelectorAll(".zz-settings-heading");
  check(
    "使用原生 Obsidian 分组标题并按顺序渲染四分区",
    headings.length === 4
      && headings[0].textContent === "目录"
      && headings[0].classList.contains("setting-item-heading")
      && headings[1].textContent === "摘抄与书籍"
      && headings[1].classList.contains("setting-item-heading")
      && headings[2].textContent === "AI 教练"
      && headings[2].classList.contains("setting-item-heading")
      && headings[3].textContent.includes("高级与兼容")
      && headings[3].classList.contains("zz-collapsible-summary"),
    headings.map((heading) => heading.textContent).join(" | ")
  );

  const expectedItems: Array<[string, string]> = [
    ["书籍目录", "新建书籍笔记存放的文件夹，不存在时将自动创建"],
    ["摘抄目录", "保存摘抄笔记存放的文件夹，不存在时将自动创建"],
    ["默认状态", "新建书籍时的默认阅读状态"],
    ["心情选项", "自定义摘抄可选的心情与颜色，点击色值可打开色板快速调整"],
    ["AI 服务商", "用于摘抄推荐类比与思考点评的 AI 服务，选「关闭」可停用"],
    ["API 地址", "服务商提供的接口地址，本地服务可直接使用默认地址"],
    [
      "API Key",
      "仅保存在本地插件配置 data.json，未加密；请勿在共享设备上保存敏感 Key；云端服务需要填写，本地模型可留空"
    ],
    ["模型", "填写要使用的模型名称，如 gpt-4o-mini、deepseek-chat 等"],
    [
      "新建书籍附带摘抄卡片墙",
      "控制在书籍笔记正文里写入哪种摘抄卡片墙；仅影响新建书籍，已有笔记不受影响"
    ],
    ["书名自动加书名号《》", "新建书籍文件命名为《书名》.md，已有文件不受影响"]
  ];
  for (const [name, desc] of expectedItems) {
    const item = container.querySelectorAll(".setting-item, .zz-mood-setting-head").find(
      (element) => element.querySelector(".setting-item-name")?.textContent === name
    );
    check(
      `设置项「${name}」存在且说明文案为白话定稿`,
      Boolean(item) && item?.querySelector(".setting-item-description")?.textContent === desc,
      `${name} -> ${item?.querySelector(".setting-item-description")?.textContent ?? "(missing)"}`
    );
  }

  const names = container.querySelectorAll(".setting-item-name").map((element) => element.textContent);
  check(
    "默认状态位于心情选项之上，分区顺序正确",
    names.indexOf("默认状态") >= 0
      && names.indexOf("心情选项") >= 0
      && names.indexOf("默认状态") < names.indexOf("心情选项")
      && names.indexOf("书籍目录") < names.indexOf("摘抄目录")
      && names.indexOf("摘抄目录") < names.indexOf("默认状态")
      && names.indexOf("心情选项") < names.indexOf("AI 服务商")
      && names.indexOf("模型") < names.indexOf("新建书籍附带摘抄卡片墙")
  );

  const renderedText = doc.body.textContent;
  check(
    "界面文案（含弹层）不含内部术语与旧设置项标题",
    uiForbiddenTerms.every((term) => !renderedText.includes(term))
      && !renderedText.includes("摘抄正文写入思考卡片")
      && !renderedText.includes("新书正文写入读书卡片渲染块")
      && !renderedText.includes("运行环境")
      && !renderedText.includes("Base URL")
      && !renderedText.includes("保存与书籍")
      && !renderedText.includes("摘抄录入")
      && !renderedText.includes("重置默认")
      && !renderedText.includes("至少保留一个心情"),
    renderedText.slice(0, 600)
  );
  const settingsSource = await readFile("src/settings.ts", "utf8");
  check(
    "settings.ts 中不再出现思考卡开关字段与内部术语",
    !settingsSource.includes("includeThinkingCallouts")
      && !settingsSource.includes("摘抄正文写入思考卡片")
      && sourceForbiddenTerms.every((term) => !settingsSource.includes(term))
  );
  const settingsStylesSource = await readFile("styles.css", "utf8");
  check(
    "设置页提示改用 hidden 属性 + 作用域 CSS，不内联设置 display",
    !settingsSource.includes('style.setProperty("display"')
      && !settingsSource.includes('style.removeProperty("display")')
      && settingsSource.includes('disabledHintEl.setAttribute("hidden", "")')
      && settingsSource.includes('disabledHintEl.removeAttribute("hidden")')
      && settingsSource.includes('dataviewHintEl.setAttribute("hidden", "")')
      && settingsSource.includes('dataviewHintEl.removeAttribute("hidden")')
      && settingsStylesSource.includes(
        ".zhaizhai-settings .zz-ai-disabled-hint[hidden],\n.zhaizhai-settings .zz-book-cards-hint[hidden] {\n  display: none;\n}"
      )
  );

  const details = container.querySelector("details.zz-settings-collapsible");
  const summary = container.querySelector(".zz-collapsible-summary");
  check(
    "高级与兼容使用 details 默认折叠并带无障碍属性",
    Boolean(details)
      && details.tagName.toLowerCase() === "details"
      && !details.hasAttribute("open")
      && Boolean(summary)
      && summary?.tagName.toLowerCase() === "summary"
      && summary?.getAttribute("aria-expanded") === "false"
      && Boolean(summary?.querySelector('[data-icon="chevron-right"]'))
      && summary?.querySelector(".zz-collapsible-meta")?.textContent === "2 项兼容设置"
      && Boolean(summary?.querySelector(".zz-collapsible-chevron")),
    doc.body.textContent.slice(0, 300)
  );
  const advancedItems = details.querySelectorAll(".zz-setting-book-wall, .zz-setting-book-brackets");
  const bookCardsSetting = details.querySelector(".zz-setting-book-wall");
  const bracketsSetting = details.querySelector(".zz-setting-book-brackets");
  const bookCardsSelect = details.querySelector(".zz-book-cards-select");
  const dataviewHint = details.querySelector(".zz-book-cards-hint");
  check(
    "折叠区内仍为两项兼容设置（卡片墙三态下拉 + 书名号开关默认关闭）",
    advancedItems.length === 2
      && bookCardsSetting?.querySelector(".setting-item-name")?.textContent === "新建书籍附带摘抄卡片墙"
      && bracketsSetting?.querySelector(".setting-item-name")?.textContent === "书名自动加书名号《》"
      && Boolean(bookCardsSelect)
      && bracketsSetting?.querySelector(".checkbox-container")?.classList.contains("is-enabled") === false
      && plugin.settings.wrapNameInBookBrackets === false
      && details.querySelectorAll(".zz-toggle-setting").length === 1,
    advancedItems.map((row) => row.textContent).join(" | ")
  );
  details.setAttribute("open", "");
  fire(details, "toggle", { bubbles: false });
  check("折叠区展开时 aria-expanded 同步为 true", summary?.getAttribute("aria-expanded") === "true");

  const cardOptions = bookCardsSelect?.querySelectorAll("option") ?? [];
  check(
    "卡片墙下拉提供三种白话选项且默认选中内置卡片墙",
    cardOptions.length === 3
      && cardOptions[0].value === "embed"
      && cardOptions[0].textContent === "拾墨内置卡片墙（推荐）"
      && cardOptions[1].value === "none"
      && cardOptions[1].textContent === "不写入（保持笔记简洁）"
      && cardOptions[2].value === "dataviewjs"
      && cardOptions[2].textContent === "Dataview 兼容块（旧版）"
      && bookCardsSelect?.value === "embed"
      && dataviewHint?.textContent === "需安装 Dataview 插件"
      && dataviewHint?.hasAttribute("hidden") === true,
    cardOptions.map((option) => `${option.value}=${option.textContent}`).join(" | ")
  );

  const secondToggle = bracketsSetting?.querySelector(".checkbox-container");
  const savesBeforeToggles = saves();
  if (bookCardsSelect) {
    bookCardsSelect.value = "dataviewjs";
    fire(bookCardsSelect, "change");
  }
  check(
    "选择 Dataview 兼容块立即持久化并显示需安装 Dataview 提示",
    plugin.settings.bookCardsMode === "dataviewjs"
      && plugin.settings.includeDataviewSection === true
      && dataviewHint?.hasAttribute("hidden") === false
      && saves() === savesBeforeToggles + 1
  );
  if (bookCardsSelect) {
    bookCardsSelect.value = "none";
    fire(bookCardsSelect, "change");
  }
  check(
    "选择不写入立即持久化、隐藏 Dataview 提示并同步兼容布尔值",
    plugin.settings.bookCardsMode === "none"
      && plugin.settings.includeDataviewSection === false
      && dataviewHint?.hasAttribute("hidden") === true
      && saves() === savesBeforeToggles + 2
  );
  if (bookCardsSelect) {
    bookCardsSelect.value = "embed";
    fire(bookCardsSelect, "change");
  }
  check("切回拾墨内置卡片墙恢复默认并隐藏提示", plugin.settings.bookCardsMode === "embed" && saves() === savesBeforeToggles + 3);
  secondToggle?.click();
  check(
    "切换「书名自动加书名号《》」立即更新设置并持久化",
    plugin.settings.wrapNameInBookBrackets === true
      && secondToggle?.classList.contains("is-enabled")
      && saves() === savesBeforeToggles + 4
  );

  tab.hide();
}

console.log("目录 / 默认状态 / AI 教练与 API Key 显隐");
{
  const { tab, plugin, container, doc, saves } = setup({
    aiModel: makeAiConfig({ apiKey: "sk-initial" })
  });
  (globalThis as { document?: unknown }).document = doc;
  const booksInput = container.querySelector(".zz-books-folder-input");
  const excerptsInput = container.querySelector(".zz-excerpts-folder-input");
  check("目录输入存在并回显当前设置", booksInput?.value === "Books" && excerptsInput?.value === "Excerpts");

  const focusBooks = tab.focusFolderInput("booksFolder");
  check(
    "focusFolderInput 可聚焦并选中指定目录输入框",
    focusBooks === true && doc.activeElement === booksInput && booksInput?.selectionStart === 0 && booksInput?.selectionEnd === booksInput?.value.length
  );

  const savesBeforeInvalid = saves();
  setInputValue(booksInput, "/absolute/path");
  check(
    "非法书籍目录被拦截：不改设置、不保存并由 Notice 提示",
    plugin.settings.booksFolder === "Books" && saves() === savesBeforeInvalid
  );
  setInputValue(booksInput, " NewBooks ");
  check(
    "合法书籍目录即时保存",
    plugin.settings.booksFolder === "NewBooks" && saves() === savesBeforeInvalid + 1
  );
  booksInput.value = "SomethingElse";
  fire(booksInput, "blur");
  check("失焦时非法/未保存输入回填已保存目录", booksInput.value === "NewBooks");
  setInputValue(booksInput, "NewBooks/");
  fire(booksInput, "blur");
  check("合法斜杠规范写回目录并回填展示", plugin.settings.booksFolder === "NewBooks" && booksInput.value === "NewBooks");
  setInputValue(excerptsInput, "NewExcerpts");
  check("摘抄目录即时保存", plugin.settings.excerptsFolder === "NewExcerpts");

  const statusSelect = container.querySelector(".zz-default-status-select");
  statusSelect.value = "读完";
  fire(statusSelect, "change");
  check("默认状态下拉即时保存", plugin.settings.defaultStatus === "读完");

  const runtimeSelect = container.querySelector(".zz-ai-runtime-select");
  const baseUrlInput = container.querySelector(".zz-ai-base-url-input");
  const apiKeyInput = container.querySelector(".zz-secret-input");
  const apiKeyToggle = container.querySelector(".zz-secret-toggle");
  const modelInput = container.querySelector(".zz-ai-model-input");
  const aiRows = container.querySelectorAll(".zz-ai-field-row");
  const testButton = container.querySelector(".zz-ai-test-btn");
  const testRow = container.querySelector(".zz-ai-test-row");
  const testResult = container.querySelector(".zz-ai-test-result");
  const baseUrlError = container.querySelector(".zz-ai-base-url-error");
  const disabledHint = container.querySelector(".zz-ai-disabled-hint");
  check(
    "新装默认「关闭」：下游三项与测试连接禁用置灰、保留已填值并提示确认后启用",
    aiRows.length === 3
      && runtimeSelect?.value === "disabled"
      && plugin.settings.aiModel.runtime === "disabled"
      && baseUrlInput?.value === "https://api.openai.com/v1"
      && modelInput?.value === "gpt-4o-mini"
      && apiKeyInput?.value === "sk-initial"
      && baseUrlInput?.disabled === true
      && apiKeyInput?.disabled === true
      && apiKeyToggle?.disabled === true
      && modelInput?.disabled === true
      && testButton?.disabled === true
      && testRow?.classList.contains("is-disabled") === true
      && aiRows.every((row) => row.classList.contains("is-disabled"))
      && disabledHint?.textContent === "选择服务商并确认后启用"
      && disabledHint?.hasAttribute("hidden") === false
      && disabledHint?.style.getPropertyValue("display") === ""
  );
  const disabledKeyType = apiKeyInput.type;
  apiKeyToggle.click();
  check("禁用状态下 API Key 显隐按钮不响应", apiKeyInput.type === disabledKeyType);

  // 关闭 → 启用：先在设置页弹隐私确认，取消不产生任何持久化改动
  const savesBeforeCancel = saves();
  runtimeSelect.value = "ollama";
  fire(runtimeSelect, "change");
  const confirmModal = doc.body.querySelector(".zz-ai-enable-modal");
  const modalText = confirmModal?.textContent ?? "";
  check(
    "从「关闭」切换到启用先弹出隐私确认弹窗并写清数据发送/本地明文 Key/可切回关闭",
    Boolean(confirmModal)
      && modalText.includes("启用 AI 服务商？")
      && modalText.includes("摘抄原文、思考卡内容")
      && modalText.includes("作者、分类、书籍简介")
      && modalText.includes("最多五条同书摘抄原文")
      && modalText.includes("API 地址")
      && modalText.includes("不使用 AI 时不会发送任何数据")
      && modalText.includes("data.json")
      && modalText.includes("未加密")
      && modalText.includes("请勿在共享设备保存敏感 Key")
      && modalText.includes("切回「关闭」")
      && confirmModal?.querySelector(".zz-ai-enable-cancel")?.textContent === "取消"
      && confirmModal?.querySelector(".zz-ai-enable-confirm")?.textContent === "同意并启用"
      && plugin.settings.aiModel.runtime === "disabled"
      && saves() === savesBeforeCancel
  );
  confirmModal?.querySelector(".zz-ai-enable-cancel")?.click();
  check(
    "取消确认后保持关闭、不保存且下拉恢复显示「关闭」",
    plugin.settings.aiModel.runtime === "disabled"
      && runtimeSelect.value === "disabled"
      && baseUrlInput.disabled === true
      && saves() === savesBeforeCancel
      && doc.body.querySelector(".zz-ai-enable-modal") === null
  );

  runtimeSelect.value = "lm-studio";
  fire(runtimeSelect, "change");
  const escModal = doc.body.querySelector(".zz-ai-enable-modal");
  escModal?.dispatchEvent(new MockEvent("keydown", { key: "Escape", bubbles: true }));
  check(
    "Esc 关闭确认弹窗视为取消：不改设置、下拉回关闭、无持久化改动",
    doc.body.querySelector(".zz-ai-enable-modal") === null
      && plugin.settings.aiModel.runtime === "disabled"
      && runtimeSelect.value === "disabled"
      && saves() === savesBeforeCancel
  );

  runtimeSelect.value = "ollama";
  fire(runtimeSelect, "change");
  doc.body.querySelector(".zz-ai-enable-confirm")?.click();
  check(
    "确认启用后保存新 runtime、联动默认 API 地址并恢复下游输入框与测试按钮",
    doc.body.querySelector(".zz-ai-enable-modal") === null
      && plugin.settings.aiModel.runtime === "ollama"
      && plugin.settings.aiModel.apiBaseUrl === "http://localhost:11434/v1"
      && baseUrlInput.value === "http://localhost:11434/v1"
      && baseUrlInput.disabled === false
      && apiKeyInput.disabled === false
      && apiKeyToggle.disabled === false
      && modelInput.disabled === false
      && testButton.disabled === false
      && testRow?.classList.contains("is-disabled") === false
      && disabledHint?.hasAttribute("hidden") === true
      && disabledHint?.style.getPropertyValue("display") === ""
      && aiRows.every((row) => !row.classList.contains("is-disabled"))
      && saves() === savesBeforeCancel + 1
  );

  const savesBeforeRuntimeSwitch = saves();
  runtimeSelect.value = "lm-studio";
  fire(runtimeSelect, "change");
  check(
    "已启用服务商之间切换不再弹确认并同步默认 API 地址",
    doc.body.querySelector(".zz-ai-enable-modal") === null
      && plugin.settings.aiModel.runtime === "lm-studio"
      && plugin.settings.aiModel.apiBaseUrl === "http://localhost:1234/v1"
      && baseUrlInput.value === "http://localhost:1234/v1"
      && saves() === savesBeforeRuntimeSwitch + 1
  );

  const savesBeforeDisable = saves();
  runtimeSelect.value = "disabled";
  fire(runtimeSelect, "change");
  check(
    "选「关闭」不弹确认、下游三项与测试连接置灰禁用但保留已填值不清空",
    doc.body.querySelector(".zz-ai-enable-modal") === null
      && plugin.settings.aiModel.runtime === "disabled"
      && plugin.settings.aiModel.apiBaseUrl === "http://localhost:1234/v1"
      && baseUrlInput.disabled === true
      && apiKeyInput.disabled === true
      && apiKeyToggle.disabled === true
      && modelInput.disabled === true
      && testButton.disabled === true
      && testRow?.classList.contains("is-disabled") === true
      && baseUrlInput.value === "http://localhost:1234/v1"
      && modelInput.value === "gpt-4o-mini"
      && apiKeyInput.value === "sk-initial"
      && aiRows.every((row) => row.classList.contains("is-disabled"))
      && saves() === savesBeforeDisable + 1
  );

  runtimeSelect.value = "ollama";
  fire(runtimeSelect, "change");
  doc.body.querySelector(".zz-ai-enable-confirm")?.click();
  check(
    "再次确认启用恢复启用态",
    plugin.settings.aiModel.runtime === "ollama"
      && plugin.settings.aiModel.apiBaseUrl === "http://localhost:11434/v1"
      && baseUrlInput.value === "http://localhost:11434/v1"
      && testButton.disabled === false
  );

  check(
    "API Key 默认 password 且带眼形显隐按钮",
    apiKeyInput.type === "password"
      && apiKeyToggle.getAttribute("aria-label") === "显示 API Key"
      && apiKeyToggle.getAttribute("aria-pressed") === "false"
      && Boolean(apiKeyToggle.querySelector('[data-icon="eye"]'))
  );
  const savesBeforeVisibility = saves();
  apiKeyToggle.click();
  check(
    "点击眼形按钮显示 API Key，仅切显示不改保存值",
    apiKeyInput.type === "text"
      && apiKeyToggle.getAttribute("aria-label") === "隐藏 API Key"
      && apiKeyToggle.getAttribute("aria-pressed") === "true"
      && Boolean(apiKeyToggle.querySelector('[data-icon="eye-off"]'))
      && plugin.settings.aiModel.apiKey === "sk-initial"
      && saves() === savesBeforeVisibility
  );
  apiKeyToggle.click();
  check(
    "再次点击恢复隐藏",
    apiKeyInput.type === "password"
      && apiKeyToggle.getAttribute("aria-label") === "显示 API Key"
      && apiKeyToggle.getAttribute("aria-pressed") === "false"
      && Boolean(apiKeyToggle.querySelector('[data-icon="eye"]'))
  );
  setInputValue(apiKeyInput, " sk-updated ");
  check("API Key 修改即时保存（去首尾空白）", plugin.settings.aiModel.apiKey === "sk-updated");
  setInputValue(modelInput, " deepseek-chat ");
  check("模型修改即时保存", plugin.settings.aiModel.model === "deepseek-chat");

  // Base URL 校验：非法不保存 + 内联错误 + 阻止测试连接 + 失焦回填
  const savesBeforeInvalidUrl = saves();
  setInputValue(baseUrlInput, "ftp://example.com/v1");
  check(
    "设置页拦截非法 API 地址：不保存、输入无效标记并内联错误",
    plugin.settings.aiModel.apiBaseUrl === "http://localhost:11434/v1"
      && saves() === savesBeforeInvalidUrl
      && baseUrlInput.classList.contains("is-invalid")
      && baseUrlInput.getAttribute("aria-invalid") === "true"
      && baseUrlError?.classList.contains("is-visible") === true
      && (baseUrlError?.textContent ?? "").includes("API 地址")
  );
  const invalidUrlRequests: string[] = [];
  setRequestUrlHandler(async (param) => {
    invalidUrlRequests.push(param.url);
    return { status: 200, text: "{}" };
  });
  Notice.messages.length = 0;
  testButton.click();
  check(
    "非法 API 地址时阻止测试连接：不发请求并给出错误提示",
    invalidUrlRequests.length === 0
      && Notice.messages.some((message) => message.includes("无法测试连接") && message.includes("API 地址"))
  );
  fire(baseUrlInput, "blur");
  check(
    "非法 API 地址失焦回填上次合法值并清除错误态",
    baseUrlInput.value === "http://localhost:11434/v1"
      && !baseUrlInput.classList.contains("is-invalid")
      && baseUrlError?.classList.contains("is-visible") === false
  );
  setInputValue(baseUrlInput, " javascript:alert(1) ");
  check(
    "非法 scheme 同样被拦截且不保存",
    plugin.settings.aiModel.apiBaseUrl === "http://localhost:11434/v1"
      && saves() === savesBeforeInvalidUrl
      && baseUrlInput.classList.contains("is-invalid")
  );
  setInputValue(baseUrlInput, "http://127.0.0.1:11434/v1/");
  check(
    "合法 http 本地地址保存并清除错误态",
    plugin.settings.aiModel.apiBaseUrl === "http://127.0.0.1:11434/v1/"
      && saves() === savesBeforeInvalidUrl + 1
      && !baseUrlInput.classList.contains("is-invalid")
      && baseUrlError?.classList.contains("is-visible") === false
  );
  setInputValue(baseUrlInput, "http://exa mple.com/v1");
  check(
    "含空白的 API 地址被拦截且不保存",
    plugin.settings.aiModel.apiBaseUrl === "http://127.0.0.1:11434/v1/"
      && saves() === savesBeforeInvalidUrl + 1
      && baseUrlInput.classList.contains("is-invalid")
      && (baseUrlError?.textContent ?? "").includes("空白")
  );
  setInputValue(baseUrlInput, "https://api.example.com/v1?key=secret");
  check(
    "含查询参数的 API 地址被拦截且不保存",
    plugin.settings.aiModel.apiBaseUrl === "http://127.0.0.1:11434/v1/"
      && saves() === savesBeforeInvalidUrl + 1
      && baseUrlInput.classList.contains("is-invalid")
      && (baseUrlError?.textContent ?? "").includes("查询参数")
  );
  setInputValue(baseUrlInput, "https://user:pass@api.example.com/v1");
  check(
    "含用户名/密码的 API 地址被拦截且不保存",
    plugin.settings.aiModel.apiBaseUrl === "http://127.0.0.1:11434/v1/"
      && saves() === savesBeforeInvalidUrl + 1
      && baseUrlInput.classList.contains("is-invalid")
      && (baseUrlError?.textContent ?? "").includes("用户名或密码")
  );
  setInputValue(baseUrlInput, "https://api.example.com/v1%3Fkey=secret");
  check(
    "路径含编码后的 ?/# 的 API 地址被拦截且不保存",
    plugin.settings.aiModel.apiBaseUrl === "http://127.0.0.1:11434/v1/"
      && saves() === savesBeforeInvalidUrl + 1
      && baseUrlInput.classList.contains("is-invalid")
      && (baseUrlError?.textContent ?? "").includes("编码后的")
  );
  setInputValue(baseUrlInput, "http://localhost:11434/v1");

  // 测试连接：测试中 / 防重复点击 / 成功耗时 / 401 脱敏
  Notice.messages.length = 0;
  const connectionRequests: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
  let resolveConnection: ((value: { status: number; text: string; json?: unknown }) => void) | null = null;
  setRequestUrlHandler((param) => {
    connectionRequests.push(param);
    return new Promise((resolve) => {
      resolveConnection = resolve;
    });
  });
  const savesBeforeTest = saves();
  testButton.click();
  const testingState = testButton.disabled === true
    && testButton.textContent === "测试中…"
    && testResult?.textContent === "正在测试连接…"
    && testButton.getAttribute("aria-busy") === "true"
    && testResult?.classList.contains("is-testing") === true;
  testButton.click();
  check(
    "测试连接点击后显示测试中并禁用按钮，重复点击不重复发请求",
    testingState && connectionRequests.length === 1
  );
  resolveConnection?.({ status: 200, text: "{}", json: { data: [] } });
  await flushMicrotasks();
  check(
    "测试连接成功：显示结果与耗时 Notice、恢复按钮且仅 GET /models 带 Authorization",
    connectionRequests.length === 1
      && connectionRequests[0].url === "http://localhost:11434/v1/models"
      && connectionRequests[0].method === "GET"
      && connectionRequests[0].headers?.Authorization === "Bearer sk-updated"
      && connectionRequests[0].body === undefined
      && testButton.disabled === false
      && testButton.textContent === "测试连接"
      && testButton.getAttribute("aria-busy") === null
      && testResult?.classList.contains("is-success") === true
      && /连接成功.*\d+ms/.test(testResult?.textContent ?? "")
      && Notice.messages.some((message) => message.includes("连接成功") && !message.includes("sk-updated"))
      && saves() === savesBeforeTest
  );

  Notice.messages.length = 0;
  setRequestUrlHandler(async (param) => {
    connectionRequests.push(param);
    return { status: 401, text: "invalid key sk-updated" };
  });
  testButton.click();
  await flushMicrotasks();
  check(
    "测试连接 401：提示检查 API Key 且结果与 Notice 均不泄露 API Key",
    testResult?.classList.contains("is-error") === true
      && (testResult?.textContent ?? "").includes("401")
      && (testResult?.textContent ?? "").includes("API Key")
      && Notice.messages.some((message) => message.includes("401"))
      && !Notice.messages.some((message) => message.includes("sk-updated"))
      && !(testResult?.textContent ?? "").includes("sk-updated")
  );
  setRequestUrlHandler(null);
  tab.hide();

  const enabledSetup = setup({
    aiModel: makeAiConfig({
      runtime: "ollama",
      apiBaseUrl: "http://localhost:11434/v1",
      apiKey: "sk-enabled",
      model: "qwen2.5"
    })
  });
  check(
    "加载已有启用配置不弹确认、下拉与下游保持启用态",
    enabledSetup.doc.body.querySelector(".zz-ai-enable-modal") === null
      && enabledSetup.container.querySelector(".zz-ai-runtime-select")?.value === "ollama"
      && enabledSetup.container.querySelector(".zz-ai-base-url-input")?.disabled === false
      && enabledSetup.container.querySelector(".zz-ai-test-btn")?.disabled === false
      && enabledSetup.container.querySelector(".zz-ai-disabled-hint")?.hasAttribute("hidden") === true
  );
  enabledSetup.tab.hide();

  const disabledSetup = setup({ aiModel: makeAiConfig({ runtime: "disabled", apiKey: "sk-keep" }) });
  check(
    "以「关闭」状态渲染时初始化即禁用下游三项与测试连接并保留 Key",
    disabledSetup.container.querySelector(".zz-ai-base-url-input")?.disabled === true
      && disabledSetup.container.querySelector(".zz-secret-input")?.disabled === true
      && disabledSetup.container.querySelector(".zz-secret-toggle")?.disabled === true
      && disabledSetup.container.querySelector(".zz-ai-model-input")?.disabled === true
      && disabledSetup.container.querySelector(".zz-ai-test-btn")?.disabled === true
      && disabledSetup.container.querySelector(".zz-ai-test-row")?.classList.contains("is-disabled") === true
      && disabledSetup.container.querySelectorAll(".zz-ai-field-row").every((row) => row.classList.contains("is-disabled"))
      && disabledSetup.plugin.settings.aiModel.apiKey === "sk-keep"
  );
  disabledSetup.tab.hide();

  const openaiNoKeySetup = setup({
    aiModel: makeAiConfig({
      runtime: "openai-compatible",
      apiBaseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-4o-mini"
    })
  });
  let noKeyRequests = 0;
  setRequestUrlHandler(async () => {
    noKeyRequests += 1;
    return { status: 200, text: "{}" };
  });
  Notice.messages.length = 0;
  openaiNoKeySetup.container.querySelector(".zz-ai-test-btn")?.click();
  await flushMicrotasks();
  const noKeyResult = openaiNoKeySetup.container.querySelector(".zz-ai-test-result")?.textContent ?? "";
  check(
    "openai-compatible 未填 API Key 时设置页测试连接不发请求并给出友好错误",
    noKeyRequests === 0
      && noKeyResult.includes("API Key 为空")
      && Notice.messages.some((message) => message.includes("API Key 为空"))
  );
  setRequestUrlHandler(null);
  openaiNoKeySetup.tab.hide();
  delete (globalThis as { document?: unknown }).document;
}

console.log("心情编辑器：紧凑单行结构 / 预览 / 单实例色板");
{
  const { tab, plugin, container, doc, win, saves } = setup();
  const moodItems = container.querySelectorAll(".zz-mood-item");
  check(
    "默认渲染 5 行紧凑心情，计数与结构正确",
    moodItems.length === 5
      && container.querySelector(".zz-mood-count")?.textContent === "5 项"
      && moodItems.every((item) => {
        const row = item.querySelector(".zz-mood-row");
        const children = row?.children.map((child) => child.className) ?? [];
        return Boolean(item.querySelector(".zz-mood-dot-btn"))
          && Boolean(item.querySelector(".zz-mood-dot.zz-mood-themed"))
          && Boolean(item.querySelector(".zz-mood-name-input"))
          && Boolean(item.querySelector(".zz-mood-color-btn"))
          && Boolean(item.querySelector(".zz-mood-color-chip"))
          && Boolean(item.querySelector(".zz-mood-color-hex"))
          && Boolean(item.querySelector(".zz-mood-delete-btn [data-icon=\"trash-2\"]"))
          && children.length === 4
          && children[0].includes("zz-mood-dot-btn")
          && children[1].includes("zz-mood-name-input")
          && children[2].includes("zz-mood-color-btn")
          && children[3].includes("zz-mood-delete-btn")
          && Boolean(item.querySelector(".zz-mood-error[role=\"alert\"]"));
      })
      && moodItems.map((item) => item.querySelector(".zz-mood-name-input")?.value).join(",") === DEFAULT_MOOD_NAMES.join(",")
      && moodItems.map((item) => item.querySelector(".zz-mood-color-hex")?.textContent).join(",")
        === DEFAULT_MOOD_NAMES.map((name) => DEFAULT_MOOD_COLORS[name]).join(","),
    moodItems.map((item) => item.textContent).join(" | ")
  );
  check(
    "移除行内名称胶囊预览与每行平铺 14 色板",
    !container.querySelector(".zz-mood-settings-preview")
      && !container.querySelector(".zz-mood-settings-preview-name")
      && !container.querySelector(".zz-mood-settings-swatches")
      && !container.querySelector(".zz-mood-swatch")
      && container.querySelectorAll(".zz-mood-settings-row").length === 0
  );
  const previewBox = container.querySelector(".zz-mood-preview-box");
  const previewPills = container.querySelectorAll(".zz-mood-preview-pill");
  const previewCard = container.querySelector(".zz-mood-preview-card");
  const previewTagLabel = container.querySelector(".zz-mood-preview-tag-label");
  check(
    "保留底部卡片标签实时预览并初始联动首项配色",
    Boolean(previewBox)
      && container.querySelector(".zz-mood-preview-label")?.textContent === "卡片标签实时预览"
      && previewPills.length === 5
      && previewPills[0].classList.contains("is-active")
      && previewTagLabel?.textContent === "冷静"
      && previewCard?.style.getPropertyValue("--zz-mood-light-dot") === DEFAULT_MOOD_COLORS["冷静"]
      && previewCard?.style.getPropertyValue("--zz-mood-dark-dot") === "#74b0fc",
    `${previewTagLabel?.textContent} / ${previewCard?.style.getPropertyValue("--zz-mood-light-dot")}`
  );

  const popover = doc.body.querySelector(".zz-color-popover");
  const swatches = doc.body.querySelectorAll(".zz-color-swatch");
  const nativeInput = doc.body.querySelector(".zz-color-native-input");
  const hexInput = doc.body.querySelector(".zz-color-hex-input");
  check(
    "单实例色板弹层默认隐藏且结构齐全",
    doc.body.querySelectorAll(".zz-color-popover").length === 1
      && Boolean(popover)
      && popover?.getAttribute("role") === "dialog"
      && popover?.getAttribute("aria-label") === "选择心情颜色"
      && !popover?.classList.contains("is-open")
      && swatches.length === 14
      && swatches.map((swatch) => swatch.getAttribute("data-color")).join(",") === MOOD_COLOR_SWATCHES.join(",")
      && nativeInput?.type === "color"
      && hexInput?.getAttribute("aria-label") === "十六进制颜色值"
      && Boolean(doc.body.querySelector(".zz-color-popover-error[role=\"alert\"]"))
  );

  const firstColorBtn = moodRow(container, 0).querySelector(".zz-mood-color-btn");
  const firstDotBtn = moodRow(container, 0).querySelector(".zz-mood-dot-btn");
  const secondColorBtn = moodRow(container, 1).querySelector(".zz-mood-color-btn");
  firstColorBtn.click();
  check(
    "点击颜色按钮打开单实例弹层并同步标题/色值/焦点",
    popover.classList.contains("is-open")
      && popover.getAttribute("aria-hidden") === "false"
      && firstColorBtn.getAttribute("aria-expanded") === "true"
      && firstDotBtn.getAttribute("aria-expanded") === "true"
      && doc.body.querySelector(".zz-color-popover-title-text")?.textContent?.includes("冷静") === true
      && hexInput.value === "#3e84e6"
      && nativeInput.value === "#3e84e6"
      && swatches.filter((swatch) => swatch.classList.contains("is-active")).length === 1
      && swatches.find((swatch) => swatch.classList.contains("is-active"))?.getAttribute("data-color") === "#3e84e6"
      && doc.activeElement === hexInput
  );
  secondColorBtn.click();
  check(
    "切换另一行仍复用同一弹层实例（不创建第二个）",
    doc.body.querySelectorAll(".zz-color-popover").length === 1
      && firstColorBtn.getAttribute("aria-expanded") === "false"
      && secondColorBtn.getAttribute("aria-expanded") === "true"
      && doc.body.querySelector(".zz-color-popover-title-text")?.textContent?.includes("警醒") === true
      && hexInput.value === "#e35c5c"
      && swatches.find((swatch) => swatch.classList.contains("is-active"))?.getAttribute("data-color") === "#e35c5c"
  );

  fire(doc, "keydown", { key: "Escape" });
  check(
    "Esc 关闭弹层并把焦点归还触发按钮",
    !popover.classList.contains("is-open")
      && secondColorBtn.getAttribute("aria-expanded") === "false"
      && doc.activeElement === secondColorBtn
  );

  firstColorBtn.click();
  fire(container, "click");
  check(
    "点击弹层外部关闭弹层",
    !popover.classList.contains("is-open") && firstColorBtn.getAttribute("aria-expanded") === "false"
  );

  // 自动防溢出定位：左/下越界时夹紧并在下方不足时向上翻转
  firstColorBtn.click();
  firstColorBtn.getBoundingClientRect = () => ({
    left: 20,
    right: 120,
    top: 700,
    bottom: 728,
    width: 100,
    height: 28,
    x: 20,
    y: 700,
    toJSON: () => ({})
  });
  popover.offsetWidth = 248;
  popover.offsetHeight = 176;
  win.innerWidth = 480;
  win.innerHeight = 800;
  fire(win, "resize");
  check(
    "弹层定位在左侧与下方越界时夹紧视口并向上翻转",
    popover.style.getPropertyValue("left") === "10px" && popover.style.getPropertyValue("top") === "518px",
    `${popover.style.getPropertyValue("left")} / ${popover.style.getPropertyValue("top")}`
  );
  firstColorBtn.getBoundingClientRect = () => ({
    left: 370,
    right: 470,
    top: 72,
    bottom: 100,
    width: 100,
    height: 28,
    x: 370,
    y: 72,
    toJSON: () => ({})
  });
  fire(win, "resize");
  check(
    "弹层定位在右侧越界时夹紧视口边距",
    popover.style.getPropertyValue("left") === "222px" && popover.style.getPropertyValue("top") === "106px",
    `${popover.style.getPropertyValue("left")} / ${popover.style.getPropertyValue("top")}`
  );

  // 预设色 / 原生取色器 / 可编辑 hex 实时联动与持久化
  const targetSwatch = swatches.find((swatch) => swatch.getAttribute("data-color") === "#c94f8a");
  const savesBeforePreset = saves();
  targetSwatch.click();
  check(
    "点击预设色更新行内色值、预览与 data.json",
    plugin.settings.moodColors["冷静"] === "#c94f8a"
      && moodRow(container, 0).querySelector(".zz-mood-color-hex")?.textContent === "#c94f8a"
      && moodRow(container, 0).querySelector(".zz-mood-color-chip")?.style.getPropertyValue("backgroundColor") === "#c94f8a"
      && hexInput.value === "#c94f8a"
      && nativeInput.value === "#c94f8a"
      && targetSwatch.classList.contains("is-active")
      && previewCard.style.getPropertyValue("--zz-mood-light-dot") === "#c94f8a"
      && popover.classList.contains("is-open")
      && saves() === savesBeforePreset + 1,
    `${plugin.settings.moodColors["冷静"]} / ${saves()}`
  );
  nativeInput.value = "#00ff00";
  fire(nativeInput, "input");
  check(
    "原生取色器变更即时更新并保存",
    plugin.settings.moodColors["冷静"] === "#00ff00"
      && moodRow(container, 0).querySelector(".zz-mood-color-hex")?.textContent === "#00ff00"
      && hexInput.value === "#00ff00"
      && previewCard.style.getPropertyValue("--zz-mood-light-dot") === "#00ff00"
  );

  // #RGB 短写兼容与失焦规范化
  setInputValue(hexInput, "#abc");
  check(
    "hex 输入兼容 #RGB 短写并在保存时归一化为 6 位小写",
    plugin.settings.moodColors["冷静"] === "#aabbcc"
      && hexInput.classList.contains("is-invalid") === false
      && moodRow(container, 0).querySelector(".zz-mood-color-hex")?.textContent === "#abc"
  );
  fire(hexInput, "blur");
  check(
    "hex 失焦时把合法短写规范化为 #rrggbb 并回填显示",
    plugin.settings.moodColors["冷静"] === "#aabbcc"
      && hexInput.value === "#aabbcc"
      && moodRow(container, 0).querySelector(".zz-mood-color-hex")?.textContent === "#aabbcc"
  );

  // 非法 hex 拦截保存并内联/弹层报错，色点与预览沿用上次合法色兜底
  const savesBeforeInvalidHex = saves();
  setInputValue(hexInput, "#e35g");
  check(
    "非法 hex 阻断保存并在弹层、行内、计数处同时提示",
    plugin.settings.moodColors["冷静"] === "#aabbcc"
      && saves() === savesBeforeInvalidHex
      && hexInput.classList.contains("is-invalid")
      && doc.body.querySelector(".zz-color-popover-error")?.classList.contains("is-visible")
      && (doc.body.querySelector(".zz-color-popover-error")?.textContent ?? "").includes("颜色格式无效")
      && moodRow(container, 0).querySelector(".zz-mood-color-btn")?.classList.contains("is-invalid")
      && (moodRow(container, 0).querySelector(".zz-mood-error")?.textContent ?? "").includes("颜色格式无效")
      && container.querySelector(".zz-mood-status-hint")?.textContent === "1 项需要修正"
      && previewCard.style.getPropertyValue("--zz-mood-light-dot") === "#aabbcc"
      && moodRow(container, 0).querySelector(".zz-mood-color-chip")?.style.getPropertyValue("backgroundColor") === "#aabbcc"
  );
  setInputValue(hexInput, "#123456");
  check(
    "修正为合法 hex 后错误清除并恢复保存",
    plugin.settings.moodColors["冷静"] === "#123456"
      && !hexInput.classList.contains("is-invalid")
      && !doc.body.querySelector(".zz-color-popover-error")?.classList.contains("is-visible")
      && !moodRow(container, 0).querySelector(".zz-mood-color-btn")?.classList.contains("is-invalid")
      && container.querySelector(".zz-mood-status-hint")?.textContent === ""
  );
  setInputValue(hexInput, "#123");
  fire(hexInput, "keydown", { key: "Enter" });
  check(
    "弹层 hex 输入按 Enter 确认：规范化并关闭归还焦点",
    plugin.settings.moodColors["冷静"] === "#112233"
      && hexInput.value === "#112233"
      && moodRow(container, 0).querySelector(".zz-mood-color-hex")?.textContent === "#112233"
      && !popover.classList.contains("is-open")
      && doc.activeElement === firstColorBtn
  );

  // 名称校验：空名 / 重名 / 输入不被销毁 / 中文 IME
  const row0Input = moodRow(container, 0).querySelector(".zz-mood-name-input");
  const savesBeforeNameInvalid = saves();
  setInputValue(row0Input, "");
  check(
    "空名称阻断保存并内联/汇总提示",
    moodRow(container, 0).querySelector(".zz-mood-error")?.textContent === "名称不能为空"
      && moodRow(container, 0).querySelector(".zz-mood-error")?.classList.contains("is-visible")
      && row0Input.classList.contains("is-invalid")
      && container.querySelector(".zz-mood-status-hint")?.textContent === "1 项需要修正"
      && plugin.settings.moods[0] === "冷静"
      && saves() === savesBeforeNameInvalid
  );
  fire(row0Input, "blur");
  check(
    "失焦不销毁输入元素且不丢当前输入",
    container.querySelectorAll(".zz-mood-item")[0].contains(row0Input)
      && row0Input.value === ""
      && container.querySelectorAll(".zz-mood-name-input")[0] === row0Input
  );
  setInputValue(row0Input, "警醒");
  check(
    "重名时所有重复行标红提示并阻断保存",
    (moodRow(container, 0).querySelector(".zz-mood-error")?.textContent ?? "").includes("名称「警醒」重复")
      && (moodRow(container, 1).querySelector(".zz-mood-error")?.textContent ?? "").includes("名称「警醒」重复")
      && moodRow(container, 0).querySelector(".zz-mood-name-input")?.classList.contains("is-invalid")
      && moodRow(container, 1).querySelector(".zz-mood-name-input")?.classList.contains("is-invalid")
      && plugin.settings.moods[0] === "冷静"
      && saves() === savesBeforeNameInvalid
  );
  setInputValue(row0Input, "冷静");
  check(
    "修正名称后恢复保存且输入元素保持同一实例",
    plugin.settings.moods[0] === "冷静"
      && container.querySelectorAll(".zz-mood-item")[0].contains(row0Input)
      && container.querySelector(".zz-mood-status-hint")?.textContent === ""
  );

  const row1Input = moodRow(container, 1).querySelector(".zz-mood-name-input");
  const savesBeforeComposition = saves();
  fire(row1Input, "compositionstart");
  setInputValue(row1Input, "pin");
  check(
    "中文 IME 组合输入期间不销毁输入、不触发保存",
    row1Input.value === "pin"
      && container.querySelectorAll(".zz-mood-item")[1].contains(row1Input)
      && saves() === savesBeforeComposition
  );
  fire(row1Input, "compositionend");
  check(
    "IME 组合结束后正常校验并保存",
    container.querySelectorAll(".zz-mood-item")[1].contains(row1Input)
      && plugin.settings.moods[1] === "pin"
      && saves() === savesBeforeComposition + 1
  );
  setInputValue(row1Input, "警醒");

  // 添加 / 删除下限 / 恢复默认
  const rowsBeforeAdd = container.querySelectorAll(".zz-mood-item").length;
  const usedBeforeAdd = new Set([
    ...Object.values(DEFAULT_MOOD_COLORS),
    ...moodItems.map((item) => item.querySelector(".zz-mood-color-hex")?.textContent ?? "")
  ]);
  container.querySelector(".zz-mood-add-btn").click();
  const addedRows = container.querySelectorAll(".zz-mood-item");
  const addedInput = addedRows[addedRows.length - 1].querySelector(".zz-mood-name-input");
  check(
    "添加心情自动分配不重复名称与未占用色并聚焦全选",
    addedRows.length === rowsBeforeAdd + 1
      && addedInput?.value === "新心情"
      && plugin.settings.moods[plugin.settings.moods.length - 1] === "新心情"
      && normalizeHexColor(plugin.settings.moodColors["新心情"]) !== null
      && !usedBeforeAdd.has(plugin.settings.moodColors["新心情"])
      && doc.activeElement === addedInput
      && addedInput.selectionStart === 0
      && addedInput.selectionEnd === addedInput.value.length
  );
  const currentRow0Input = moodRow(container, 0).querySelector(".zz-mood-name-input");
  setInputValue(currentRow0Input, "");
  const rowsBeforeBlockedAdd = container.querySelectorAll(".zz-mood-item").length;
  container.querySelector(".zz-mood-add-btn").click();
  check(
    "存在校验错误时添加被阻断并聚焦首个错误输入",
    container.querySelectorAll(".zz-mood-item").length === rowsBeforeBlockedAdd && doc.activeElement === currentRow0Input
  );
  setInputValue(currentRow0Input, "冷静");

  const rowForDelete = moodRow(container, 1);
  const deletedName = rowForDelete.querySelector(".zz-mood-name-input")?.value;
  rowForDelete.querySelector(".zz-mood-delete-btn")?.click();
  check(
    "删除心情立即持久化",
    container.querySelectorAll(".zz-mood-item").length === rowsBeforeBlockedAdd - 1
      && !plugin.settings.moods.includes(deletedName ?? "")
  );

  let guard = 0;
  while (container.querySelectorAll(".zz-mood-item").length > 1 && guard < 20) {
    guard += 1;
    moodRow(container, 0).querySelector(".zz-mood-delete-btn")?.click();
  }
  check(
    "至少保留 1 项：仅剩 1 项时删除按钮禁用且禁止继续删除",
    container.querySelectorAll(".zz-mood-item").length === 1
      && plugin.settings.moods.length === 1
      && moodRow(container, 0).querySelector(".zz-mood-delete-btn")?.disabled === true
      && moodRow(container, 0).querySelector(".zz-mood-delete-btn")?.title === "至少保留 1 个心情"
      && moodRow(container, 0).querySelector(".zz-mood-delete-btn")?.getAttribute("aria-label") === "至少保留 1 个心情"
  );
  const soleRowBefore = container.querySelectorAll(".zz-mood-item").length;
  moodRow(container, 0).querySelector(".zz-mood-delete-btn")?.click();
  check("最后一项点击删除无效", container.querySelectorAll(".zz-mood-item").length === soleRowBefore);

  moodRow(container, 0).querySelector(".zz-mood-color-btn")?.click();
  const resetBtn = container.querySelector(".zz-mood-reset-btn");
  resetBtn.click();
  check(
    "恢复默认恢复默认 5 项与 5 色、关闭弹层、清空报错并短暂提示",
    container.querySelectorAll(".zz-mood-item").length === 5
      && plugin.settings.moods.join(",") === DEFAULT_MOOD_NAMES.join(",")
      && DEFAULT_MOOD_NAMES.every((name) => plugin.settings.moodColors[name] === DEFAULT_MOOD_COLORS[name])
      && container.querySelectorAll(".zz-mood-error.is-visible").length === 0
      && container.querySelector(".zz-mood-status-hint")?.textContent === "已恢复默认心情"
      && container.querySelector(".zz-mood-status-hint")?.classList.contains("is-success")
      && !doc.body.querySelector(".zz-color-popover")?.classList.contains("is-open")
  );
  tab.hide();
}

console.log("GitHub 加星支持区：位置 / 文案 / 外链安全 / 主题样式");
{
  const { tab, container, win, saves } = setup();
  const starSection = container.querySelector(".zz-github-star");
  const lastChild = container.children[container.children.length - 1];
  check(
    "在所有设置分区之后渲染 GitHub 加星区（设置页底部）",
    Boolean(starSection)
      && lastChild === starSection
      && Boolean(starSection?.querySelector(".zz-github-star-card"))
      && starSection?.querySelector(".zz-github-star-text")?.textContent
        === "如果 Glean 对你有帮助，欢迎到 GitHub 给项目加星。"
      && starSection?.querySelector(".zz-github-star-repo")?.textContent === "phoenine/obsidian-glean",
    container.children.map((child) => child.className).join(" | ")
  );
  const githubLink = starSection?.querySelector(".zz-github-star-button");
  check(
    "加星链接带 GitHub 图标与中文文案，指向固定仓库地址并安全打开新窗口",
    githubLink?.tagName.toLowerCase() === "a"
      && githubLink?.getAttribute("href") === "https://github.com/phoenine/obsidian-glean"
      && githubLink?.getAttribute("target") === "_blank"
      && githubLink?.getAttribute("rel") === "noopener noreferrer"
      && githubLink?.getAttribute("aria-label") === "在 GitHub 上加星（打开 Glean 项目仓库）"
      && githubLink?.getAttribute("title") === "在 GitHub 上加星（打开 Glean 项目仓库）"
      && githubLink?.querySelector(".zz-github-star-button-label")?.textContent === "在 GitHub 上加星"
      && Boolean(githubLink?.querySelector(".zz-github-star-button-icon .zz-github-mark"))
      && Boolean(starSection?.querySelector(".zz-github-star-mark .zz-github-mark")),
    `${githubLink?.getAttribute("href")} / ${githubLink?.getAttribute("rel")}`
  );
  const githubSvg = starSection?.querySelector(".zz-github-star-mark .zz-github-mark");
  check(
    "GitHub 图标使用跟随主题色的内联 SVG，无外链图片",
    githubSvg?.tagName.toLowerCase() === "svg"
      && githubSvg?.getAttribute("viewBox") === "0 0 16 16"
      && githubSvg?.getAttribute("fill") === "currentColor"
      && githubSvg?.getAttribute("aria-hidden") === "true"
      && Boolean(githubSvg?.querySelector("path"))
      && !container.querySelector("img")
      && !container.querySelector("link")
  );
  const collectElements = (element: ReturnType<typeof getMockElement>): ReturnType<typeof getMockElement>[] => [
    element,
    ...element.children.flatMap((child) => collectElements(child))
  ];
  const starElements = starSection ? collectElements(starSection) : [];
  check(
    "加星区渲染节点不使用内联 style 属性",
    starElements.length > 0 && starElements.every((element) => element.getAttribute("style") === null)
  );
  const settingsSource = await readFile("src/settings.ts", "utf8");
  const sectionStart = settingsSource.indexOf("private renderGithubStarSection");
  const sectionEnd = settingsSource.indexOf("private createMoodId", sectionStart);
  const sectionSource = settingsSource.slice(sectionStart, sectionEnd);
  check(
    "设置页源码：加星区不写静态 inline style、不创建 style/link、不引入动态 require/electron",
    sectionStart >= 0
      && sectionEnd > sectionStart
      && !/\.style\b/.test(sectionSource)
      && !/\bstyle\s*:/.test(sectionSource)
      && !/createEl\(\s*["'](?:style|link)["']/.test(sectionSource)
      && !/createSvg\(\s*["'](?:style|link)["']/.test(sectionSource)
      && !/\brequire\s*\(/.test(sectionSource)
      && !/["']electron["']/.test(sectionSource)
  );
  const cssSource = await readFile("styles.css", "utf8");
  check(
    "styles.css 为加星区提供主题变量、hover 与 focus-visible 样式",
    cssSource.includes(".zhaizhai-settings .zz-github-star {")
      && cssSource.includes(".zhaizhai-settings .zz-github-star-card {")
      && cssSource.includes(".zhaizhai-settings .zz-github-star-button:hover {")
      && cssSource.includes(".zhaizhai-settings .zz-github-star-button:focus-visible {")
      && cssSource.includes("var(--background-secondary)")
      && cssSource.includes("var(--interactive-normal)")
  );

  const openedLinks: Array<{ url: string; target?: string; features?: string }> = [];
  const openWin = win as unknown as { open?: (url: string, target?: string, features?: string) => unknown };
  const originalOpen = openWin.open;
  openWin.open = (url, target, features) => {
    openedLinks.push({ url, target, features });
    return null;
  };
  check("页面加载时不自动打开 GitHub 外链", openedLinks.length === 0 && saves() === 0);
  const clickEvent = new MockEvent("click", { bubbles: true, cancelable: true });
  githubLink?.dispatchEvent(clickEvent);
  check(
    "点击加星链接拦截默认导航并通过 window.open 在默认浏览器打开固定仓库地址",
    clickEvent.defaultPrevented === true
      && openedLinks.length === 1
      && openedLinks[0].url === "https://github.com/phoenine/obsidian-glean"
      && openedLinks[0].target === "_blank"
      && (openedLinks[0].features ?? "").includes("noopener")
      && (openedLinks[0].features ?? "").includes("noreferrer")
      && saves() === 0
  );

  const languageSelect = container.querySelector(".zz-language-select");
  if (languageSelect) {
    languageSelect.value = "en";
    fire(languageSelect, "change");
    await flushMicrotasks();
  }
  check(
    "切到英文后加星区文案即时更新为英文且链接地址不变",
    container.querySelector(".zz-github-star-text")?.textContent
      === "If Glean has been helpful to you, consider starring the project on GitHub."
      && container.querySelector(".zz-github-star-button-label")?.textContent === "Star on GitHub"
      && container.querySelector(".zz-github-star-button")?.getAttribute("aria-label")
        === "Star Glean on GitHub (opens the project repository)"
      && container.querySelector(".zz-github-star-button")?.getAttribute("href")
        === "https://github.com/phoenine/obsidian-glean"
  );
  const languageSelectZh = container.querySelector(".zz-language-select");
  if (languageSelectZh) {
    languageSelectZh.value = "zh";
    fire(languageSelectZh, "change");
    await flushMicrotasks();
  }
  check(
    "切回中文后加星区文案恢复中文",
    container.querySelector(".zz-github-star-text")?.textContent
      === "如果 Glean 对你有帮助，欢迎到 GitHub 给项目加星。"
      && container.querySelector(".zz-github-star-button-label")?.textContent === "在 GitHub 上加星"
  );
  if (originalOpen) openWin.open = originalOpen;
  else delete openWin.open;
  tab.hide();
}

console.log("hide / display 清理与幂等");
{
  const { tab, container, doc, win } = setup();
  const isPopoverOpenCount = (): number => doc.body.querySelectorAll(".zz-color-popover").length;
  check(
    "display 后注册全局监听并创建唯一弹层 DOM",
    doc.listenerCount("click") === 1
      && doc.listenerCount("keydown") === 1
      && win.listenerCount("resize") === 1
      && win.listenerCount("scroll") === 1
      && isPopoverOpenCount() === 1
  );
  container.querySelector(".zz-mood-color-btn").click();
  check("弹层可正常打开", doc.body.querySelector(".zz-color-popover")?.classList.contains("is-open") === true);
  tab.hide();
  check(
    "hide 移除 document/window 监听并销毁弹层 DOM",
    doc.listenerCount("click") === 0
      && doc.listenerCount("keydown") === 0
      && win.listenerCount("resize") === 0
      && win.listenerCount("scroll") === 0
      && isPopoverOpenCount() === 0
  );
  let secondHideThrew = false;
  try {
    tab.hide();
  } catch {
    secondHideThrew = true;
  }
  check(
    "hide 幂等：重复调用不抛错且状态保持干净",
    !secondHideThrew
      && doc.listenerCount("click") === 0
      && win.listenerCount("scroll") === 0
      && isPopoverOpenCount() === 0
  );

  tab.display();
  check(
    "重新 display 正常重建并仅保留一份监听与一个弹层",
    doc.listenerCount("click") === 1
      && win.listenerCount("scroll") === 1
      && isPopoverOpenCount() === 1
      && container.querySelectorAll(".zz-settings-heading").length === 4
      && container.querySelectorAll(".zz-mood-item").length === 5
  );
  tab.display();
  check(
    "display 开头防御清理：重复 display 不叠加监听/弹层/内容",
    doc.listenerCount("click") === 1
      && doc.listenerCount("keydown") === 1
      && win.listenerCount("resize") === 1
      && win.listenerCount("scroll") === 1
      && isPopoverOpenCount() === 1
      && container.querySelectorAll(".zz-settings-heading").length === 4
      && container.querySelectorAll(".zz-mood-item").length === 5
  );
  tab.hide();
  check(
    "最终 hide 后清理干净",
    doc.listenerCount("click") === 0 && win.listenerCount("scroll") === 0 && isPopoverOpenCount() === 0
  );
}

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} settings-page test(s) failed`);
  process.exit(1);
}
console.log("all settings-page tests passed");
