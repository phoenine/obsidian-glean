import { App, Notice, PluginSettingTab, Setting, normalizePath, setIcon } from "obsidian";
import type ZhaiZhaiPlugin from "./main";
import { BOOK_STATUS_OPTIONS, DEFAULT_BOOKS_FOLDER, DEFAULT_EXCERPTS_FOLDER } from "./constants";
import type { AiModelConfig, AiRuntime, AppLanguage, BookCardsMode, ZhaiZhaiSettings } from "./types";
import { testConnection } from "./services/ai/ai-transport";
import { AiEnableConfirmModal } from "./ui/ai-enable-confirm-modal";
import { AI_RUNTIME_LABELS, isAiRuntimeEnabled, validateAiBaseUrl } from "./utils/ai-config";
import { normalizeBookCardsMode } from "./utils/book-embed-logic";
import { normalizeFolderSetting, validateFolderPath } from "./utils/folder-path";
import { setLanguageFromSettings, t, type TranslationKey } from "./i18n";
import { statusOptions } from "./i18n/labels";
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
  runtime: "disabled",
  apiBaseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini"
};

/** 设置页 GitHub 加星入口固定指向项目仓库，不接受任何用户输入。 */
export const GITHUB_REPO_URL = "https://github.com/phoenine/obsidian-glean";
export const GITHUB_REPO_NAME = "phoenine/obsidian-glean";

const GITHUB_MARK_PATH = "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z";

export const DEFAULT_SETTINGS: ZhaiZhaiSettings = {
  language: "auto",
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
    language: normalizeLanguage(raw.language),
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

/** 界面语言只接受 auto / zh / en，非法或缺失回退 auto（跟随 Obsidian）。 */
function normalizeLanguage(value: unknown): AppLanguage {
  if (value === "auto" || value === "zh" || value === "en") return value;
  return DEFAULT_SETTINGS.language;
}

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: AppLanguage; labelKey: TranslationKey }> = Object.freeze([
  { value: "auto", labelKey: "settings.language.auto" },
  { value: "zh", labelKey: "settings.language.zh" },
  { value: "en", labelKey: "settings.language.en" }
]);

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

