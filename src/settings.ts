import { App, Notice, PluginSettingTab, Setting, normalizePath } from "obsidian";
import type ZhaiZhaiPlugin from "./main";
import { BOOK_STATUS_OPTIONS, DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "./constants";
import type { AiModelConfig, AiRuntime, ZhaiZhaiSettings } from "./types";
import { normalizeFolderSetting, validateFolderPath } from "./utils/folder-path";
import {
  DEFAULT_MOOD_COLORS,
  DEFAULT_MOOD_NAMES,
  MOOD_COLOR_SWATCHES,
  buildMoodColorsRecord,
  defaultMoodOptions,
  getMoodPalettePair,
  getMoodPalettePairForColor,
  moodOptionsFromSettings,
  moodPaletteStyleVars,
  normalizeHexColor,
  resolveMoodColors,
  suggestMoodColor,
  suggestMoodName,
  validateMoodRows,
  type MoodPalettePair
} from "./utils/mood-colors";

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
  moods: [...DEFAULT_MOOD_NAMES],
  moodColors: { ...DEFAULT_MOOD_COLORS },
  defaultStatus: "在读",
  includeThinkingCallouts: true,
  includeDataviewSection: true,
  wrapNameInBookBrackets: true,
  /** 历史兼容隐藏字段：设置页不再展示；缺键/空值仍回退基线默认值以兼容旧 data.json。 */
  homeFile: "Database/藏书阁.base",
  aiModel: { ...DEFAULT_AI_CONFIG }
};

/** 把未知的已保存设置归一化为完整设置对象。 */
export function normalizeSettings(saved: unknown): ZhaiZhaiSettings {
  const raw = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  const moodConfig = normalizeMoodSettings(raw);
  return {
    booksFolder: normalizeFolder(raw.booksFolder, DEFAULT_SETTINGS.booksFolder),
    excerptsFolder: normalizeFolder(raw.excerptsFolder, DEFAULT_SETTINGS.excerptsFolder),
    moods: moodConfig.moods,
    moodColors: moodConfig.moodColors,
    defaultStatus: normalizeStatus(raw.defaultStatus),
    includeThinkingCallouts: typeof raw.includeThinkingCallouts === "boolean" ? raw.includeThinkingCallouts : DEFAULT_SETTINGS.includeThinkingCallouts,
    includeDataviewSection: typeof raw.includeDataviewSection === "boolean" ? raw.includeDataviewSection : DEFAULT_SETTINGS.includeDataviewSection,
    wrapNameInBookBrackets: typeof raw.wrapNameInBookBrackets === "boolean" ? raw.wrapNameInBookBrackets : DEFAULT_SETTINGS.wrapNameInBookBrackets,
    homeFile: normalizePathValue(raw.homeFile, DEFAULT_SETTINGS.homeFile),
    aiModel: normalizeAiConfig(raw.aiModel)
  };
}

/**
 * 归一化心情配置：
 * - 兼容旧 `moods: string[]`（或逗号字符串），按默认色表映射默认 5 色，未知名称给确定性自动色；
 * - 兼容新 `moods: string[]` + `moodColors: Record<string, string>`（也容忍 `{ name, color }[]` 结构）；
 * - 忽略非法颜色，停用/空列表回退默认 5 项；返回可读的 `moods` + `moodColors`。
 */
