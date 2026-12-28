import { App, Notice, PluginSettingTab, Setting, normalizePath } from "obsidian";
import type ZhaiZhaiPlugin from "./main";
import { BOOK_STATUS_OPTIONS, DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "./constants";
import type { AiModelConfig, AiRuntime, ZhaiZhaiSettings } from "./types";
import { normalizeFolderSetting, validateFolderPath } from "./utils/folder-path";

const RUNTIME_DEFAULT_BASE_URL: Record<AiRuntime, string> = {
  "openai-compatible": "https://api.openai.com/v1",
  "ollama": "http://localhost:11434/v1",
  "lm-studio": "http://localhost:1234/v1",
  "disabled": ""
};

const DEFAULT_AI_CONFIG: AiModelConfig = {
  runtime: "openai-compatible",
  apiBaseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini"
};

export const DEFAULT_SETTINGS: ZhaiZhaiSettings = {
  booksFolder: DEFAULT_BOOKS_FOLDER,
  excerptsFolder: DEFAULT_EXCERPTS_FOLDER,
  moods: ["冷静", "警醒", "成长", "认知", "治愈"],
  defaultStatus: "在读",
  includeThinkingCallouts: true,
  includeDataviewSection: true,
  wrapNameInBookBrackets: true,
  homeFile: "Database/藏书阁.base",
  aiModel: { ...DEFAULT_AI_CONFIG }
};

/** 把未知的已保存设置归一化为完整设置对象。 */
export function normalizeSettings(saved: unknown): ZhaiZhaiSettings {
  const raw = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  return {
    booksFolder: normalizeFolder(raw.booksFolder, DEFAULT_SETTINGS.booksFolder),
    excerptsFolder: normalizeFolder(raw.excerptsFolder, DEFAULT_SETTINGS.excerptsFolder),
    moods: normalizeStringList(raw.moods, DEFAULT_SETTINGS.moods),
    defaultStatus: normalizeStatus(raw.defaultStatus),
    includeThinkingCallouts: typeof raw.includeThinkingCallouts === "boolean" ? raw.includeThinkingCallouts : DEFAULT_SETTINGS.includeThinkingCallouts,
    includeDataviewSection: typeof raw.includeDataviewSection === "boolean" ? raw.includeDataviewSection : DEFAULT_SETTINGS.includeDataviewSection,
    wrapNameInBookBrackets: typeof raw.wrapNameInBookBrackets === "boolean" ? raw.wrapNameInBookBrackets : DEFAULT_SETTINGS.wrapNameInBookBrackets,
    homeFile: normalizePathValue(raw.homeFile, DEFAULT_SETTINGS.homeFile),
    aiModel: normalizeAiConfig(raw.aiModel)
  };
}

function normalizeAiConfig(value: unknown): AiModelConfig {
  const fallback = DEFAULT_AI_CONFIG;
  if (!value || typeof value !== "object") return { ...fallback };
  const c = value as Partial<AiModelConfig>;
  return {
    runtime: normalizeRuntime(c.runtime) ?? fallback.runtime,
    apiBaseUrl: typeof c.apiBaseUrl === "string" && c.apiBaseUrl.trim() ? c.apiBaseUrl.trim() : fallback.apiBaseUrl,
    apiKey: typeof c.apiKey === "string" ? c.apiKey : "",
    model: typeof c.model === "string" && c.model.trim() ? c.model.trim() : fallback.model
  };
}

function normalizeRuntime(value: unknown): AiRuntime | null {
  if (value === "openai-compatible" || value === "ollama" || value === "lm-studio" || value === "disabled") {
    return value;
  }
  return null;
}

function normalizePathValue(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  return value.trim();
}

function normalizeFolder(value: unknown, fallback: string): string {
  return normalizePath(normalizeFolderSetting(value, fallback)).replace(/^\/+|\/+$/g, "");
}

function normalizeStringList(value: unknown, fallback: string[]): string[] {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter(Boolean);
    if (items.length > 0) return items;
    return fallback;
  }
  if (typeof value === "string" && value.trim()) {
    return value.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
  }
  return fallback;
}

function normalizeStatus(value: unknown): string {
  if (typeof value === "string" && value.trim() && BOOK_STATUS_OPTIONS.includes(value.trim())) {
    return value.trim();
  }
  return DEFAULT_SETTINGS.defaultStatus;
}

