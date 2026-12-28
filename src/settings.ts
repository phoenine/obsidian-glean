import { App, Notice, PluginSettingTab, Setting, normalizePath, setIcon } from "obsidian";
import type ZhaiZhaiPlugin from "./main";
import { BOOK_STATUS_OPTIONS, DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "./constants";
import type { AiModelConfig, AiRuntime, BookCardsMode, ZhaiZhaiSettings } from "./types";
import { testConnection } from "./services/ai/ai-transport";
import { AiEnableConfirmModal } from "./ui/ai-enable-confirm-modal";
import { AI_RUNTIME_LABELS, isAiRuntimeEnabled, validateAiBaseUrl } from "./utils/ai-config";
import { normalizeBookCardsMode } from "./utils/book-embed-logic";
import { normalizeFolderSetting, validateFolderPath } from "./utils/folder-path";
import {
  DEFAULT_MOOD_COLORS,
  DEFAULT_MOOD_NAMES,
  MOOD_COLOR_SWATCHES,
  MOOD_HEX_ERROR_MESSAGE,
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
  runtime: "disabled",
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
  bookCardsMode: "embed",
  includeDataviewSection: true,
  wrapNameInBookBrackets: false,
  /** 历史兼容隐藏字段：设置页不再展示；缺键/空值仍回退基线默认值以兼容旧 data.json。 */
  homeFile: "Database/藏书阁.base",
  aiModel: { ...DEFAULT_AI_CONFIG }
};

/** 设置页可定位的目录输入框字段。 */
export type FolderFocusField = "booksFolder" | "excerptsFolder";

/** 把未知的已保存设置归一化为完整设置对象。 */
export function normalizeSettings(saved: unknown): ZhaiZhaiSettings {
  const raw = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  const moodConfig = normalizeMoodSettings(raw);
  const bookCardsMode = normalizeBookCardsMode(raw);
  return {
    booksFolder: normalizeFolder(raw.booksFolder, DEFAULT_SETTINGS.booksFolder),
    excerptsFolder: normalizeFolder(raw.excerptsFolder, DEFAULT_SETTINGS.excerptsFolder),
    moods: moodConfig.moods,
    moodColors: moodConfig.moodColors,
    defaultStatus: normalizeStatus(raw.defaultStatus),
    bookCardsMode,
    includeDataviewSection: bookCardsMode !== "none",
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
  id: string;
  name: string;
  /** 最近一次合法颜色（规范化 #rrggbb），用于色点 / 预览兜底与持久化。 */
  color: string;
  /** 输入框中的原始 hex 文本（可能为非法值或 #RGB 短写）。 */
  colorInput: string;
}

interface MoodEditorRowRefs {
  itemEl: HTMLElement;
  dotBtnEl: HTMLButtonElement;
  nameInputEl: HTMLInputElement;
  colorBtnEl: HTMLButtonElement;
  chipEl: HTMLElement;
  hexEl: HTMLElement;
  deleteBtnEl: HTMLButtonElement;
  errorEl: HTMLElement;
  composing: boolean;
}

interface ColorPopoverRefs {
  rootEl: HTMLElement;
  titleTextEl: HTMLElement;
  swatchEls: HTMLButtonElement[];
  nativeInputEl: HTMLInputElement;
  hexInputEl: HTMLInputElement;
  errorEl: HTMLElement;
}

interface AttachedListener {
  target: EventTarget;
  type: string;
  listener: EventListener;
  capture: boolean;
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
  private moodCountEl: HTMLElement | null = null;
  private moodGeneralErrorEl: HTMLElement | null = null;
  private moodStatusHintEl: HTMLElement | null = null;
  private moodPreviewPillsEl: HTMLElement | null = null;
  private moodPreviewCardEl: HTMLElement | null = null;
  private moodPreviewTagLabelEl: HTMLElement | null = null;
  private nextMoodId = 1;
  private previewMoodId: string | null = null;
  private activePopoverRowId: string | null = null;
  private activePopoverAnchorEl: HTMLElement | null = null;
  private popoverRefs: ColorPopoverRefs | null = null;
  private attachedListeners: AttachedListener[] = [];
  private hintTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly handleDocumentClick = (event: Event): void => {
    if (!this.activePopoverRowId) return;
    const target = event.target as Node | null;
    const root = this.popoverRefs?.rootEl;
    if (root && target && typeof root.contains === "function" && root.contains(target)) return;
    this.closeColorPopover(false);
  };

  private readonly handleDocumentKeydown = (event: Event): void => {
    if ((event as KeyboardEvent).key !== "Escape" || !this.activePopoverRowId) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    this.closeColorPopover(true);
  };

  private readonly handleViewportChange = (): void => {
    if (this.activePopoverRowId && this.activePopoverAnchorEl) {
      this.positionPopover(this.activePopoverAnchorEl);
    }
  };

  constructor(app: App, plugin: ZhaiZhaiPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    this.cleanupSettingsUi();
    containerEl.empty();
    this.resetMoodState();
    containerEl.addClass("zhaizhai-settings");

    this.renderFolderSection(containerEl);
    this.renderCaptureSection(containerEl);
    this.renderAiSection(containerEl);
    this.renderAdvancedSection(containerEl);

    this.ensureColorPopover();
    this.attachGlobalListeners();
  }

  hide(): void {
    this.cleanupSettingsUi();
    super.hide();
  }

  /** 打开设置页后聚焦并选中指定目录输入框（供欢迎卡「更改目录」直达）。 */
  focusFolderInput(field: FolderFocusField): boolean {
    const selector = field === "booksFolder" ? ".zz-books-folder-input" : ".zz-excerpts-folder-input";
    const container = this.containerEl as unknown as {
      querySelector?: (query: string) => HTMLElement | null;
    };
    if (!container || typeof container.querySelector !== "function") return false;
    const input = container.querySelector(selector) as HTMLInputElement | null;
    if (!input) return false;
    if (typeof input.scrollIntoView === "function") {
      input.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    input.focus();
    if (typeof input.select === "function") input.select();
    return true;
  }

  private cleanupSettingsUi(): void {
    this.detachGlobalListeners();
    if (this.hintTimer !== null) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    if (this.popoverRefs?.rootEl) {
      this.popoverRefs.rootEl.remove();
    }
    this.popoverRefs = null;
    this.activePopoverRowId = null;
    this.activePopoverAnchorEl = null;
    this.moodViewRefs = [];
    this.moodEditorEl = null;
    this.moodCountEl = null;
    this.moodGeneralErrorEl = null;
    this.moodStatusHintEl = null;
    this.moodPreviewPillsEl = null;
    this.moodPreviewCardEl = null;
    this.moodPreviewTagLabelEl = null;
  }

  private resetMoodState(): void {
    this.moodRows = [];
    this.moodViewRefs = [];
    this.nextMoodId = 1;
    this.previewMoodId = null;
  }

  private renderSectionHeading(containerEl: HTMLElement, title: string): void {
    const heading = new Setting(containerEl).setName(title).setHeading();
    heading.settingEl.addClass("zz-settings-heading");
  }

  private renderFolderSection(containerEl: HTMLElement): void {
    this.renderSectionHeading(containerEl, "目录");

    const booksSetting = new Setting(containerEl)
      .setName("书籍目录")
      .setDesc("新建书籍笔记存放的文件夹，不存在时将自动创建")
      .addText((text) => {
        text.inputEl.addClass("zz-folder-input", "zz-books-folder-input");
        text
          .setPlaceholder("例如：Books")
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
    booksSetting.settingEl.addClass("zz-setting-books-folder");

    const excerptsSetting = new Setting(containerEl)
      .setName("摘抄目录")
      .setDesc("保存摘抄笔记存放的文件夹，不存在时将自动创建")
      .addText((text) => {
        text.inputEl.addClass("zz-folder-input", "zz-excerpts-folder-input");
        text
          .setPlaceholder("例如：Excerpts")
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
    excerptsSetting.settingEl.addClass("zz-setting-excerpts-folder");
  }

  private renderCaptureSection(containerEl: HTMLElement): void {
    this.renderSectionHeading(containerEl, "摘抄与书籍");

    const statusSetting = new Setting(containerEl)
      .setName("默认状态")
      .setDesc("新建书籍时的默认阅读状态")
      .addDropdown((dropdown) => {
        dropdown.selectEl.addClass("zz-default-status-select");
        for (const option of BOOK_STATUS_OPTIONS) {
          dropdown.addOption(option, option);
        }
        dropdown.setValue(this.plugin.settings.defaultStatus);
        dropdown.onChange(async (value) => {
          this.plugin.settings.defaultStatus = value;
          await this.plugin.saveSettings();
        });
      });
    statusSetting.settingEl.addClass("zz-setting-default-status");

    this.renderMoodSettings(containerEl);
  }

  private renderMoodSettings(parent: HTMLElement): void {
    const head = parent.createDiv({ cls: "setting-item zz-mood-setting-head" });
    const info = head.createDiv({ cls: "setting-item-info" });
    info.createDiv({ cls: "setting-item-name", text: "心情选项" });
    info.createDiv({
      cls: "setting-item-description",
      text: "自定义摘抄可选的心情与颜色，点击色值可打开色板快速调整"
    });
    this.moodCountEl = head.createSpan({ cls: "zz-mood-count" });

    this.moodEditorEl = parent.createDiv({ cls: "zz-mood-editor" });
    this.moodRows = moodOptionsFromSettings(this.plugin.settings.moods, this.plugin.settings.moodColors).map((option) => {
      const color = normalizeHexColor(option.color) ?? "#3e84e6";
      return { id: this.createMoodId(), name: option.name, color, colorInput: color };
    });
    this.previewMoodId = this.moodRows[0]?.id ?? null;
    this.renderMoodEditor();
  }

  private renderAiSection(containerEl: HTMLElement): void {
    this.renderSectionHeading(containerEl, "AI 教练");

    let apiBaseUrlInputEl: HTMLInputElement | null = null;
    let apiKeyInputEl: HTMLInputElement | null = null;
    let apiKeyToggleBtn: HTMLButtonElement | null = null;
    let modelInputEl: HTMLInputElement | null = null;
    let testButtonEl: HTMLButtonElement | null = null;
    let testResultEl: HTMLElement | null = null;
    let baseUrlErrorEl: HTMLElement | null = null;
    let disabledHintEl: HTMLElement | null = null;
    let aiTestBusy = false;
    const aiFieldRowEls: HTMLElement[] = [];
    const testRowEls: HTMLElement[] = [];

    const setBaseUrlError = (message: string): void => {
      if (baseUrlErrorEl) {
        baseUrlErrorEl.textContent = message;
        baseUrlErrorEl.classList.toggle("is-visible", Boolean(message));
      }
      if (apiBaseUrlInputEl) {
        apiBaseUrlInputEl.classList.toggle("is-invalid", Boolean(message));
        apiBaseUrlInputEl.setAttribute("aria-invalid", message ? "true" : "false");
      }
    };

    const syncAiDisabledState = (): void => {
      const disabled = !isAiRuntimeEnabled(this.plugin.settings.aiModel.runtime);
      if (apiBaseUrlInputEl) apiBaseUrlInputEl.disabled = disabled;
      if (apiKeyInputEl) apiKeyInputEl.disabled = disabled;
      if (apiKeyToggleBtn) apiKeyToggleBtn.disabled = disabled;
      if (modelInputEl) modelInputEl.disabled = disabled;
      if (testButtonEl) testButtonEl.disabled = disabled || aiTestBusy;
      for (const row of aiFieldRowEls) row.classList.toggle("is-disabled", disabled);
      for (const row of testRowEls) row.classList.toggle("is-disabled", disabled);
      if (disabledHintEl) {
        if (disabled) {
          disabledHintEl.removeAttribute("hidden");
          disabledHintEl.style.removeProperty("display");
        } else {
          disabledHintEl.setAttribute("hidden", "");
          disabledHintEl.style.setProperty("display", "none");
        }
      }
    };

    const applyRuntimeSelection = async (runtime: AiRuntime): Promise<void> => {
      this.plugin.settings.aiModel.runtime = runtime;
      if (runtime !== "disabled") {
        const defaultUrl = RUNTIME_DEFAULT_BASE_URL[runtime];
        this.plugin.settings.aiModel.apiBaseUrl = defaultUrl;
        if (apiBaseUrlInputEl) apiBaseUrlInputEl.value = defaultUrl;
        setBaseUrlError("");
      }
      syncAiDisabledState();
      await this.plugin.saveSettings();
    };

    const runtimeSetting = new Setting(containerEl)
      .setName("AI 服务商")
      .setDesc("用于摘抄推荐类比与思考点评的 AI 服务，选「关闭」可停用")
      .addDropdown((dropdown) => {
        dropdown.selectEl.addClass("zz-ai-runtime-select");
        dropdown.addOption("openai-compatible", "OpenAI 兼容");
        dropdown.addOption("ollama", "Ollama（本地）");
        dropdown.addOption("lm-studio", "LM Studio（本地）");
        dropdown.addOption("disabled", "关闭");
        dropdown.setValue(this.plugin.settings.aiModel.runtime);
        dropdown.onChange(async (value) => {
          const nextRuntime = value as AiRuntime;
          const currentRuntime = this.plugin.settings.aiModel.runtime;
          if (nextRuntime === currentRuntime) return;
          if (!isAiRuntimeEnabled(currentRuntime) && isAiRuntimeEnabled(nextRuntime)) {
            new AiEnableConfirmModal(this.app, {
              runtimeLabel: AI_RUNTIME_LABELS[nextRuntime],
              onConfirm: () => applyRuntimeSelection(nextRuntime),
              onCancel: () => {
                dropdown.setValue(currentRuntime);
                syncAiDisabledState();
              }
            }).open();
            return;
          }
          await applyRuntimeSelection(nextRuntime);
        });
      });
    runtimeSetting.settingEl.addClass("zz-setting-ai-runtime");
    disabledHintEl = runtimeSetting.infoEl.createDiv({
      cls: "zz-ai-disabled-hint",
      text: "选择服务商并确认后启用"
    });

    const baseUrlSetting = new Setting(containerEl)
      .setName("API 地址")
      .setDesc("服务商提供的接口地址，本地服务可直接使用默认地址")
      .addText((text) => {
        apiBaseUrlInputEl = text.inputEl;
        text.inputEl.type = "url";
        text.inputEl.addClass("zz-mono-input", "zz-ai-base-url-input");
        text
          .setPlaceholder(DEFAULT_AI_CONFIG.apiBaseUrl)
          .setValue(this.plugin.settings.aiModel.apiBaseUrl)
          .onChange(async (value) => {
            const validation = validateAiBaseUrl(value);
            if (!validation.ok) {
              setBaseUrlError(validation.error);
              return;
            }
            setBaseUrlError("");
            this.plugin.settings.aiModel.apiBaseUrl = validation.value;
            await this.plugin.saveSettings();
          });
        text.inputEl.addEventListener("blur", () => {
          const validation = validateAiBaseUrl(text.inputEl.value);
          if (!validation.ok) {
            const saved = this.plugin.settings.aiModel.apiBaseUrl;
            text.inputEl.value = saved;
            const savedValidation = validateAiBaseUrl(saved);
            setBaseUrlError(savedValidation.ok ? "" : savedValidation.error);
            return;
          }
          if (text.inputEl.value !== validation.value) text.inputEl.value = validation.value;
          setBaseUrlError("");
        });
      });
    baseUrlSetting.settingEl.addClass("zz-ai-field-row", "zz-setting-ai-base-url");
    baseUrlErrorEl = baseUrlSetting.infoEl.createDiv({
      cls: "zz-ai-field-error zz-ai-base-url-error",
      attr: { role: "alert" }
    });
    aiFieldRowEls.push(baseUrlSetting.settingEl);

    const apiKeySetting = new Setting(containerEl);
    apiKeySetting
      .setName("API Key")
      .setDesc("仅保存在本地插件配置 data.json，未加密；请勿在共享设备上保存敏感 Key；云端服务需要填写，本地模型可留空")
      .addText((text) => {
        apiKeyInputEl = text.inputEl;
        text.inputEl.type = "password";
        text.inputEl.addClass("zz-mono-input", "zz-secret-input");
        text
          .setPlaceholder("输入 API Key")
          .setValue(this.plugin.settings.aiModel.apiKey)
          .onChange(async (value) => {
            this.plugin.settings.aiModel.apiKey = value.trim();
            await this.plugin.saveSettings();
          });
        const wrap = apiKeySetting.controlEl.createDiv({ cls: "zz-secret-wrap" });
        wrap.appendChild(text.inputEl);
        const toggleBtn = wrap.createEl("button", {
          cls: "zz-secret-toggle",
          attr: {
            type: "button",
            "aria-label": "显示 API Key",
            "aria-pressed": "false",
            title: "显示 API Key"
          }
        });
        setIcon(toggleBtn, "eye");
        let visible = false;
        toggleBtn.addEventListener("click", () => {
          if (toggleBtn.disabled) return;
          visible = !visible;
          text.inputEl.type = visible ? "text" : "password";
          const label = visible ? "隐藏 API Key" : "显示 API Key";
          toggleBtn.setAttribute("aria-pressed", visible ? "true" : "false");
          toggleBtn.setAttribute("aria-label", label);
          toggleBtn.setAttribute("title", label);
          setIcon(toggleBtn, visible ? "eye-off" : "eye");
        });
        apiKeyToggleBtn = toggleBtn;
      });
    apiKeySetting.settingEl.addClass("zz-ai-field-row", "zz-setting-ai-api-key");
    aiFieldRowEls.push(apiKeySetting.settingEl);

    const modelSetting = new Setting(containerEl)
      .setName("模型")
      .setDesc("填写要使用的模型名称，如 gpt-4o-mini、deepseek-chat 等")
      .addText((text) => {
        modelInputEl = text.inputEl;
        text.inputEl.addClass("zz-mono-input", "zz-ai-model-input");
        text
          .setPlaceholder(DEFAULT_AI_CONFIG.model)
          .setValue(this.plugin.settings.aiModel.model)
          .onChange(async (value) => {
            this.plugin.settings.aiModel.model = value.trim();
            await this.plugin.saveSettings();
          });
      });
    modelSetting.settingEl.addClass("zz-ai-field-row", "zz-setting-ai-model");
    aiFieldRowEls.push(modelSetting.settingEl);

    const runAiConnectionTest = async (): Promise<void> => {
      if (aiTestBusy) return;
      if (!isAiRuntimeEnabled(this.plugin.settings.aiModel.runtime)) return;
      const rawUrl = apiBaseUrlInputEl?.value ?? this.plugin.settings.aiModel.apiBaseUrl;
      const validation = validateAiBaseUrl(rawUrl);
      if (!validation.ok) {
        setBaseUrlError(validation.error);
        new Notice(`无法测试连接：${validation.error}`);
        apiBaseUrlInputEl?.focus();
        return;
      }
      setBaseUrlError("");
      if (apiBaseUrlInputEl) apiBaseUrlInputEl.value = validation.value;
      const config = { ...this.plugin.settings.aiModel, apiBaseUrl: validation.value };
      aiTestBusy = true;
      if (testButtonEl) {
        testButtonEl.disabled = true;
        testButtonEl.textContent = "测试中…";
        testButtonEl.setAttribute("aria-busy", "true");
      }
      if (testResultEl) {
        testResultEl.textContent = "正在测试连接…";
        testResultEl.classList.remove("is-success", "is-error");
        testResultEl.classList.add("is-visible", "is-testing");
      }
      try {
        const result = await testConnection(config);
        if (testResultEl && testResultEl.isConnected) {
          testResultEl.textContent = result.message;
          testResultEl.classList.remove("is-testing", "is-success", "is-error");
          testResultEl.classList.add("is-visible", result.ok ? "is-success" : "is-error");
        }
        new Notice(result.message);
      } finally {
        aiTestBusy = false;
        if (testButtonEl) {
          testButtonEl.textContent = "测试连接";
          testButtonEl.removeAttribute("aria-busy");
        }
        syncAiDisabledState();
      }
    };

    const testSetting = new Setting(containerEl)
      .setName("测试连接")
      .setDesc("发送一次轻量请求检查 API 地址与 API Key 是否可用，不会发送摘抄内容")
      .addButton((button) => {
        testButtonEl = button.buttonEl;
        button.buttonEl.addClass("zz-ai-test-btn");
        button
          .setButtonText("测试连接")
          .setTooltip("发送一次轻量请求检查连接")
          .onClick(() => {
            void runAiConnectionTest();
          });
      });
    testSetting.settingEl.addClass("zz-ai-test-row");
    testRowEls.push(testSetting.settingEl);
    testResultEl = containerEl.createDiv({
      cls: "zz-ai-test-result",
      attr: { role: "status", "aria-live": "polite" }
    });

    syncAiDisabledState();
  }

  private renderAdvancedSection(containerEl: HTMLElement): void {
    const detailsEl = containerEl.createEl("details", { cls: "zz-settings-collapsible" });
    const summaryEl = detailsEl.createEl("summary", {
      cls: "setting-item setting-item-heading zz-settings-heading zz-collapsible-summary",
      attr: { "aria-expanded": "false" }
    });
    const leftEl = summaryEl.createSpan({ cls: "zz-collapsible-left" });
    const chevronEl = leftEl.createSpan({ cls: "zz-collapsible-chevron", attr: { "aria-hidden": "true" } });
    setIcon(chevronEl, "chevron-right");
    leftEl.createSpan({ cls: "setting-item-name", text: "高级与兼容" });
    summaryEl.createSpan({ cls: "zz-collapsible-meta", text: "2 项兼容设置" });
    detailsEl.addEventListener("toggle", () => {
      summaryEl.setAttribute("aria-expanded", detailsEl.hasAttribute("open") ? "true" : "false");
    });

    const bodyEl = detailsEl.createDiv({ cls: "zz-collapsible-body" });

    const dataviewSetting = new Setting(bodyEl)
      .setName("新建书籍附带摘抄卡片墙")
      .setDesc("控制在书籍笔记正文里写入哪种摘抄卡片墙；仅影响新建书籍，已有笔记不受影响");
    dataviewSetting.settingEl.addClass("zz-setting-book-wall");
    const dataviewHintEl = dataviewSetting.infoEl.createDiv({
      cls: "setting-item-description zz-book-cards-hint",
      text: "需安装 Dataview 插件"
    });
    const syncBookCardsHint = (mode: BookCardsMode): void => {
      if (mode === "dataviewjs") {
        dataviewHintEl.removeAttribute("hidden");
        dataviewHintEl.style.removeProperty("display");
      } else {
        dataviewHintEl.setAttribute("hidden", "");
        dataviewHintEl.style.setProperty("display", "none");
      }
    };
    syncBookCardsHint(this.plugin.settings.bookCardsMode);
    dataviewSetting.addDropdown((dropdown) => {
      dropdown.selectEl.addClass("zz-book-cards-select");
      dropdown.addOption("embed", "拾墨内置卡片墙（推荐）");
      dropdown.addOption("none", "不写入（保持笔记简洁）");
      dropdown.addOption("dataviewjs", "Dataview 兼容块（旧版）");
      dropdown.setValue(this.plugin.settings.bookCardsMode);
      dropdown.onChange(async (value) => {
        const mode: BookCardsMode = value === "none" || value === "dataviewjs" ? value : "embed";
        this.plugin.settings.bookCardsMode = mode;
        this.plugin.settings.includeDataviewSection = mode !== "none";
        syncBookCardsHint(mode);
        await this.plugin.saveSettings();
      });
    });

    const bracketsSetting = new Setting(bodyEl)
      .setName("书名自动加书名号《》")
      .setDesc("新建书籍文件命名为《书名》.md，已有文件不受影响")
      .addToggle((toggle) => {
        toggle.toggleEl.addClass("zz-toggle");
        toggle
          .setValue(this.plugin.settings.wrapNameInBookBrackets)
          .onChange(async (value) => {
            this.plugin.settings.wrapNameInBookBrackets = value;
            await this.plugin.saveSettings();
          });
      });
    bracketsSetting.settingEl.addClass("zz-toggle-setting", "zz-setting-book-brackets");
  }

  private createMoodId(): string {
    return `mood_${this.nextMoodId++}`;
  }

  private findMoodRow(id: string | null): MoodEditorRow | null {
    if (!id) return null;
    return this.moodRows.find((row) => row.id === id) ?? null;
  }

  private renderMoodEditor(focusIndex?: number): void {
    const container = this.moodEditorEl;
    if (!container) return;
    if (this.hintTimer !== null) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    container.empty();
    this.moodViewRefs = [];

    const list = container.createDiv({
      cls: "zz-mood-list",
      attr: { role: "list", "aria-label": "心情选项列表" }
    });
    this.moodRows.forEach((row, index) => this.renderMoodRow(list, row, index));

    this.moodGeneralErrorEl = container.createDiv({ cls: "zz-mood-general-error", attr: { role: "alert" } });

    const actions = container.createDiv({ cls: "zz-mood-actions" });
    const actionsLeft = actions.createDiv({ cls: "zz-mood-actions-left" });
    const addBtn = actionsLeft.createEl("button", {
      cls: "zz-mood-action-btn is-accent zz-mood-add-btn",
      attr: { type: "button" }
    });
    const addIcon = addBtn.createSpan({ cls: "zz-mood-action-icon", attr: { "aria-hidden": "true" } });
    setIcon(addIcon, "plus");
    addBtn.createSpan({ text: "添加心情" });
    addBtn.addEventListener("click", () => {
      void this.addMoodRow();
    });

    const resetBtn = actionsLeft.createEl("button", {
      cls: "zz-mood-action-btn is-ghost zz-mood-reset-btn",
      attr: { type: "button" }
    });
    const resetIcon = resetBtn.createSpan({ cls: "zz-mood-action-icon", attr: { "aria-hidden": "true" } });
    setIcon(resetIcon, "rotate-ccw");
    resetBtn.createSpan({ text: "恢复默认" });
    resetBtn.addEventListener("click", () => {
      void this.resetMoodRows();
    });

    this.moodStatusHintEl = actions.createSpan({
      cls: "zz-mood-status-hint",
      attr: { "aria-live": "polite" }
    });

    this.renderMoodPreviewBox(container);
    this.syncMoodVisualsInPlace();

    if (focusIndex !== undefined) {
      const ref = this.moodViewRefs[focusIndex];
      if (ref) {
        ref.nameInputEl.focus();
        ref.nameInputEl.select();
      }
    }
  }

  private renderMoodRow(list: HTMLElement, row: MoodEditorRow, index: number): void {
    const itemEl = list.createDiv({
      cls: "zz-mood-item",
      attr: { "data-mood-id": row.id, role: "listitem" }
    });
    const rowEl = itemEl.createDiv({ cls: "zz-mood-row" });

    const dotBtnEl = rowEl.createEl("button", {
      cls: "zz-mood-dot-btn",
      attr: {
        type: "button",
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
        title: "选择颜色",
        "aria-label": `更改「${row.name.trim() || "未命名心情"}」颜色`
      }
    });
    dotBtnEl.createSpan({ cls: "zz-mood-dot zz-mood-themed", attr: { "aria-hidden": "true" } });

    const nameInputEl = rowEl.createEl("input", {
      cls: "zz-mood-name-input",
      attr: {
        type: "text",
        placeholder: "输入心情名称",
        "aria-label": `心情名称 ${index + 1}`
      }
    });
    nameInputEl.value = row.name;

    const colorBtnEl = rowEl.createEl("button", {
      cls: "zz-mood-color-btn",
      attr: {
        type: "button",
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
        title: "选择颜色",
        "aria-label": `设置颜色 ${row.colorInput}`
      }
    });
    const chipEl = colorBtnEl.createSpan({ cls: "zz-mood-color-chip" });
    const hexEl = colorBtnEl.createSpan({ cls: "zz-mood-color-hex" });

    const deleteBtnEl = rowEl.createEl("button", { cls: "zz-mood-delete-btn", attr: { type: "button" } });
    setIcon(deleteBtnEl, "trash-2");

    const errorEl = itemEl.createDiv({ cls: "zz-mood-error", attr: { role: "alert" } });

    const refs: MoodEditorRowRefs = {
      itemEl,
      dotBtnEl,
      nameInputEl,
      colorBtnEl,
      chipEl,
      hexEl,
      deleteBtnEl,
      errorEl,
      composing: false
    };
    this.moodViewRefs[index] = refs;

    const openPopoverForRow = (event: Event): void => {
      event.stopPropagation();
      this.selectPreviewMood(row.id);
      this.toggleColorPopover(row.id, colorBtnEl);
    };

    nameInputEl.addEventListener("focus", () => {
      this.selectPreviewMood(row.id);
    });
    nameInputEl.addEventListener("compositionstart", () => {
      refs.composing = true;
    });
    nameInputEl.addEventListener("compositionend", () => {
      refs.composing = false;
      this.handleNameInput(row, refs);
    });
    nameInputEl.addEventListener("input", () => {
      this.handleNameInput(row, refs);
    });

    dotBtnEl.addEventListener("click", openPopoverForRow);
    colorBtnEl.addEventListener("click", openPopoverForRow);

    deleteBtnEl.addEventListener("click", () => {
      if (this.moodRows.length <= 1) return;
      if (this.activePopoverRowId === row.id) this.closeColorPopover(false);
      const currentIndex = this.moodRows.findIndex((item) => item.id === row.id);
      if (currentIndex === -1) return;
      this.moodRows.splice(currentIndex, 1);
      if (this.previewMoodId === row.id) {
        this.previewMoodId = this.moodRows[Math.max(0, currentIndex - 1)]?.id ?? this.moodRows[0]?.id ?? null;
      }
      this.renderMoodEditor();
      void this.commitMoodEditor();
    });
  }

  private handleNameInput(row: MoodEditorRow, ref: MoodEditorRowRefs): void {
    row.name = ref.nameInputEl.value;
    if (this.previewMoodId !== row.id) this.previewMoodId = row.id;
    const validation = this.syncMoodVisualsInPlace();
    if (ref.composing) return;
    void this.commitMoodEditor(validation);
  }

  private renderMoodPreviewBox(container: HTMLElement): void {
    const previewBox = container.createDiv({
      cls: "zz-mood-preview-box",
      attr: { "aria-label": "心情卡片实时预览" }
    });
    const header = previewBox.createDiv({ cls: "zz-mood-preview-header" });
    header.createSpan({ cls: "zz-mood-preview-label", text: "卡片标签实时预览" });
    this.moodPreviewPillsEl = header.createDiv({
      cls: "zz-mood-preview-pills",
      attr: { role: "tablist", "aria-label": "切换预览心情" }
    });

    const cardEl = previewBox.createDiv({ cls: "zz-mood-preview-card zz-mood-themed" });
    const top = cardEl.createDiv({ cls: "zz-mood-preview-top" });
    const tagEl = top.createSpan({ cls: "zz-mood-preview-tag zz-mood-themed" });
    tagEl.createSpan({ cls: "zz-mood-preview-tag-dot", attr: { "aria-hidden": "true" } });
    this.moodPreviewTagLabelEl = tagEl.createSpan({ cls: "zz-mood-preview-tag-label" });
    top.createSpan({ cls: "zz-mood-preview-meta", text: "《卡片笔记写作法》 · 摘抄预览" });
    cardEl.createEl("p", {
      cls: "zz-mood-preview-quote",
      text: "真正重要的不是记住多少句子，而是它们在当下激起了哪一层回响。"
    });
    this.moodPreviewCardEl = cardEl;
  }

  private selectPreviewMood(id: string): void {
    if (this.previewMoodId === id) return;
    this.previewMoodId = id;
    for (let index = 0; index < this.moodRows.length; index += 1) {
      const ref = this.moodViewRefs[index];
      if (ref) ref.itemEl.classList.toggle("is-selected", this.moodRows[index].id === id);
    }
    this.renderMoodPreview();
  }

  private renderMoodPreview(): void {
    const pillsEl = this.moodPreviewPillsEl;
    const cardEl = this.moodPreviewCardEl;
    const tagLabelEl = this.moodPreviewTagLabelEl;
    if (!pillsEl || !cardEl || !tagLabelEl) return;

    let activeRow = this.findMoodRow(this.previewMoodId);
    if (!activeRow && this.moodRows.length > 0) {
      activeRow = this.moodRows[0];
      this.previewMoodId = activeRow.id;
    }

    pillsEl.empty();
    for (const row of this.moodRows) {
      const normalized = normalizeHexColor(row.color) ?? "#3e84e6";
      const palette = getMoodPalettePair(row.name, normalized);
      const pill = pillsEl.createEl("button", {
        cls: "zz-mood-preview-pill zz-mood-themed",
        attr: {
          type: "button",
          role: "tab",
          "aria-selected": row.id === activeRow?.id ? "true" : "false",
          title: `预览「${row.name.trim() || "未命名心情"}」`
        }
      });
      applyMoodPaletteVars(pill, palette);
      if (row.id === activeRow?.id) pill.classList.add("is-active");
      pill.createSpan({ cls: "zz-mood-preview-pill-dot", attr: { "aria-hidden": "true" } });
      pill.createSpan({ text: row.name.trim() || "未命名" });
      pill.addEventListener("click", () => {
        this.selectPreviewMood(row.id);
      });
    }

    if (!activeRow) return;
    const activePalette = getMoodPalettePair(activeRow.name, normalizeHexColor(activeRow.color) ?? "#3e84e6");
    applyMoodPaletteVars(cardEl, activePalette);
    tagLabelEl.textContent = activeRow.name.trim() || "未命名";
  }

  private validateMoodEditorRows(): ReturnType<typeof validateMoodRows> {
    return validateMoodRows(this.moodRows.map((row) => ({ name: row.name, color: row.colorInput })));
  }

  private syncMoodVisualsInPlace(options: { preservePopoverHex?: boolean } = {}): ReturnType<typeof validateMoodRows> {
    const validation = this.validateMoodEditorRows();
    this.updateMoodRowsVisuals(validation);
    this.syncPopoverWithActiveRow({ preserveHexInput: options.preservePopoverHex });
    this.renderMoodPreview();
    if (this.moodCountEl) this.moodCountEl.textContent = `${this.moodRows.length} 项`;
    this.applyMoodValidation(validation);
    return validation;
  }

  private updateMoodRowsVisuals(validation: ReturnType<typeof validateMoodRows>): void {
    for (let index = 0; index < this.moodRows.length; index += 1) {
      const row = this.moodRows[index];
      const ref = this.moodViewRefs[index];
      if (!row || !ref) continue;
      const normalized = normalizeHexColor(row.color) ?? "#3e84e6";
      const palette = normalized ? getMoodPalettePair(row.name, normalized) : getMoodPalettePairForColor("#3e84e6");
      applyMoodPaletteVars(ref.itemEl, palette);
      ref.chipEl.style.backgroundColor = normalized;
      ref.hexEl.textContent = row.colorInput;

      const rowError = validation.rowErrors[index] ?? "";
      const nameInvalid = rowError.includes("名称");
      const colorInvalid = normalizeHexColor(row.colorInput) === null;
      ref.nameInputEl.classList.toggle("is-invalid", nameInvalid);
      ref.nameInputEl.setAttribute("aria-invalid", nameInvalid ? "true" : "false");
      ref.colorBtnEl.classList.toggle("is-invalid", colorInvalid);
      ref.colorBtnEl.setAttribute("aria-invalid", colorInvalid ? "true" : "false");

      const expanded = this.activePopoverRowId === row.id ? "true" : "false";
      ref.colorBtnEl.setAttribute("aria-expanded", expanded);
      ref.dotBtnEl.setAttribute("aria-expanded", expanded);
      ref.colorBtnEl.setAttribute("aria-label", `设置颜色 ${row.colorInput || normalized}`);
      ref.dotBtnEl.setAttribute("aria-label", `更改「${row.name.trim() || "未命名心情"}」颜色`);

      ref.errorEl.textContent = rowError;
      ref.errorEl.classList.toggle("is-visible", Boolean(rowError));
      ref.itemEl.classList.toggle("is-selected", this.previewMoodId === row.id);

      const deleteDisabled = this.moodRows.length <= 1;
      ref.deleteBtnEl.disabled = deleteDisabled;
      const deleteLabel = `删除心情「${row.name.trim() || "未命名"}」`;
      const deleteTitle = deleteDisabled ? "至少保留 1 个心情" : deleteLabel;
      ref.deleteBtnEl.title = deleteTitle;
      ref.deleteBtnEl.setAttribute("aria-label", deleteTitle);
    }
  }

  private applyMoodValidation(validation: ReturnType<typeof validateMoodRows>): void {
    if (!validation.ok && this.hintTimer !== null) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    if (this.moodGeneralErrorEl) {
      this.moodGeneralErrorEl.textContent = validation.generalError ?? "";
      this.moodGeneralErrorEl.classList.toggle("is-visible", Boolean(validation.generalError));
    }
    this.refreshStatusHint(validation);
  }

  private refreshStatusHint(validation: ReturnType<typeof validateMoodRows>): void {
    if (!this.moodStatusHintEl) return;
    if (this.hintTimer !== null) return;
    const errorCount = validation.rowErrors.filter(Boolean).length;
    if (errorCount > 0) {
      this.moodStatusHintEl.textContent = `${errorCount} 项需要修正`;
      this.moodStatusHintEl.className = "zz-mood-status-hint is-error";
    } else if (validation.generalError) {
      this.moodStatusHintEl.textContent = validation.generalError;
      this.moodStatusHintEl.className = "zz-mood-status-hint is-error";
    } else {
      this.moodStatusHintEl.textContent = "";
      this.moodStatusHintEl.className = "zz-mood-status-hint";
    }
  }

  private showTransientHint(text: string, type: "success" | "error"): void {
    if (this.hintTimer !== null) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    if (!this.moodStatusHintEl) return;
    this.moodStatusHintEl.textContent = text;
    this.moodStatusHintEl.className = `zz-mood-status-hint is-${type}`;
    if (type !== "error") {
      this.hintTimer = setTimeout(() => {
        this.hintTimer = null;
        this.refreshStatusHint(this.validateMoodEditorRows());
      }, 2200);
    }
  }

  private async commitMoodEditor(validation: ReturnType<typeof validateMoodRows> = this.validateMoodEditorRows()): Promise<void> {
    this.updateMoodRowsVisuals(validation);
    this.applyMoodValidation(validation);
    if (!validation.ok) return;
    this.plugin.settings.moods = validation.options.map((option) => option.name);
    this.plugin.settings.moodColors = buildMoodColorsRecord(validation.options);
    await this.plugin.saveSettings();
  }

  private async addMoodRow(): Promise<void> {
    const validation = this.validateMoodEditorRows();
    if (!validation.ok) {
      this.updateMoodRowsVisuals(validation);
      this.applyMoodValidation(validation);
      const firstErrorIndex = validation.rowErrors.findIndex(Boolean);
      if (firstErrorIndex >= 0) this.moodViewRefs[firstErrorIndex]?.nameInputEl.focus();
      return;
    }
    if (this.activePopoverRowId) this.closeColorPopover(false);
    const name = suggestMoodName(this.moodRows.map((row) => row.name));
    const usedColors = [...Object.values(DEFAULT_MOOD_COLORS), ...this.moodRows.map((row) => row.color)];
    const color = normalizeHexColor(suggestMoodColor(name, usedColors)) ?? "#3e84e6";
    const newRow: MoodEditorRow = { id: this.createMoodId(), name, color, colorInput: color };
    this.moodRows.push(newRow);
    this.previewMoodId = newRow.id;
    this.renderMoodEditor(this.moodRows.length - 1);
    await this.commitMoodEditor();
  }

  private async resetMoodRows(): Promise<void> {
    if (this.activePopoverRowId) this.closeColorPopover(false);
    if (this.hintTimer !== null) {
      clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    this.moodRows = defaultMoodOptions().map((option) => {
      const color = normalizeHexColor(option.color) ?? "#3e84e6";
      return { id: this.createMoodId(), name: option.name, color, colorInput: color };
    });
    this.previewMoodId = this.moodRows[0]?.id ?? null;
    this.renderMoodEditor();
    this.showTransientHint("已恢复默认心情", "success");
    await this.commitMoodEditor();
  }

  private ensureColorPopover(): ColorPopoverRefs | null {
    if (this.popoverRefs) return this.popoverRefs;
    const doc = this.getDocument();
    const body = doc?.body;
    if (!doc || !body) return null;

    const rootEl = body.createDiv({
      cls: "zz-color-popover",
      attr: {
        role: "dialog",
        "aria-label": "选择心情颜色",
        "aria-hidden": "true"
      }
    });
    const titleEl = rootEl.createDiv({ cls: "zz-color-popover-title" });
    const titleTextEl = titleEl.createSpan({ cls: "zz-color-popover-title-text", text: "选择颜色" });
    titleEl.createSpan({
      cls: "zz-color-popover-title-meta",
      text: `${MOOD_COLOR_SWATCHES.length} 预设 / 自定义`
    });

    const swatchesEl = rootEl.createDiv({
      cls: "zz-color-popover-swatches",
      attr: { role: "listbox", "aria-label": "预设颜色" }
    });
    const swatchEls: HTMLButtonElement[] = [];
    for (const color of MOOD_COLOR_SWATCHES) {
      const swatch = swatchesEl.createEl("button", {
        cls: "zz-color-swatch",
        attr: {
          type: "button",
          role: "option",
          "aria-selected": "false",
          "data-color": color,
          title: `使用颜色 ${color}`,
          "aria-label": `使用颜色 ${color}`
        }
      });
      swatch.style.setProperty("--zz-swatch-color", color);
      swatch.addEventListener("click", () => {
        this.applyPopoverColor(color);
      });
      swatchEls.push(swatch);
    }

    const customEl = rootEl.createDiv({ cls: "zz-color-popover-custom" });
    const nativeWrap = customEl.createEl("label", {
      cls: "zz-color-native-wrap",
      attr: { title: "打开系统取色器" }
    });
    const nativeInputEl = nativeWrap.createEl("input", {
      cls: "zz-color-native-input",
      attr: { type: "color", "aria-label": "原生取色器" }
    });
    const hexInputEl = customEl.createEl("input", {
      cls: "zz-color-hex-input",
      attr: {
        type: "text",
        maxlength: "9",
        spellcheck: "false",
        placeholder: "#3e84e6",
        "aria-label": "十六进制颜色值"
      }
    });
    const errorEl = rootEl.createDiv({ cls: "zz-color-popover-error", attr: { role: "alert" } });

    rootEl.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    nativeInputEl.addEventListener("input", () => {
      this.applyPopoverColor(nativeInputEl.value);
    });
    nativeInputEl.addEventListener("change", () => {
      this.applyPopoverColor(nativeInputEl.value);
    });
    hexInputEl.addEventListener("input", () => {
      this.handlePopoverHexInput();
    });
    hexInputEl.addEventListener("keydown", (event) => {
      this.handlePopoverHexKeydown(event);
    });
    hexInputEl.addEventListener("blur", () => {
      this.handlePopoverHexBlur();
    });

    this.popoverRefs = {
      rootEl,
      titleTextEl,
      swatchEls,
      nativeInputEl,
      hexInputEl,
      errorEl
    };
    return this.popoverRefs;
  }

  private toggleColorPopover(rowId: string, anchorEl: HTMLElement): void {
    if (this.activePopoverRowId === rowId) {
      this.closeColorPopover(true);
      return;
    }
    this.openColorPopover(rowId, anchorEl);
  }

  private openColorPopover(rowId: string, anchorEl: HTMLElement): void {
    if (!this.findMoodRow(rowId)) return;
    const refs = this.ensureColorPopover();
    if (!refs) return;
    this.activePopoverRowId = rowId;
    this.activePopoverAnchorEl = anchorEl;
    refs.rootEl.classList.add("is-open");
    refs.rootEl.setAttribute("aria-hidden", "false");
    this.syncMoodVisualsInPlace();
    this.positionPopover(anchorEl);
    refs.hexInputEl.focus();
  }

  private closeColorPopover(restoreFocus: boolean): void {
    const anchor = this.activePopoverAnchorEl;
    if (!this.activePopoverRowId) return;
    this.activePopoverRowId = null;
    this.activePopoverAnchorEl = null;
    if (this.popoverRefs) {
      this.popoverRefs.rootEl.classList.remove("is-open");
      this.popoverRefs.rootEl.setAttribute("aria-hidden", "true");
    }
    for (const ref of this.moodViewRefs) {
      ref.colorBtnEl.setAttribute("aria-expanded", "false");
      ref.dotBtnEl.setAttribute("aria-expanded", "false");
    }
    if (restoreFocus) anchor?.focus();
  }

  private syncPopoverWithActiveRow(options: { preserveHexInput?: boolean } = {}): void {
    const refs = this.popoverRefs;
    const activeId = this.activePopoverRowId;
    if (!refs || !activeId) return;
    const row = this.findMoodRow(activeId);
    if (!row) return;
    refs.titleTextEl.textContent = `${row.name.trim() || "未命名心情"} · 颜色`;
    const normalized = normalizeHexColor(row.color) ?? "#3e84e6";
    refs.nativeInputEl.value = normalized;
    if (!options.preserveHexInput) refs.hexInputEl.value = row.colorInput;
    const inputValid = normalizeHexColor(row.colorInput) !== null;
    refs.hexInputEl.classList.toggle("is-invalid", !inputValid);
    refs.errorEl.textContent = inputValid ? "" : MOOD_HEX_ERROR_MESSAGE;
    refs.errorEl.classList.toggle("is-visible", !inputValid);
    const currentNormalized = normalizeHexColor(row.colorInput) ?? row.color;
    for (const swatch of refs.swatchEls) {
      const color = normalizeHexColor(swatch.getAttribute("data-color"));
      const active = Boolean(color && color === currentNormalized);
      swatch.classList.toggle("is-active", active);
      swatch.setAttribute("aria-selected", active ? "true" : "false");
    }
  }

  private applyPopoverColor(rawColor: string): void {
    const row = this.findMoodRow(this.activePopoverRowId);
    if (!row) return;
    const normalized = normalizeHexColor(rawColor);
    if (!normalized) return;
    row.color = normalized;
    row.colorInput = normalized;
    if (this.popoverRefs) {
      this.popoverRefs.hexInputEl.value = normalized;
      this.popoverRefs.nativeInputEl.value = normalized;
    }
    const validation = this.syncMoodVisualsInPlace();
    void this.commitMoodEditor(validation);
  }

  private handlePopoverHexInput(): void {
    const refs = this.popoverRefs;
    const row = this.findMoodRow(this.activePopoverRowId);
    if (!refs || !row) return;
    const raw = refs.hexInputEl.value;
    row.colorInput = raw;
    const normalized = normalizeHexColor(raw);
    if (normalized) row.color = normalized;
    const validation = this.syncMoodVisualsInPlace({ preservePopoverHex: true });
    if (normalized) void this.commitMoodEditor(validation);
  }

  private handlePopoverHexBlur(): void {
    const refs = this.popoverRefs;
    const row = this.findMoodRow(this.activePopoverRowId);
    if (!refs || !row) return;
    const normalized = normalizeHexColor(row.colorInput);
    if (!normalized) return;
    row.color = normalized;
    row.colorInput = normalized;
    if (refs.hexInputEl.value !== normalized) refs.hexInputEl.value = normalized;
    const validation = this.syncMoodVisualsInPlace();
    void this.commitMoodEditor(validation);
  }

  private handlePopoverHexKeydown(event: KeyboardEvent): void {
    if (event.key !== "Enter") return;
    const refs = this.popoverRefs;
    const row = this.findMoodRow(this.activePopoverRowId);
    if (!refs || !row) return;
    const normalized = normalizeHexColor(row.colorInput);
    if (!normalized) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    row.color = normalized;
    row.colorInput = normalized;
    refs.hexInputEl.value = normalized;
    const validation = this.syncMoodVisualsInPlace();
    void this.commitMoodEditor(validation);
    this.closeColorPopover(true);
  }

  private positionPopover(anchorEl: HTMLElement): void {
    const refs = this.popoverRefs;
    if (!refs) return;
    const rect = typeof anchorEl.getBoundingClientRect === "function"
      ? anchorEl.getBoundingClientRect()
      : ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } as DOMRect);
    const win = this.getWindow();
    const viewportWidth = win && typeof win.innerWidth === "number" && win.innerWidth > 0 ? win.innerWidth : 1024;
    const viewportHeight = win && typeof win.innerHeight === "number" && win.innerHeight > 0 ? win.innerHeight : 768;
    const popW = refs.rootEl.offsetWidth || 248;
    const popH = refs.rootEl.offsetHeight || 176;
    const margin = 10;

    let left = rect.right - popW;
    if (left < margin) left = margin;
    if (left + popW > viewportWidth - margin) {
      left = Math.max(margin, viewportWidth - popW - margin);
    }

    let top = rect.bottom + 6;
    if (top + popH > viewportHeight - margin && rect.top - popH - 6 >= margin) {
      top = rect.top - popH - 6;
    } else if (top + popH > viewportHeight - margin) {
      top = Math.max(margin, viewportHeight - popH - margin);
    }

    refs.rootEl.style.left = `${Math.round(left)}px`;
    refs.rootEl.style.top = `${Math.round(top)}px`;
  }

  private getDocument(): Document | null {
    const owner = (this.containerEl as { ownerDocument?: Document | null } | null)?.ownerDocument;
    if (owner) return owner;
    return typeof document !== "undefined" ? document : null;
  }

  private getWindow(): Window | null {
    const doc = this.getDocument();
    const view = doc?.defaultView ?? null;
    if (view) return view;
    return typeof window !== "undefined" ? window : null;
  }

  private attachGlobalListeners(): void {
    if (this.attachedListeners.length > 0) this.detachGlobalListeners();
    const doc = this.getDocument();
    const win = this.getWindow();
    if (doc) {
      this.addGlobalListener(doc, "click", this.handleDocumentClick, false);
      this.addGlobalListener(doc, "keydown", this.handleDocumentKeydown, false);
    }
    if (win) {
      this.addGlobalListener(win, "resize", this.handleViewportChange, false);
      this.addGlobalListener(win, "scroll", this.handleViewportChange, true);
    }
  }

  private addGlobalListener(target: EventTarget, type: string, listener: EventListener, capture: boolean): void {
    target.addEventListener(type, listener, capture);
    this.attachedListeners.push({ target, type, listener, capture });
  }

  private detachGlobalListeners(): void {
    for (const entry of this.attachedListeners) {
      entry.target.removeEventListener(entry.type, entry.listener, entry.capture);
    }
    this.attachedListeners = [];
  }
}