function normalizeMoodSettings(raw: Record<string, unknown>): { moods: string[]; moodColors: Record<string, string> } {
  const rawColors: Record<string, unknown> = Object.create(null);
  if (raw.moodColors && typeof raw.moodColors === "object" && !Array.isArray(raw.moodColors)) {
    for (const [key, value] of Object.entries(raw.moodColors as Record<string, unknown>)) {
      const name = key.trim();
      if (name) rawColors[name] = value;
    }
  }
  const names: string[] = [];
  const seen = new Set<string>();
  const addName = (value: unknown, inlineColor?: unknown): void => {
    const name = typeof value === "string" ? value.trim() : "";
    if (!name || seen.has(name)) return;
    seen.add(name);
    names.push(name);
    if (inlineColor !== undefined && !Object.prototype.hasOwnProperty.call(rawColors, name)) {
      rawColors[name] = inlineColor;
    }
  };
  if (Array.isArray(raw.moods)) {
    for (const item of raw.moods) {
      if (typeof item === "string") {
        addName(item);
      } else if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        addName(record.name ?? record.mood, record.color);
      } else if (item !== null && item !== undefined) {
        addName(String(item));
      }
    }
  } else if (typeof raw.moods === "string") {
    for (const item of raw.moods.split(/[,，]/)) addName(item);
  }
  const finalNames = names.length > 0 ? names : [...DEFAULT_MOOD_NAMES];
  const explicitColors: Record<string, string> = Object.create(null);
  for (const name of finalNames) {
    if (!Object.prototype.hasOwnProperty.call(rawColors, name)) continue;
    const normalized = normalizeHexColor(rawColors[name]);
    if (normalized) explicitColors[name] = normalized;
  }
  const resolved = resolveMoodColors(finalNames, explicitColors);
  return {
    moods: finalNames,
    moodColors: Object.fromEntries(finalNames.map((name) => [name, resolved[name]]))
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

function normalizeStatus(value: unknown): string {
  if (typeof value === "string" && value.trim() && BOOK_STATUS_OPTIONS.includes(value.trim())) {
    return value.trim();
  }
  return DEFAULT_SETTINGS.defaultStatus;
}

interface MoodEditorRow {
  name: string;
  color: string;
}

interface MoodEditorRowRefs {
  inputEl: HTMLInputElement;
  colorInputEl: HTMLInputElement;
  hexEl: HTMLElement;
  previewEl: HTMLElement;
  previewNameEl: HTMLElement;
  errorEl: HTMLElement;
  swatchEls: HTMLElement[];
}

function applyMoodPaletteVars(element: HTMLElement, palette: MoodPalettePair): void {
  const vars = moodPaletteStyleVars(palette);
  for (const [key, value] of Object.entries(vars)) {
    element.style.setProperty(key, value);
  }
}

export class ZhaiZhaiSettingTab extends PluginSettingTab {
  plugin: ZhaiZhaiPlugin;
  private moodRows: MoodEditorRow[] = [];
  private moodViewRefs: MoodEditorRowRefs[] = [];
  private moodEditorEl: HTMLElement | null = null;
  private moodGeneralErrorEl: HTMLElement | null = null;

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

    this.renderMoodSettings(excerptSection);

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
  }

  private renderMoodSettings(parent: HTMLElement): void {
    const setting = new Setting(parent)
      .setName("心情选项")
      .setDesc("管理摘抄表单「心情」下拉选项及配色。修改即时保存到插件设置（data.json），不会写入摘抄笔记或改动 KnowledgeOS schema。");
    setting.settingEl.addClass("zz-mood-settings-item");
    this.moodRows = moodOptionsFromSettings(this.plugin.settings.moods, this.plugin.settings.moodColors)
      .map((option) => ({ name: option.name, color: option.color }));
    this.moodEditorEl = parent.createDiv({ cls: "zz-mood-settings" });
    this.renderMoodEditor();
  }

  private renderMoodEditor(focusIndex?: number): void {
    const container = this.moodEditorEl;
    if (!container) return;
    container.empty();
    this.moodViewRefs = [];
    const list = container.createDiv({ cls: "zz-mood-settings-list" });
    this.moodRows.forEach((row, index) => this.renderMoodRow(list, row, index));
    const generalError = container.createDiv({ cls: "zz-mood-settings-general-error", attr: { role: "alert" } });
    this.moodGeneralErrorEl = generalError;
    const actions = container.createDiv({ cls: "zz-mood-settings-actions" });
    const addBtn = actions.createEl("button", {
      cls: "zz-mood-settings-btn",
      text: "添加心情",
      attr: { type: "button" }
    });
    addBtn.addEventListener("click", () => {
      void this.addMoodRow();
    });
    const resetBtn = actions.createEl("button", {
      cls: "zz-mood-settings-btn is-secondary",
      text: "重置默认",
      attr: { type: "button" }
    });
    resetBtn.addEventListener("click", () => {
      void this.resetMoodRows();
    });
    actions.createSpan({
      cls: "zz-mood-settings-tip",
      text: "颜色仅保存在插件 data.json；浅色 / 深色主题自动适配。"
    });
    this.applyMoodValidation(validateMoodRows(this.moodRows));
    if (focusIndex !== undefined) {
      const ref = this.moodViewRefs[focusIndex];
      if (ref) {
        ref.inputEl.focus();
        ref.inputEl.select();
      }
    }
  }

  private renderMoodRow(list: HTMLElement, row: MoodEditorRow, index: number): void {
    const root = list.createDiv({ cls: "zz-mood-settings-row" });
    const main = root.createDiv({ cls: "zz-mood-settings-main" });

    const preview = main.createSpan({ cls: "zz-mood-settings-preview zz-mood-themed" });
    preview.createSpan({ cls: "zz-mood-dot", attr: { "aria-hidden": "true" } });
    const previewName = preview.createSpan({ cls: "zz-mood-settings-preview-name" });

    const nameInput = main.createEl("input", {
      cls: "zz-mood-settings-name",
      attr: { type: "text", placeholder: "心情名称", "aria-label": `心情名称 ${index + 1}` }
    });
    nameInput.value = row.name;

    const colorWrap = main.createDiv({ cls: "zz-mood-settings-color" });
    const colorInput = colorWrap.createEl("input", {
      cls: "zz-mood-settings-color-input",
      attr: { type: "color", "aria-label": `心情颜色 ${index + 1}`, title: "选择颜色" }
    });
    const initialColor = normalizeHexColor(row.color) ?? "#3e84e6";
    colorInput.value = initialColor;
    const hexEl = colorWrap.createSpan({ cls: "zz-mood-settings-hex" });

    const deleteBtn = main.createEl("button", {
      cls: "zz-mood-settings-delete",
      text: "删除",
      attr: { type: "button" }
    });
    const deleteLabel = `删除心情「${row.name.trim() || "未命名"}」`;
    deleteBtn.disabled = this.moodRows.length <= 1;
    deleteBtn.title = deleteBtn.disabled ? "至少保留一个心情" : deleteLabel;
    deleteBtn.setAttribute("aria-label", deleteBtn.title);

    const swatchesWrap = root.createDiv({
      cls: "zz-mood-settings-swatches",
      attr: { role: "group", "aria-label": `预设颜色 ${index + 1}` }
    });
    const swatchEls: HTMLElement[] = [];
    for (const swatchColor of MOOD_COLOR_SWATCHES) {
      const swatch = swatchesWrap.createEl("button", {
        cls: "zz-mood-swatch",
        attr: {
          type: "button",
          title: `使用颜色 ${swatchColor}`,
          "aria-label": `使用颜色 ${swatchColor}`,
          "data-color": swatchColor
        }
      });
      swatch.style.setProperty("--zz-swatch-color", swatchColor);
      swatchEls.push(swatch);
    }
    const errorEl = root.createDiv({ cls: "zz-mood-settings-error", attr: { role: "alert" } });

    const refs: MoodEditorRowRefs = {
      inputEl: nameInput,
      colorInputEl: colorInput,
      hexEl,
      previewEl: preview,
      previewNameEl: previewName,
      errorEl,
      swatchEls
    };
    this.moodViewRefs[index] = refs;

    this.updateMoodRowVisual(refs, row);

    nameInput.addEventListener("input", () => {
      row.name = nameInput.value;
      this.updateMoodRowVisual(refs, row);
      this.applyMoodValidation(validateMoodRows(this.moodRows));
      void this.commitMoodEditor();
    });
    colorInput.addEventListener("input", () => {
      const normalized = normalizeHexColor(colorInput.value);
      if (!normalized) return;
      row.color = normalized;
      this.updateMoodRowVisual(refs, row);
      this.applyMoodValidation(validateMoodRows(this.moodRows));
    });
    colorInput.addEventListener("change", () => {
      const normalized = normalizeHexColor(colorInput.value);
      if (!normalized) return;
      row.color = normalized;
      colorInput.value = normalized;
      this.updateMoodRowVisual(refs, row);
      void this.commitMoodEditor();
    });
    for (const swatch of swatchEls) {
      swatch.addEventListener("click", () => {
        const swatchColor = normalizeHexColor(swatch.getAttribute("data-color"));
        if (!swatchColor) return;
        row.color = swatchColor;
        refs.colorInputEl.value = swatchColor;
        this.updateMoodRowVisual(refs, row);
        void this.commitMoodEditor();
      });
    }
    deleteBtn.addEventListener("click", () => {
      if (this.moodRows.length <= 1) return;
      this.moodRows.splice(index, 1);
      this.renderMoodEditor();
      void this.commitMoodEditor();
    });
  }

  private updateMoodRowVisual(refs: MoodEditorRowRefs, row: MoodEditorRow): void {
    const normalized = normalizeHexColor(row.color);
    const displayColor = normalized ?? "#3e84e6";
    const palette = normalized
      ? getMoodPalettePair(row.name, normalized)
      : getMoodPalettePairForColor(displayColor);
    applyMoodPaletteVars(refs.previewEl, palette);
    refs.previewNameEl.textContent = row.name.trim() || "未命名心情";
    refs.hexEl.textContent = displayColor;
    refs.colorInputEl.value = displayColor;
    for (const swatch of refs.swatchEls) {
      swatch.classList.toggle("is-active", swatch.getAttribute("data-color") === displayColor);
    }
  }

  private applyMoodValidation(validation: ReturnType<typeof validateMoodRows>): void {
    for (let index = 0; index < this.moodViewRefs.length; index += 1) {
      const ref = this.moodViewRefs[index];
      const error = validation.rowErrors[index] ?? "";
      ref.errorEl.textContent = error;
      ref.errorEl.classList.toggle("is-visible", Boolean(error));
      const nameInvalid = Boolean(error) && error.includes("名称");
      const colorInvalid = Boolean(error) && error.includes("颜色");
      ref.inputEl.classList.toggle("is-invalid", nameInvalid);
      ref.colorInputEl.classList.toggle("is-invalid", colorInvalid);
      ref.inputEl.setAttribute("aria-invalid", nameInvalid ? "true" : "false");
      ref.colorInputEl.setAttribute("aria-invalid", colorInvalid ? "true" : "false");
    }
    if (this.moodGeneralErrorEl) {
      this.moodGeneralErrorEl.textContent = validation.generalError ?? "";
      this.moodGeneralErrorEl.classList.toggle("is-visible", Boolean(validation.generalError));
    }
  }

  private async commitMoodEditor(): Promise<void> {
    const validation = validateMoodRows(this.moodRows);
    this.applyMoodValidation(validation);
    if (!validation.ok) return;
    this.plugin.settings.moods = validation.options.map((option) => option.name);
    this.plugin.settings.moodColors = buildMoodColorsRecord(validation.options);
    await this.plugin.saveSettings();
  }

  private async addMoodRow(): Promise<void> {
    const validation = validateMoodRows(this.moodRows);
    if (!validation.ok) {
      this.applyMoodValidation(validation);
      const firstErrorIndex = validation.rowErrors.findIndex(Boolean);
      if (firstErrorIndex >= 0) this.moodViewRefs[firstErrorIndex]?.inputEl.focus();
      return;
    }
    const name = suggestMoodName(this.moodRows.map((row) => row.name));
    const usedColors = [
      ...Object.values(DEFAULT_MOOD_COLORS),
      ...this.moodRows.map((row) => row.color)
    ];
    const color = suggestMoodColor(name, usedColors);
    this.moodRows.push({ name, color });
    this.renderMoodEditor(this.moodRows.length - 1);
    await this.commitMoodEditor();
  }

  private async resetMoodRows(): Promise<void> {
    this.moodRows = defaultMoodOptions().map((option) => ({ name: option.name, color: option.color }));
    this.renderMoodEditor();
    await this.commitMoodEditor();
  }
}

function settingsSection(parent: HTMLElement, title: string, description: string): HTMLElement {
  const section = parent.createDiv({ cls: "zz-settings-section" });
  const header = section.createDiv({ cls: "zz-settings-section-header" });
  header.createDiv({ text: title, cls: "zz-settings-section-title" });
  header.createDiv({ text: description, cls: "zz-settings-section-desc" });
  return section;
}