export class ZhaiZhaiSettingTab extends PluginSettingTab {
  plugin: ZhaiZhaiPlugin;

  constructor(app: App, plugin: ZhaiZhaiPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("zhaizhai-settings");
    containerEl.createEl("h2", { text: "拾墨 Glean 设置" });
    containerEl.createDiv({
      text: "配置书籍与摘抄的保存方式，以及思考卡片使用的 AI 服务。",
      cls: "zz-settings-intro"
    });

    const storageSection = settingsSection(containerEl, "保存与书籍", "设置文件位置和新书默认行为");

    new Setting(storageSection)
      .setName("书籍目录")
      .setDesc("新建书籍笔记的存放目录（相对 Vault 根目录，不能为空或绝对路径），格式与 KnowledgeOS 的 Books/ 一致。")
      .addText((text) => {
        text
          .setPlaceholder("Books")
          .setValue(this.plugin.settings.booksFolder)
          .onChange(async (value) => {
            const result = validateFolderPath(value);
            if (!result.ok) {
              new Notice(`书籍目录无效：${result.error}`);
              return;
            }
            this.plugin.settings.booksFolder = result.value;
            await this.plugin.saveSettings();
          });
        text.inputEl.addEventListener("blur", () => {
          if (text.inputEl.value.trim() !== this.plugin.settings.booksFolder) {
            text.setValue(this.plugin.settings.booksFolder);
          }
        });
      });

    new Setting(storageSection)
      .setName("摘抄目录")
      .setDesc("摘抄卡片的存放目录（相对 Vault 根目录，不能为空或绝对路径），格式与 KnowledgeOS 的 读书卡片/ 一致。")
      .addText((text) => {
        text
          .setPlaceholder("读书卡片")
          .setValue(this.plugin.settings.excerptsFolder)
          .onChange(async (value) => {
            const result = validateFolderPath(value);
            if (!result.ok) {
              new Notice(`摘抄目录无效：${result.error}`);
              return;
            }
            this.plugin.settings.excerptsFolder = result.value;
            await this.plugin.saveSettings();
          });
        text.inputEl.addEventListener("blur", () => {
          if (text.inputEl.value.trim() !== this.plugin.settings.excerptsFolder) {
            text.setValue(this.plugin.settings.excerptsFolder);
          }
        });
      });

    new Setting(storageSection)
      .setName("拾墨主页文件（兼容保留）")
      .setDesc("保留旧配置项以兼容既有设置；一期改为中间主工作区站内导航，返回书架不再跳转笔记。")
      .addText((text) =>
        text
          .setPlaceholder("Database/藏书阁.base")
          .setValue(this.plugin.settings.homeFile)
          .onChange(async (value) => {
            this.plugin.settings.homeFile = value.trim() || DEFAULT_SETTINGS.homeFile;
            await this.plugin.saveSettings();
          })
      );

    new Setting(storageSection)
      .setName("新书正文写入读书卡片渲染块")
      .setDesc("新书笔记正文自动写入 dataviewjs 渲染块（依赖 Dataview 插件），用于在书籍页展示该书摘抄卡片。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeDataviewSection)
          .onChange(async (value) => {
            this.plugin.settings.includeDataviewSection = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(storageSection)
      .setName("书名自动包裹《》")
      .setDesc("新建书籍时若书名未带书名号，自动加上《》。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.wrapNameInBookBrackets)
          .onChange(async (value) => {
            this.plugin.settings.wrapNameInBookBrackets = value;
            await this.plugin.saveSettings();
          })
      );

    const excerptSection = settingsSection(containerEl, "摘抄录入", "设置新摘抄的默认内容与选项");

    new Setting(excerptSection)
      .setName("摘抄正文写入思考卡片")
      .setDesc("摘抄笔记正文写入 Topic / Initial Understanding 等 6 个 callout 骨架，与 Template/Flashcard.md 一致。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeThinkingCallouts)
          .onChange(async (value) => {
            this.plugin.settings.includeThinkingCallouts = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(excerptSection)
      .setName("心情选项")
      .setDesc("摘抄表单中「心情」下拉框的选项，用逗号分隔。")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.moods.join(","))
          .setValue(this.plugin.settings.moods.join(","))
          .onChange(async (value) => {
            const items = value.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
            this.plugin.settings.moods = items.length > 0 ? items : DEFAULT_SETTINGS.moods;
            await this.plugin.saveSettings();
          })
      );

    new Setting(excerptSection)
      .setName("默认状态")
      .setDesc("新建书籍时的默认阅读状态。")
      .addDropdown((dropdown) => {
        for (const option of BOOK_STATUS_OPTIONS) {
          dropdown.addOption(option, option);
        }
        dropdown.setValue(this.plugin.settings.defaultStatus);
        dropdown.onChange(async (value) => {
          this.plugin.settings.defaultStatus = value;
          await this.plugin.saveSettings();
        });
      });

    const aiSection = settingsSection(containerEl, "AI 教练", "配置推荐类比与思考点评服务");

    new Setting(aiSection)
      .setName("运行环境")
      .setDesc("思考卡片的「推荐类比 / 点评」使用的 AI 服务。选「关闭」则不启用 AI 功能。")
      .addDropdown((dropdown) => {
        dropdown.addOption("openai-compatible", "OpenAI 兼容");
        dropdown.addOption("ollama", "Ollama（本地）");
        dropdown.addOption("lm-studio", "LM Studio（本地）");
        dropdown.addOption("disabled", "关闭");
        dropdown.setValue(this.plugin.settings.aiModel.runtime);
        dropdown.onChange(async (value) => {
          this.plugin.settings.aiModel.runtime = value as AiRuntime;
          if (value !== "disabled") {
            this.plugin.settings.aiModel.apiBaseUrl = RUNTIME_DEFAULT_BASE_URL[value as AiRuntime];
          }
          await this.plugin.saveSettings();
        });
      });

    new Setting(aiSection)
      .setName("Base URL")
      .setDesc("OpenAI 兼容的 API 地址（Ollama 默认 http://localhost:11434/v1）。")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_AI_CONFIG.apiBaseUrl)
          .setValue(this.plugin.settings.aiModel.apiBaseUrl)
          .onChange(async (value) => {
            this.plugin.settings.aiModel.apiBaseUrl = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(aiSection)
      .setName("API Key")
      .setDesc("云服务需要；本地 Ollama / LM Studio 可留空。")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("sk-…")
          .setValue(this.plugin.settings.aiModel.apiKey)
          .onChange(async (value) => {
            this.plugin.settings.aiModel.apiKey = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(aiSection)
      .setName("模型")
      .setDesc("模型 ID，如 gpt-4o-mini、deepseek-chat、qwen2.5 等。")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_AI_CONFIG.model)
          .setValue(this.plugin.settings.aiModel.model)
          .onChange(async (value) => {
            this.plugin.settings.aiModel.model = value.trim();
            await this.plugin.saveSettings();
          })
      );

    const importSection = settingsSection(
      containerEl,
      "高亮导入与账本",
      "Kindle My Clippings.txt、Apple Books（macOS EPUB）与 TauriView 本地书库导入"
    );
    const importSummary = this.plugin.imports.summary();
    const importDesc = importSummary.loadError
      ? `导入账本不可用：${importSummary.loadError}`
      : `支持 Kindle、Apple Books（EPUB）与 TauriView 本地书库导入，并支持跨源同书映射与批注合并确认；账本保存在插件目录 import-state.json（不写入 Vault 笔记、不塞入 data.json）。当前：已导入 ${importSummary.totalActive} 条 · 已关联 ${importSummary.mappingCount} 本 · 已忽略 ${importSummary.ignoredCount} 条。`;
    new Setting(importSection)
      .setName("导入向导与账本")
      .setDesc(importDesc)
      .addButton((button) =>
        button.setButtonText("管理忽略记录").onClick(() => {
          void this.plugin.openImportView("ledger");
        })
      )
      .addButton((button) =>
        button
          .setButtonText("打开导入向导")
          .setCta()
          .onClick(() => {
            void this.plugin.openImportView("wizard");
          })
      );
  }
}

function settingsSection(parent: HTMLElement, title: string, description: string): HTMLElement {
  const section = parent.createDiv({ cls: "zz-settings-section" });
  const header = section.createDiv({ cls: "zz-settings-section-header" });
  header.createDiv({ text: title, cls: "zz-settings-section-title" });
  header.createDiv({ text: description, cls: "zz-settings-section-desc" });
  return section;
}