function isMoodNameError(rowError: string, trimmedName: string): boolean {
  if (!rowError) return false;
  return rowError.includes(t("settings.mood.errEmptyName"))
    || rowError.includes(t("settings.mood.errDuplicateName", { name: trimmedName }));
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
    this.renderGithubStarSection(containerEl);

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
    this.renderSectionHeading(containerEl, t("settings.section.general"));

    const languageSetting = new Setting(containerEl)
      .setName(t("settings.language.name"))
      .setDesc(t("settings.language.desc"))
      .addDropdown((dropdown) => {
        dropdown.selectEl.addClass("zz-language-select");
        for (const option of LANGUAGE_OPTIONS) {
          dropdown.addOption(option.value, t(option.labelKey));
        }
        dropdown.setValue(this.plugin.settings.language);
        dropdown.onChange(async (value) => {
          const nextLanguage: AppLanguage = value === "zh" || value === "en" ? value : "auto";
          if (this.plugin.settings.language === nextLanguage) return;
          this.plugin.settings.language = nextLanguage;
          await this.plugin.saveSettings();
          // 兜底同步：确保 locale 与刚保存的语言设置一致后再重绘设置页。
          setLanguageFromSettings(this.plugin.settings);
          this.display();
        });
      });
    languageSetting.settingEl.addClass("zz-setting-language");

    const booksSetting = new Setting(containerEl)
      .setName(t("settings.booksFolder.name"))
      .setDesc(t("settings.booksFolder.desc"))
      .addText((text) => {
        text.inputEl.addClass("zz-folder-input", "zz-books-folder-input");
        text
          .setPlaceholder(t("settings.booksFolder.placeholder"))
          .setValue(this.plugin.settings.booksFolder)
          .onChange(async (value) => {
            const result = validateFolderPath(value);
            if (!result.ok) {
              new Notice(t("settings.booksFolder.invalid", { error: result.error }));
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
      .setName(t("settings.excerptsFolder.name"))
      .setDesc(t("settings.excerptsFolder.desc"))
      .addText((text) => {
        text.inputEl.addClass("zz-folder-input", "zz-excerpts-folder-input");
        text
          .setPlaceholder(t("settings.excerptsFolder.placeholder"))
          .setValue(this.plugin.settings.excerptsFolder)
          .onChange(async (value) => {
            const result = validateFolderPath(value);
            if (!result.ok) {
              new Notice(t("settings.excerptsFolder.invalid", { error: result.error }));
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
    this.renderSectionHeading(containerEl, t("settings.section.capture"));

    const statusSetting = new Setting(containerEl)
      .setName(t("settings.status.name"))
      .setDesc(t("settings.status.desc"))
      .addDropdown((dropdown) => {
        dropdown.selectEl.addClass("zz-default-status-select");
        for (const option of statusOptions()) {
          dropdown.addOption(option.value, option.label);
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
    // 文案键（见 src/i18n）：心情选项 / 添加心情 / 恢复默认。
    const head = parent.createDiv({ cls: "setting-item zz-mood-setting-head" });
    const info = head.createDiv({ cls: "setting-item-info" });
    info.createDiv({ cls: "setting-item-name", text: t("settings.mood.name") });
    info.createDiv({
      cls: "setting-item-description",
      text: t("settings.mood.desc")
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
    this.renderSectionHeading(containerEl, t("settings.section.ai"));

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
      .setName(t("settings.ai.runtime.name"))
      .setDesc(t("settings.ai.runtime.desc"))
      .addDropdown((dropdown) => {
        dropdown.selectEl.addClass("zz-ai-runtime-select");
        dropdown.addOption("openai-compatible", AI_RUNTIME_LABELS["openai-compatible"]);
        dropdown.addOption("ollama", AI_RUNTIME_LABELS["ollama"]);
        dropdown.addOption("lm-studio", AI_RUNTIME_LABELS["lm-studio"]);
        dropdown.addOption("disabled", AI_RUNTIME_LABELS["disabled"]);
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
      text: t("settings.ai.disabledHint")
    });

    const baseUrlSetting = new Setting(containerEl)
      .setName(t("settings.ai.baseUrl.name"))
      .setDesc(t("settings.ai.baseUrl.desc"))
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
      .setName(t("settings.ai.apiKey.name"))
      .setDesc(t("settings.ai.apiKey.desc"))
      .addText((text) => {
        apiKeyInputEl = text.inputEl;
        text.inputEl.type = "password";
        text.inputEl.addClass("zz-mono-input", "zz-secret-input");
        text
          .setPlaceholder(t("settings.ai.apiKey.placeholder"))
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
            "aria-label": t("settings.ai.apiKey.show"),
            "aria-pressed": "false",
            title: t("settings.ai.apiKey.show")
          }
        });
        setIcon(toggleBtn, "eye");
        let visible = false;
        toggleBtn.addEventListener("click", () => {
          if (toggleBtn.disabled) return;
          visible = !visible;
          text.inputEl.type = visible ? "text" : "password";
          const label = visible ? t("settings.ai.apiKey.hide") : t("settings.ai.apiKey.show");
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
      .setName(t("settings.ai.model.name"))
      .setDesc(t("settings.ai.model.desc"))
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
        new Notice(t("settings.ai.test.cannotTest", { error: validation.error }));
        apiBaseUrlInputEl?.focus();
        return;
      }
      setBaseUrlError("");
      if (apiBaseUrlInputEl) apiBaseUrlInputEl.value = validation.value;
      const config = { ...this.plugin.settings.aiModel, apiBaseUrl: validation.value };
      aiTestBusy = true;
      if (testButtonEl) {
        testButtonEl.disabled = true;
        testButtonEl.textContent = t("settings.ai.test.testing");
        testButtonEl.setAttribute("aria-busy", "true");
      }
      if (testResultEl) {
        testResultEl.textContent = t("settings.ai.test.inProgress");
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
          testButtonEl.textContent = t("settings.ai.test.button");
          testButtonEl.removeAttribute("aria-busy");
        }
        syncAiDisabledState();
      }
    };

    const testSetting = new Setting(containerEl)
      .setName(t("settings.ai.test.name"))
      .setDesc(t("settings.ai.test.desc"))
      .addButton((button) => {
        testButtonEl = button.buttonEl;
        button.buttonEl.addClass("zz-ai-test-btn");
        button
          .setButtonText(t("settings.ai.test.button"))
          .setTooltip(t("settings.ai.test.tooltip"))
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
    leftEl.createSpan({ cls: "setting-item-name", text: t("settings.section.advanced") });
    summaryEl.createSpan({ cls: "zz-collapsible-meta", text: t("settings.advanced.meta") });
    detailsEl.addEventListener("toggle", () => {
      summaryEl.setAttribute("aria-expanded", detailsEl.hasAttribute("open") ? "true" : "false");
    });

    const bodyEl = detailsEl.createDiv({ cls: "zz-collapsible-body" });

    const dataviewSetting = new Setting(bodyEl)
      .setName(t("settings.advanced.bookCards.name"))
      .setDesc(t("settings.advanced.bookCards.desc"));
    dataviewSetting.settingEl.addClass("zz-setting-book-wall");
    const dataviewHintEl = dataviewSetting.infoEl.createDiv({
      cls: "setting-item-description zz-book-cards-hint",
      text: t("settings.advanced.bookCards.dataviewHint")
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
      dropdown.addOption("embed", t("settings.advanced.bookCards.embed"));
      dropdown.addOption("none", t("settings.advanced.bookCards.none"));
      dropdown.addOption("dataviewjs", t("settings.advanced.bookCards.dataviewjs"));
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
      .setName(t("settings.advanced.brackets.name"))
      .setDesc(t("settings.advanced.brackets.desc"))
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

  /**
   * 设置页底部的 GitHub 加星支持区：固定仓库地址，不收集任何信息，
   * 仅在用户点击链接时通过默认浏览器打开，不在打开设置页时自动跳转。
   */
  private renderGithubStarSection(containerEl: HTMLElement): void {
    const sectionEl = containerEl.createDiv({ cls: "zz-github-star" });
    const cardEl = sectionEl.createDiv({ cls: "zz-github-star-card" });

    const markEl = cardEl.createSpan({ cls: "zz-github-star-mark", attr: { "aria-hidden": "true" } });
    this.renderGithubMark(markEl);

    cardEl.createEl("p", {
      cls: "zz-github-star-text",
      text: t("settings.githubStar.body")
    });
    cardEl.createSpan({
      cls: "zz-github-star-repo",
      text: GITHUB_REPO_NAME
    });

    const linkEl = cardEl.createEl("a", {
      cls: "zz-github-star-button",
      attr: {
        href: GITHUB_REPO_URL,
        target: "_blank",
        rel: "noopener noreferrer",
        "aria-label": t("settings.githubStar.buttonAria"),
        title: t("settings.githubStar.buttonAria")
      }
    });
    const linkIconEl = linkEl.createSpan({ cls: "zz-github-star-button-icon", attr: { "aria-hidden": "true" } });
    this.renderGithubMark(linkIconEl);
    linkEl.createSpan({ cls: "zz-github-star-button-label", text: t("settings.githubStar.button") });

    linkEl.addEventListener("click", (event) => {
      const win = this.getWindow();
      // 没有 window.open 时交给原生 <a target="_blank"> 处理。
      if (!win || typeof win.open !== "function") return;
      event.preventDefault();
      win.open(GITHUB_REPO_URL, "_blank", "noopener,noreferrer");
    });
  }

  /** 内联 GitHub Mark SVG：跟随 currentColor 主题色，不依赖外链图片或额外图标名。 */
  private renderGithubMark(parentEl: HTMLElement): void {
    const svgEl = parentEl.createSvg("svg", {
      cls: "zz-github-mark",
      attr: {
        viewBox: "0 0 16 16",
        width: "16",
        height: "16",
        fill: "currentColor",
        "aria-hidden": "true",
        focusable: "false"
      }
    });
    svgEl.createSvg("path", {
      attr: {
        d: GITHUB_MARK_PATH
      }
    });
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
      attr: { role: "list", "aria-label": t("settings.mood.listAria") }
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
    addBtn.createSpan({ text: t("settings.mood.add") });
    addBtn.addEventListener("click", () => {
      void this.addMoodRow();
    });

    const resetBtn = actionsLeft.createEl("button", {
      cls: "zz-mood-action-btn is-ghost zz-mood-reset-btn",
      attr: { type: "button" }
    });
    const resetIcon = resetBtn.createSpan({ cls: "zz-mood-action-icon", attr: { "aria-hidden": "true" } });
    setIcon(resetIcon, "rotate-ccw");
    resetBtn.createSpan({ text: t("settings.mood.reset") });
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
        title: t("settings.mood.chooseColorTitle"),
        "aria-label": t("settings.mood.changeColorAria", {
          name: row.name.trim() || t("common.unnamedMood")
        })
      }
    });
    dotBtnEl.createSpan({ cls: "zz-mood-dot zz-mood-themed", attr: { "aria-hidden": "true" } });

    const nameInputEl = rowEl.createEl("input", {
      cls: "zz-mood-name-input",
      attr: {
        type: "text",
        placeholder: t("settings.mood.namePlaceholder"),
        "aria-label": t("settings.mood.nameAria", { index: index + 1 })
      }
    });
    nameInputEl.value = row.name;

    const colorBtnEl = rowEl.createEl("button", {
      cls: "zz-mood-color-btn",
      attr: {
        type: "button",
        "aria-haspopup": "dialog",
        "aria-expanded": "false",
        title: t("settings.mood.chooseColorTitle"),
        "aria-label": t("settings.mood.setColorAria", { color: row.colorInput })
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
      attr: { "aria-label": t("settings.mood.previewBoxAria") }
    });
    const header = previewBox.createDiv({ cls: "zz-mood-preview-header" });
    header.createSpan({ cls: "zz-mood-preview-label", text: t("settings.mood.previewLabel") });
    this.moodPreviewPillsEl = header.createDiv({
      cls: "zz-mood-preview-pills",
      attr: { role: "tablist", "aria-label": t("settings.mood.previewPillsAria") }
    });

    const cardEl = previewBox.createDiv({ cls: "zz-mood-preview-card zz-mood-themed" });
    const top = cardEl.createDiv({ cls: "zz-mood-preview-top" });
    const tagEl = top.createSpan({ cls: "zz-mood-preview-tag zz-mood-themed" });
    tagEl.createSpan({ cls: "zz-mood-preview-tag-dot", attr: { "aria-hidden": "true" } });
    this.moodPreviewTagLabelEl = tagEl.createSpan({ cls: "zz-mood-preview-tag-label" });
    top.createSpan({ cls: "zz-mood-preview-meta", text: t("settings.mood.previewMeta") });
    cardEl.createEl("p", {
      cls: "zz-mood-preview-quote",
      text: t("settings.mood.previewQuote")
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
          title: t("settings.mood.previewPillTitle", {
            name: row.name.trim() || t("common.unnamedMood")
          })
        }
      });
      applyMoodPaletteVars(pill, palette);
      if (row.id === activeRow?.id) pill.classList.add("is-active");
      pill.createSpan({ cls: "zz-mood-preview-pill-dot", attr: { "aria-hidden": "true" } });
      pill.createSpan({ text: row.name.trim() || t("common.unnamed") });
      pill.addEventListener("click", () => {
        this.selectPreviewMood(row.id);
      });
    }

    if (!activeRow) return;
    const activePalette = getMoodPalettePair(activeRow.name, normalizeHexColor(activeRow.color) ?? "#3e84e6");
    applyMoodPaletteVars(cardEl, activePalette);
    tagLabelEl.textContent = activeRow.name.trim() || t("common.unnamed");
  }

  private validateMoodEditorRows(): ReturnType<typeof validateMoodRows> {
    return validateMoodRows(this.moodRows.map((row) => ({ name: row.name, color: row.colorInput })));
  }

  private syncMoodVisualsInPlace(options: { preservePopoverHex?: boolean } = {}): ReturnType<typeof validateMoodRows> {
    const validation = this.validateMoodEditorRows();
    this.updateMoodRowsVisuals(validation);
    this.syncPopoverWithActiveRow({ preserveHexInput: options.preservePopoverHex });
    this.renderMoodPreview();
    if (this.moodCountEl) {
      this.moodCountEl.textContent = t("settings.mood.count", { count: this.moodRows.length });
    }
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
      const nameInvalid = isMoodNameError(rowError, row.name.trim());
      const colorInvalid = normalizeHexColor(row.colorInput) === null;
      ref.nameInputEl.classList.toggle("is-invalid", nameInvalid);
      ref.nameInputEl.setAttribute("aria-invalid", nameInvalid ? "true" : "false");
      ref.colorBtnEl.classList.toggle("is-invalid", colorInvalid);
      ref.colorBtnEl.setAttribute("aria-invalid", colorInvalid ? "true" : "false");

      const expanded = this.activePopoverRowId === row.id ? "true" : "false";
      ref.colorBtnEl.setAttribute("aria-expanded", expanded);
      ref.dotBtnEl.setAttribute("aria-expanded", expanded);
      ref.colorBtnEl.setAttribute("aria-label", t("settings.mood.setColorAria", { color: row.colorInput || normalized }));
      ref.dotBtnEl.setAttribute("aria-label", t("settings.mood.changeColorAria", {
        name: row.name.trim() || t("common.unnamedMood")
      }));

      ref.errorEl.textContent = rowError;
      ref.errorEl.classList.toggle("is-visible", Boolean(rowError));
      ref.itemEl.classList.toggle("is-selected", this.previewMoodId === row.id);

      const deleteDisabled = this.moodRows.length <= 1;
      ref.deleteBtnEl.disabled = deleteDisabled;
      const deleteLabel = t("settings.mood.deleteAria", {
        name: row.name.trim() || t("common.unnamed")
      });
      const deleteTitle = deleteDisabled ? t("settings.mood.keepOne") : deleteLabel;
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
      this.moodStatusHintEl.textContent = t("settings.mood.needFix", { count: errorCount });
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
    this.showTransientHint(t("settings.mood.resetDone"), "success");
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
        "aria-label": t("settings.mood.popoverAria"),
        "aria-hidden": "true"
      }
    });
    const titleEl = rootEl.createDiv({ cls: "zz-color-popover-title" });
    const titleTextEl = titleEl.createSpan({
      cls: "zz-color-popover-title-text",
      text: t("settings.mood.popoverTitle")
    });
    titleEl.createSpan({
      cls: "zz-color-popover-title-meta",
      text: t("settings.mood.popoverMeta", { count: MOOD_COLOR_SWATCHES.length })
    });

    const swatchesEl = rootEl.createDiv({
      cls: "zz-color-popover-swatches",
      attr: { role: "listbox", "aria-label": t("settings.mood.swatchesAria") }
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
          title: t("settings.mood.swatchAria", { color }),
          "aria-label": t("settings.mood.swatchAria", { color })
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
      attr: { title: t("settings.mood.nativePickerTitle") }
    });
    const nativeInputEl = nativeWrap.createEl("input", {
      cls: "zz-color-native-input",
      attr: { type: "color", "aria-label": t("settings.mood.nativePickerAria") }
    });
    const hexInputEl = customEl.createEl("input", {
      cls: "zz-color-hex-input",
      attr: {
        type: "text",
        maxlength: "9",
        spellcheck: "false",
        placeholder: "#3e84e6",
        "aria-label": t("settings.mood.hexInputAria")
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
    refs.titleTextEl.textContent = t("settings.mood.popoverActiveTitle", {
      name: row.name.trim() || t("common.unnamedMood")
    });
    const normalized = normalizeHexColor(row.color) ?? "#3e84e6";
    refs.nativeInputEl.value = normalized;
    if (!options.preserveHexInput) refs.hexInputEl.value = row.colorInput;
    const inputValid = normalizeHexColor(row.colorInput) !== null;
    refs.hexInputEl.classList.toggle("is-invalid", !inputValid);
    refs.errorEl.textContent = inputValid ? "" : t("settings.mood.hexError");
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
