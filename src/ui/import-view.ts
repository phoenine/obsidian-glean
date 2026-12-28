/**
 * P3 高亮导入站内全画布视图：
 * 5 步向导（选择来源 → 读取与校验 → 书目匹配 → 数据预览与确认 → 批量进度与结果）
 * + 账本管理视图（已忽略/已删除记录、书目关联与导入历史）。
 * 复用拾墨既有绿系 / 深色 tokens 与三档 Container Query 响应式，不新增左侧边栏。
 */
import { Notice, setIcon } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import { DEFAULT_EXCERPT_FILE_PREFIX, DEFAULT_EXCERPTS_FOLDER } from "../constants";
import { ImportConfirmModal } from "./import-confirm-modal";
import type { TauriViewAccessStatus } from "../services/tauriview-reader";
import {
  collectIgnoredBookNames,
  filterIgnoredRecords,
  ignoredReasonLabel
} from "../utils/import-ledger";
import { summarizeQuote } from "../utils/import-normalize";
import { matchKeyForBook, normalizeBookKey } from "../utils/book-key";
import {
  buildMatchingBookBuckets,
  buildPreviewBookSections,
  computeQuoteDiffParts,
  computeQuoteReplaceDiff,
  defaultExpandedPreviewBookIds,
  describeImportLedgerWork,
  evaluateImportConfirmation,
  evaluateMatchingNextGate,
  mergeInsightText,
  mergeQuoteText,
  resolveOverlapDecision,
  sortPerBookResultsForDisplay
} from "../utils/import-preview";
import {
  buildAuthorHintFor,
  canRememberSkipBook,
  computeExistingSourcesForBook,
  countPendingBooks,
  hasSourceTag,
  newBookNameError,
  presentCandidateButtons
} from "../utils/book-match";
import { renderInsightRich } from "../utils/insight-markdown";
import {
  importSourceBookTag,
  importSourceLabel,
  type ClassifiedImportItem,
  type ImportBookCandidate,
  type ImportBookGroup,
  type ImportCheck,
  type ImportExecutionProgress,
  type ImportExecutionResult,
  type ImportIgnoredRecord,
  type ImportMergeDecision,
  type ImportParsedItem,
  type ImportParseResult,
  type ImportPreview,
  type ImportPreviewSummary,
  type ImportSource,
  type MatchBook
} from "../utils/import-types";
import type { Book } from "../types";
import {
  APPLE_TMP_COPY_DIR,
  buildAppleManualCopyCommand,
  type AppleAccessStatus
} from "../utils/apple-access";

export type ImportReturnMode = "books" | "excerpts" | "explore" | "stats";
export type ImportWorkspaceTab = "wizard" | "ledger";

type WizardStep = 1 | 2 | 3 | 4 | 5;
type ExecState = "idle" | "running" | "cancelled" | "done";
type LedgerTab = "ignored" | "mappings";

export interface ImportWorkspaceHost {
  plugin: ZhaiZhaiPlugin;
  requestRender(): void;
  openBook(bookKey: string, bookPath?: string): void;
  returnTo(mode: ImportReturnMode): void;
}

interface WorkspaceState {
  view: ImportWorkspaceTab;
  returnMode: ImportReturnMode;
  step: WizardStep;
  source: ImportSource | null;
  busy: boolean;
  parseResult: ImportParseResult | null;
  validationChecks: ImportCheck[];
  validationError: string | null;
  previewError: string | null;
  groups: ImportBookGroup[];
  classified: ClassifiedImportItem[];
  summary: ImportPreviewSummary | null;
  plannedPaths: Record<string, string>;
  mergeDecisions: Record<string, ImportMergeDecision>;
  autoMatchedExpanded: boolean;
  deferredItemsExpanded: boolean;
  skippedGroupsExpanded: boolean;
  summaryDetailsExpanded: boolean;
  editingNewBookId: string | null;
  previewExpandedBookIds: string[];
  execState: ExecState;
  execProgress: ImportExecutionProgress;
  lastResult: ImportExecutionResult | null;
  execError: string | null;
  ledgerTab: LedgerTab;
  ledgerSourceFilter: "all" | ImportSource;
  ledgerBookFilter: string;
  ledgerSearch: string;
  appleStatus: AppleAccessStatus | null;
  appleStatusLoading: boolean;
  appleReadMode: "auto" | "manual";
  tauriviewStatus: TauriViewAccessStatus | null;
  tauriviewStatusLoading: boolean;
  tauriviewReadMode: "auto" | "manual";
  tauriviewCustomDir: string;
}

function initialState(): WorkspaceState {
  return {
    view: "wizard",
    returnMode: "books",
    step: 1,
    source: null,
    busy: false,
    parseResult: null,
    validationChecks: [],
    validationError: null,
    previewError: null,
    groups: [],
    classified: [],
    summary: null,
    plannedPaths: {},
    mergeDecisions: {},
    autoMatchedExpanded: false,
    deferredItemsExpanded: false,
    skippedGroupsExpanded: false,
    summaryDetailsExpanded: false,
    editingNewBookId: null,
    previewExpandedBookIds: [],
    execState: "idle",
    execProgress: { done: 0, total: 0, currentLabel: "", recentLogs: [] },
    lastResult: null,
    execError: null,
    ledgerTab: "ignored",
    ledgerSourceFilter: "all",
    ledgerBookFilter: "all",
    ledgerSearch: "",
    appleStatus: null,
    appleStatusLoading: false,
    appleReadMode: "auto",
    tauriviewStatus: null,
    tauriviewStatusLoading: false,
    tauriviewReadMode: "auto",
    tauriviewCustomDir: ""
  };
}

export class ImportWorkspace {
  private state: WorkspaceState = initialState();
  private booksCache: Book[] = [];
  private cancelRequested = false;
  private lastProgressRenderAt = 0;

  constructor(private host: ImportWorkspaceHost) {}

  /** 进入导入视图（向导或账本），保留当前向导进度。 */
  open(view: ImportWorkspaceTab, returnMode?: ImportReturnMode): void {
    if (returnMode) this.state.returnMode = returnMode;
    this.state.view = view;
  }

  /** 视图关闭时中止仍在排队的批量写入（已完成卡片保留）。 */
  dispose(): void {
    this.cancelRequested = true;
  }

  private refreshBooks(): void {
    this.booksCache = this.host.plugin.books.listBooks();
  }

  private bookByKey(bookKey: string | undefined): Book | undefined {
    const key = normalizeBookKey(bookKey);
    if (!key) return undefined;
    return this.booksCache.find(
      (book) => matchKeyForBook(book) === key || normalizeBookKey(book.bookKey) === key
    );
  }

  private matchBooks(): MatchBook[] {
    return this.booksCache.map((book) => ({
      bookKey: matchKeyForBook(book),
      name: book.name,
      author: book.author,
      source: book.source,
      excerptCount: book.excerptCount,
      path: book.path
    }));
  }

  private requestRender(): void {
    this.host.requestRender();
  }

  private excerptsFolderLabel(): string {
    const raw = this.host.plugin?.settings?.excerptsFolder;
    const folder = typeof raw === "string" && raw.trim()
      ? raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
      : DEFAULT_EXCERPTS_FOLDER;
    return `${folder}/`;
  }

  private applyProgress(progress: ImportExecutionProgress): void {
    this.state.execProgress = progress;
    const now = Date.now();
    if (progress.done === 0 || progress.done >= progress.total || now - this.lastProgressRenderAt >= 60) {
      this.lastProgressRenderAt = now;
      this.requestRender();
    }
  }

  render(stage: HTMLElement): void {
    this.refreshBooks();
    const shell = stage.createDiv({ cls: "zz-imp-shell" });
    this.renderHeadbar(shell);
    if (this.state.view === "ledger") {
      this.renderLedgerView(shell);
    } else {
      this.renderStepper(shell);
      this.renderStep(shell);
    }
  }

  /* ============================ 通用 DOM 辅助 ============================ */

  private icon(parent: HTMLElement, icon: string, cls = "zz-icon"): HTMLElement {
    const span = parent.createSpan({ cls });
    setIcon(span, icon);
    return span;
  }

  private button(
    parent: HTMLElement,
    label: string,
    options: {
      icon?: string;
      cls?: string;
      title?: string;
      disabled?: boolean;
      onClick?: (event: MouseEvent) => void;
    } = {}
  ): HTMLButtonElement {
    const classes = ["zz-btn", options.cls ?? ""].filter(Boolean).join(" ");
    const button = parent.createEl("button", {
      cls: classes,
      attr: { type: "button" }
    });
    if (options.title) button.title = options.title;
    if (options.icon) {
      const iconSpan = button.createSpan({ cls: "zz-btn-icon" });
      setIcon(iconSpan, options.icon);
    }
    button.createSpan({ cls: "zz-btn-label", text: label });
    if (options.disabled) button.disabled = true;
    if (options.onClick) button.addEventListener("click", options.onClick);
    return button;
  }

  private tagPill(parent: HTMLElement, label: string, tone: "" | "is-ok" | "is-warn" | "is-danger" | "is-info" = ""): HTMLSpanElement {
    return parent.createSpan({ cls: `zz-imp-tag-pill ${tone}`.trim(), text: label });
  }

  private bindTextInput(
    input: HTMLInputElement | HTMLTextAreaElement,
    onCommit: (value: string) => void
  ): void {
    let composing = false;
    input.addEventListener("compositionstart", () => {
      composing = true;
    });
    input.addEventListener("compositionend", () => {
      composing = false;
      onCommit(input.value);
    });
    input.addEventListener("input", () => {
      if (!composing) onCommit(input.value);
    });
  }

  /* ============================ 顶部标题栏 / 步骤条 ============================ */

  private renderHeadbar(shell: HTMLElement): void {
    const summary = this.host.plugin.imports.summary();
    const headbar = shell.createDiv({ cls: "zz-imp-headbar" });
    const left = headbar.createDiv({ cls: "zz-imp-headbar-left" });
    const returnLabels: Record<ImportReturnMode, string> = {
      books: "返回书架",
      excerpts: "返回全部摘抄",
      explore: "返回心情与标签",
      stats: "返回统计"
    };
    this.button(left, returnLabels[this.state.returnMode], {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      onClick: () => {
        if (this.state.execState === "running") this.cancelRequested = true;
        this.host.returnTo(this.state.returnMode);
      }
    });
    const titleGroup = left.createDiv({ cls: "zz-imp-title-group" });
    titleGroup.createEl("h1", {
      cls: "zz-imp-page-title",
      text: this.state.view === "ledger" ? "已忽略与导入账本管理" : "高亮导入"
    });
    const schemaPill = titleGroup.createSpan({ cls: "zz-imp-pill-schema" });
    this.icon(schemaPill, "shield-check", "zz-imp-inline-icon");
    schemaPill.createSpan({ text: "零 Schema 变更 · 账本存插件目录" });

    const right = headbar.createDiv({ cls: "zz-imp-headbar-right" });
    if (this.state.view === "ledger") {
      this.button(right, "返回导入向导", {
        icon: "download",
        cls: "zz-btn-sm zz-btn-primary",
        onClick: () => {
          this.state.view = "wizard";
          this.requestRender();
        }
      });
    } else {
      const ledgerBtn = right.createEl("button", {
        cls: "zz-btn zz-btn-sm zz-imp-ledger-btn",
        attr: { type: "button" }
      });
      const iconSpan = ledgerBtn.createSpan({ cls: "zz-btn-icon" });
      setIcon(iconSpan, "history");
      ledgerBtn.createSpan({ cls: "zz-btn-label", text: "已忽略与导入记录" });
      ledgerBtn.createSpan({ cls: "zz-imp-count-chip", text: String(summary.ignoredCount) });
      ledgerBtn.addEventListener("click", () => {
        this.state.view = "ledger";
        this.requestRender();
      });
    }
  }

  private renderStepper(shell: HTMLElement): void {
    const steps: { num: WizardStep; label: string }[] = [
      { num: 1, label: "选择来源" },
      { num: 2, label: "读取与校验" },
      { num: 3, label: "书目匹配" },
      { num: 4, label: "数据预览" },
      { num: 5, label: "导入结果" }
    ];
    const stepper = shell.createDiv({ cls: "zz-imp-stepper", attr: { role: "navigation", "aria-label": "导入步骤" } });
    steps.forEach((step, index) => {
      const isCurrent = this.state.step === step.num;
      const isDone = this.state.step > step.num;
      const clickable = isDone && this.state.execState !== "running" && !this.state.busy;
      const button = stepper.createEl("button", {
        cls: `zz-imp-step${isCurrent ? " is-current" : ""}${isDone ? " is-done" : ""}${clickable ? " is-clickable" : ""}`,
        attr: { type: "button" }
      });
      if (!clickable) button.disabled = true;
      const num = button.createSpan({ cls: "zz-imp-step-num" });
      if (isDone) setIcon(num, "check");
      else num.textContent = String(step.num);
      button.createSpan({ text: step.label });
      if (clickable) {
        button.addEventListener("click", () => {
          if (this.state.step === 5 && (step.num === 3 || step.num === 4)) {
            void this.recomputePreviewForNavigation(step.num === 4 ? 4 : 3);
            return;
          }
          if (step.num === 4) this.resetPreviewExpansion();
          this.state.step = step.num;
          this.requestRender();
        });
      }
      if (index < steps.length - 1) {
        stepper.createSpan({ cls: "zz-imp-step-sep", text: "›" });
      }
    });
  }

  private renderStep(shell: HTMLElement): void {
    if (this.state.step === 1) this.renderStep1(shell);
    else if (this.state.step === 2) this.renderStep2(shell);
    else if (this.state.step === 3) this.renderStep3(shell);
    else if (this.state.step === 4) this.renderStep4(shell);
    else this.renderStep5(shell);
  }

  /* ============================ Step 1：选择来源 ============================ */

  private renderStep1(shell: HTMLElement): void {
    const summary = this.host.plugin.imports.summary();
    const intro = shell.createDiv({ cls: "zz-imp-intro-head" });
    intro.createEl("h2", { text: "选择要导入的高亮来源" });
    intro.createEl("p", {
      text: "严格 Local-first：默认只增不改，重复导入不覆盖 Obsidian 内的笔记修改；跨源合并需在预览中逐条确认，默认保留现有原文并只追加批注，扩展/替换原文必须显式确认；已删除卡片自动记入墓碑、不复活。"
    });

    const grid = shell.createDiv({ cls: "zz-imp-source-grid" });
    this.renderSourceCard(grid, "kindle");
    this.renderSourceCard(grid, "apple");
    this.renderSourceCard(grid, "tauriview");

    const notice = shell.createDiv({ cls: "zz-imp-notice-bar" });
    this.icon(notice, "info");
    const noticeBody = notice.createDiv();
    const strong = noticeBody.createEl("strong", { text: "当前版本范围说明：" });
    strong.insertAdjacentText("afterend", "支持 Kindle（My Clippings.txt）、Apple Books（macOS EPUB 只读副本）与 TauriView（本机 JSON 书库）；当同一本书来自多个阅读器时，自动映射到同一本书并在预览阶段引导确认合并，可在书目匹配中取消向既有书追加来源标记；合并默认只追加批注、保留现有原文，替换/扩展原文与更新现有卡片均需显式确认，绝不静默覆盖 Obsidian 内已有修改。微信读书（WeRead）、Readwise CSV 暂缓支持。");

    const banner = shell.createDiv({ cls: "zz-imp-ledger-banner" });
    const stats = banner.createDiv({ cls: "zz-imp-ledger-stats" });
    this.renderLedgerStat(stats, "账本位置（不写入 Vault）", "插件目录 / import-state.json", true);
    this.renderLedgerStat(stats, "累计已导入", `${summary.totalActive} 条`, true);
    this.renderLedgerStat(stats, "已记忆书目映射", `${summary.mappingCount} 本`);
    this.renderLedgerStat(stats, "已忽略 / 已删除", `${summary.ignoredCount} 条`);
    if (summary.lastRun) {
      this.renderLedgerStat(
        stats,
        "最近一次导入",
        `${summary.lastRun.at} · ${importSourceLabel(summary.lastRun.source)}`
      );
    }
    this.button(banner, "管理已忽略与导入记录", {
      icon: "history",
      cls: "zz-btn-sm",
      onClick: () => {
        this.state.view = "ledger";
        this.requestRender();
      }
    });
    if (summary.loadError) {
      const errorBar = shell.createDiv({ cls: "zz-imp-notice-bar is-danger" });
      this.icon(errorBar, "alert-triangle");
      const body = errorBar.createDiv();
      body.createEl("strong", { text: "导入账本不可用：" });
      body.createSpan({ text: `${summary.loadError}。为避免覆盖损坏的账本文件，导入与账本写操作已暂停。` });
    }
  }

  private renderLedgerStat(parent: HTMLElement, label: string, value: string, accent = false): void {
    const stat = parent.createDiv({ cls: "zz-imp-ledger-stat" });
    stat.createSpan({ cls: "zz-imp-ledger-stat-label", text: label });
    stat.createSpan({
      cls: `zz-imp-ledger-stat-val${accent ? " is-accent" : ""}`,
      text: value
    });
  }

  private renderSourceCard(parent: HTMLElement, source: ImportSource): void {
    const isApple = source === "apple";
    const isTauriView = source === "tauriview";
    const appleUnsupported = isApple && !this.host.plugin.imports.isAppleImportSupported();
    const card = parent.createDiv({
      cls: `zz-imp-source-card${appleUnsupported ? " is-disabled" : ""}`,
      attr: { role: "button", tabindex: appleUnsupported ? "-1" : "0" }
    });
    const head = card.createDiv({ cls: "zz-imp-source-head" });
    const iconBox = head.createDiv({
      cls: `zz-imp-source-icon${isApple ? " is-apple" : isTauriView ? " is-tauriview" : ""}`
    });
    setIcon(iconBox, isApple ? "book-copy" : isTauriView ? "book-open-text" : "file-text");
    const headText = head.createDiv();
    headText.createDiv({
      cls: "zz-imp-source-title",
      text: isApple
        ? "Apple Books 本地高亮（macOS）"
        : isTauriView
          ? "TauriView 本地书库"
          : "Kindle 本地文件（My Clippings.txt）"
    });
    headText.createDiv({
      cls: "zz-imp-source-sub",
      text: isApple
        ? "授权自动读取原库，或手动副本 / 复制命令只读解析 · 仅限 EPUB"
        : isTauriView
          ? "自动探测本机 JSON 书库，或手动选择 books 目录 / JSON 文件"
          : "通过 USB 从 Kindle 复制到电脑的剪贴文本"
    });

    const bullets = card.createEl("ul", { cls: "zz-imp-source-bullets" });
    const bulletTexts = isApple
      ? [
          "基于稳定注解 ID 去重，支持划线正文与关联笔记导入",
          "支持授权自动读取：按系统设置授予 Apple Books 数据访问权限（原库只读不改）",
          "也支持手动副本 / 复制命令（无需授权，只读副本；不触发下载或 DRM）"
        ]
      : isTauriView
        ? [
            "只读扫描 library.json 与 *.annotations.json，自动导入全部高亮与批注",
            "天然携带书目与标注 UUID，兼容历史 TauriView 导出卡片防重",
            "跨源同一本书自动映射，相同/相似摘抄在预览页确认合并批注"
          ]
        : [
            "支持中英文标注与笔记，同一位置多条笔记自动合并写入 insight",
            "基于书名/作者指纹与正文哈希去重，自动合并重叠位置高亮",
            "阿拉伯数字页码自动填入 page；书签与截断条目透明跳过"
          ];
    for (const bulletText of bulletTexts) {
      const li = bullets.createEl("li");
      li.createSpan({ cls: "zz-imp-bullet-dot" });
      li.createSpan({ text: bulletText });
    }

    const tags = card.createDiv({ cls: "zz-imp-source-tags" });
    if (isApple) {
      this.tagPill(tags, "仅支持 EPUB 划线/笔记", "is-info");
      this.tagPill(tags, "不含 PDF / 书签 / 阅读位置", "is-warn");
      if (appleUnsupported) this.tagPill(tags, "仅 macOS 桌面端可用", "is-danger");
    } else if (isTauriView) {
      this.tagPill(tags, "只读本机 JSON", "is-ok");
      this.tagPill(tags, "自动探测 + 手动选目录", "is-info");
      this.tagPill(tags, "支持跨源合并", "is-ok");
    } else {
      this.tagPill(tags, "只读本地文件", "is-ok");
      this.tagPill(tags, "不复制进 Vault");
      this.tagPill(tags, "无云抓取/Cookie");
    }
    if (appleUnsupported) {
      const warn = card.createDiv({ cls: "zz-imp-notice-bar is-warn" });
      this.icon(warn, "info");
      warn.createDiv({ text: "Apple Books 导入仅支持 macOS 桌面端 Obsidian；当前平台不可用：桌面端可使用「授权自动读取」或「手动副本 / 复制命令（无需授权）」。" });
    }

    const foot = card.createDiv({ cls: "zz-imp-source-foot" });
    const hint = foot.createSpan({ cls: "zz-imp-source-hint" });
    hint.appendText("新书来源标记：");
    hint.createEl("code", { text: importSourceBookTag(source) });
    const action = this.button(
      foot,
      isApple ? "选择 Apple Books 导入" : isTauriView ? "选择 TauriView 导入" : "选择 Kindle 导入",
      {
        icon: "arrow-right",
        cls: "zz-btn-sm zz-btn-primary",
        disabled: appleUnsupported,
        onClick: () => this.pickSource(source)
      }
    );
    action.classList.add("zz-imp-source-action");

    const pick = () => this.pickSource(source);
    card.addEventListener("click", (event) => {
      if (event.target instanceof HTMLElement && (event.target.closest("button") || event.target.closest("input"))) return;
      pick();
    });
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        pick();
      }
    });
  }

  private pickSource(source: ImportSource): void {
    if (source === "apple" && !this.host.plugin.imports.isAppleImportSupported()) {
      new Notice("Apple Books 导入仅支持 macOS 桌面端 Obsidian：桌面端可选择授权自动读取，或使用手动副本 / 复制命令。");
      return;
    }
    const changed = this.state.source !== source;
    this.state.source = source;
    this.state.step = 2;
    if (changed) {
      this.state.parseResult = null;
      this.state.validationChecks = [];
      this.state.validationError = null;
      this.state.previewError = null;
      this.state.groups = [];
      this.state.classified = [];
      this.state.summary = null;
      this.state.plannedPaths = {};
      this.state.mergeDecisions = {};
      this.state.execState = "idle";
      this.state.lastResult = null;
      this.state.execError = null;
      if (source === "apple") {
        this.state.appleReadMode = "auto";
        this.state.appleStatus = null;
      } else if (source === "tauriview") {
        this.state.tauriviewReadMode = this.host.plugin.imports.isTauriViewAutoSupported() ? "auto" : "manual";
        this.state.tauriviewStatus = null;
      }
    }
    if (source === "apple" && (changed || !this.state.appleStatus)) {
      void this.refreshAppleStatus();
    } else if (source === "tauriview" && (changed || !this.state.tauriviewStatus)) {
      void this.refreshTauriViewStatus();
    }
    this.requestRender();
  }

  /* ============================ Step 2：读取与校验 ============================ */

  private renderStep2(shell: HTMLElement): void {
    const parseResult = this.state.parseResult;
    const checks = parseResult?.checks ?? this.state.validationChecks;
    const validationError = parseResult?.validationError ?? this.state.validationError;
    const canNext = this.canProceedStep2();

    if (this.state.source === "apple") {
      this.renderAppleStep2(shell, parseResult, checks, validationError, canNext);
      return;
    }
    if (this.state.source === "tauriview") {
      this.renderTauriViewStep2(shell, parseResult, checks, validationError, canNext);
      return;
    }

    this.renderKindleGuide(shell);

    const panel = shell.createDiv({ cls: "zz-imp-panel" });
    const panelHead = panel.createDiv({ cls: "zz-imp-panel-head" });
    const title = panelHead.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(title, "upload");
    title.createSpan({ text: "选择本地 My Clippings.txt 文件" });
    if (parseResult) {
      this.tagPill(panelHead, parseResult.fileName, validationError ? "is-danger" : "is-ok");
    }

    const dropzone = panel.createDiv({ cls: "zz-imp-dropzone" });
    const dzIcon = dropzone.createDiv({ cls: "zz-imp-dropzone-icon" });
    setIcon(dzIcon, "upload");
    dropzone.createDiv({
      cls: "zz-imp-dropzone-title",
      text: "拖拽 My Clippings.txt 到此处，或点击选择本地文件"
    });
    dropzone.createDiv({
      cls: "zz-imp-dropzone-sub",
      text: "只读读取本地文本，不复制进 Vault；支持 UTF-8 / UTF-16 与 BOM / CRLF 容错"
    });

    const actions = dropzone.createDiv({ cls: "zz-imp-dropzone-actions" });
    const fileInput = actions.createEl("input", { attr: { type: "file", accept: ".txt,text/plain" } });
    fileInput.style.display = "none";
    this.button(actions, "选择本地 My Clippings.txt", {
      icon: "file-text",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: this.state.busy,
      onClick: () => fileInput.click()
    });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (file) void this.loadKindleFile(file);
    });

    dropzone.addEventListener("dragover", (event) => {
      event.preventDefault();
      dropzone.addClass("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.removeClass("is-dragover"));
    dropzone.addEventListener("drop", (event) => {
      event.preventDefault();
      dropzone.removeClass("is-dragover");
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      const file = files.find((candidate) => /\.txt$/i.test(candidate.name)) ?? files[0];
      void this.loadKindleFile(file);
    });

    if (this.state.busy) {
      const loading = panel.createDiv({ cls: "zz-imp-notice-bar" });
      this.icon(loading, "history");
      loading.createDiv({ text: "正在读取并解析 My Clippings.txt…" });
    }

    if (parseResult || checks.length > 0) {
      const checkHead = panel.createDiv({ cls: "zz-imp-panel-head" });
      checkHead.createSpan({
        cls: "zz-imp-check-heading",
        text: "解析与格式校验结果"
      });
      if (parseResult) {
        checkHead.createSpan({ cls: "zz-imp-check-meta", text: parseResult.fileMeta });
      }
      const list = panel.createDiv({ cls: "zz-imp-check-list" });
      for (const check of checks) {
        const row = list.createDiv({ cls: `zz-imp-check-row is-${check.status}` });
        const iconBox = row.createSpan({ cls: `zz-imp-check-icon is-${check.status}` });
        setIcon(iconBox, check.status === "ok" ? "check" : check.status === "warn" ? "alert-triangle" : "x");
        const body = row.createDiv({ cls: "zz-imp-check-body" });
        body.createDiv({ cls: "zz-imp-check-title", text: check.title });
        body.createDiv({ cls: "zz-imp-check-desc", text: check.desc });
      }
    }

    const errorMessage = validationError ?? this.state.previewError;
    if (errorMessage) {
      const errorBar = panel.createDiv({ cls: "zz-imp-notice-bar is-danger" });
      this.icon(errorBar, "alert-triangle");
      const body = errorBar.createDiv();
      body.createEl("strong", { text: "无法继续：" });
      body.createSpan({ text: errorMessage });
    }

    const footer = shell.createDiv({ cls: "zz-imp-footer-bar" });
    const status = footer.createDiv({ cls: "zz-imp-footer-status" });
    if (canNext) {
      this.icon(status, "check-circle");
      const span = status.createSpan();
      span.appendText("校验通过，共识别 ");
      span.createEl("strong", { text: String(parseResult?.books.length ?? 0) });
      span.appendText(" 本书目、");
      span.createEl("strong", { text: String((parseResult?.items.length ?? 0) + (parseResult?.skippedRecords.length ?? 0)) });
      span.appendText(" 组记录，可进入书目匹配。");
    } else if (this.state.busy) {
      status.createSpan({ text: "正在读取与校验…" });
    } else if (errorMessage) {
      const danger = status.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(danger, "alert-triangle", "zz-icon zz-imp-inline-icon");
      danger.createSpan({ text: "校验未通过，请重新选择有效文件后再继续。" });
    } else {
      status.createSpan({ text: "请先选择本地文件。" });
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, "上一步", {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: this.state.busy,
      onClick: () => {
        this.state.step = 1;
        this.requestRender();
      }
    });
    this.button(footerActions, "下一步：书目匹配", {
      icon: "arrow-right",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: !canNext || this.state.busy,
      onClick: () => void this.goToStep3()
    });
  }

  private renderKindleGuide(shell: HTMLElement): void {
    const panel = shell.createDiv({ cls: "zz-imp-panel" });
    const head = panel.createDiv({ cls: "zz-imp-panel-head" });
    const title = head.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(title, "file-text");
    title.createSpan({ text: "获取 Kindle 本地剪贴文件" });
    this.tagPill(head, "只读解析 · 不复制到 Vault · 无需账号", "is-ok");
    const steps = panel.createDiv({ cls: "zz-imp-guide-steps" });
    const guides = [
      {
        title: "通过 USB 复制 My Clippings.txt",
        desc: "用数据线连接 Kindle，进入 Kindle/documents/，将 My Clippings.txt 复制到电脑临时目录（无需放入 Obsidian Vault）。"
      },
      {
        title: "选择本地文本并解析预览",
        desc: "自动识别中英文高亮、将关联笔记合并到 insight、合并位置重叠的重复划线，并跳过书签与剪贴上限截断片段。"
      }
    ];
    guides.forEach((guide, index) => this.renderGuideStep(steps, index + 1, guide.title, guide.desc));
  }

  /* ============================ Apple Books Step 2（简化版） ============================ */

  private renderAppleStep2(
    shell: HTMLElement,
    parseResult: ImportParseResult | null,
    checks: ImportCheck[],
    validationError: string | null,
    canNext: boolean
  ): void {
    const busy = this.state.busy;
    const mode = this.state.appleReadMode;
    const command = buildAppleManualCopyCommand();
    const card = shell.createDiv({ cls: "zz-imp-panel zz-imp-apple-card" });
    const head = card.createDiv({ cls: "zz-imp-panel-head" });
    const title = head.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(title, "book-copy");
    title.createSpan({ text: "Apple Books 高亮导入（macOS · 仅 EPUB）" });
    this.tagPill(head, "仅支持 EPUB 划线/笔记 · 原库不会被修改", "is-info");
    card.createDiv({
      cls: "zz-imp-apple-lead",
      text: "仅处理 EPUB 划线与笔记，自动过滤 PDF 高亮 / 书签 / 阅读位置 / 已删除标注；原库只读不改、不触发下载或 DRM。"
    });

    const modeSeg = card.createDiv({
      cls: "zz-imp-seg zz-imp-apple-mode-seg",
      attr: { role: "tablist", "aria-label": "Apple Books 读取方式" }
    });
    this.renderAppleModeButton(modeSeg, "auto", "自动读取（需授权）", "book-copy");
    this.renderAppleModeButton(modeSeg, "manual", "手动读取（/tmp）", "folder");

    if (mode === "auto") this.renderAppleAutoControls(card, busy);
    else this.renderAppleManualControls(card, busy, command);

    this.renderAppleValidationResult(card, {
      mode,
      busy,
      parseResult,
      checks,
      errorMessage: validationError ?? this.state.previewError,
      status: this.state.appleStatus,
      statusLoading: this.state.appleStatusLoading
    });

    const footer = shell.createDiv({ cls: "zz-imp-footer-bar zz-imp-footer-actions-only" });
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, "上一步", {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: busy,
      onClick: () => {
        this.state.step = 1;
        this.requestRender();
      }
    });
    this.button(footerActions, "下一步：书目匹配", {
      icon: "arrow-right",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: !canNext || busy,
      onClick: () => void this.goToStep3()
    });
  }

  private renderAppleModeButton(
    parent: HTMLElement,
    mode: "auto" | "manual",
    label: string,
    icon: string
  ): void {
    const btn = parent.createEl("button", {
      cls: `zz-imp-seg-btn${this.state.appleReadMode === mode ? " is-active" : ""}`,
      attr: { type: "button", role: "tab", "aria-selected": this.state.appleReadMode === mode ? "true" : "false" }
    });
    const iconSpan = btn.createSpan();
    setIcon(iconSpan, icon);
    btn.createSpan({ text: label });
    btn.disabled = this.state.busy;
    btn.addEventListener("click", () => this.switchAppleReadMode(mode));
  }

  private renderAppleAutoControls(parent: HTMLElement, busy: boolean): void {
    const body = parent.createDiv({ cls: "zz-imp-apple-mode-body" });
    body.createDiv({
      cls: "zz-imp-apple-lead",
      text: "优先在系统设置中仅授权 Apple Books 受保护文件夹 / App；若系统未对 Obsidian 提供该选项，请在「完全磁盘访问权限」中允许 Obsidian，授权后可能需重启 Obsidian。"
    });
    const actions = body.createDiv({ cls: "zz-imp-apple-actions" });
    this.button(actions, busy ? "正在读取 Apple Books 数据…" : "读取 Apple Books 数据", {
      icon: "download",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: busy,
      onClick: () => void this.loadAppleAuto()
    });
    this.button(actions, "打开系统设置配置权限", {
      icon: "settings",
      cls: "zz-btn-sm",
      onClick: () => void this.openAppleSettings()
    });
  }

  private renderAppleManualControls(parent: HTMLElement, busy: boolean, command: string): void {
    const body = parent.createDiv({ cls: "zz-imp-apple-mode-body" });
    body.createDiv({
      cls: "zz-imp-apple-lead",
      text: `先按 ⌘Q 退出 Apple Books，在 Terminal / iTerm 运行下面命令复制到 ${APPLE_TMP_COPY_DIR}（含 -wal/-shm）；手动模式需要终端具备读取 Apple Books 数据的权限，若无权限请在 系统设置 → 隐私与安全性 中授权终端，或改用「自动读取」（授权 Obsidian 访问 Apple Books 数据）。`
    });
    const commandBox = body.createDiv({ cls: "zz-imp-command-box" });
    commandBox.createEl("code", { text: command });
    const actions = body.createDiv({ cls: "zz-imp-apple-actions" });
    this.button(actions, "复制命令", {
      icon: "copy",
      cls: "zz-btn-sm",
      onClick: () => this.copyText(command, "命令")
    });
    this.button(actions, busy ? "正在读取 /tmp 副本…" : "读取 /tmp 中的数据库副本", {
      icon: "folder",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: busy,
      onClick: () => void this.loadAppleTmpCopy()
    });
  }

  private renderAppleValidationResult(
    parent: HTMLElement,
    input: {
      mode: "auto" | "manual";
      busy: boolean;
      parseResult: ImportParseResult | null;
      checks: ImportCheck[];
      errorMessage: string | null;
      status: AppleAccessStatus | null;
      statusLoading: boolean;
    }
  ): void {
    const box = parent.createDiv({ cls: "zz-imp-validation-panel" });
    const head = box.createDiv({ cls: "zz-imp-validation-head" });
    const title = head.createDiv({ cls: "zz-imp-validation-title" });
    this.icon(title, "shield-check");
    title.createSpan({ text: "校验结果" });
    this.tagPill(head, input.mode === "auto" ? "自动读取" : "手动读取 · /tmp", input.mode === "auto" ? "is-info" : "");
    const showRefresh = input.mode === "auto"
      && !input.busy
      && !input.statusLoading
      && (!input.parseResult || Boolean(input.parseResult.validationError));
    if (showRefresh) {
      this.button(head, "重新检测/刷新权限", {
        icon: "refresh-cw",
        cls: "zz-btn-sm",
        onClick: () => void this.refreshAppleStatus()
      });
    }
    const body = box.createDiv({ cls: "zz-imp-validation-body" });

    if (input.busy) {
      this.renderAppleValidationLine(body, "history", "", "正在读取并校验 Apple Books 数据…");
      return;
    }

    if (input.parseResult) {
      const result = input.parseResult;
      if (result.validationError) {
        const view = this.appleValidationErrorView(result, input.mode, input.errorMessage);
        this.renderAppleValidationLine(body, "alert-triangle", "is-danger", view.text);
        this.renderAppleValidationDetails(body, result.checks, result.validationError);
        return;
      }
      const summary = result.summary;
      this.renderAppleValidationLine(
        body,
        "check-circle",
        "is-ok",
        `校验通过：有效 ${summary.validCount} 条，跳过 ${summary.skippedCount} 条，共 ${result.books.length} 本书目。`
      );
      for (const warning of collectAppleVisibleWarnings(result.checks)) {
        this.renderAppleValidationLine(body, "alert-triangle", "is-warn", `${warning.title}：${warning.desc}`);
      }
      this.renderAppleValidationDetails(body, result.checks, result.validationError);
      return;
    }

    if (input.errorMessage) {
      this.renderAppleValidationLine(body, "alert-triangle", "is-danger", this.compactAppleErrorText(input.errorMessage));
      this.renderAppleValidationDetails(body, input.checks, input.errorMessage);
      return;
    }

    if (input.statusLoading) {
      this.renderAppleValidationLine(
        body,
        "history",
        "",
        input.mode === "auto" ? "正在检测系统授权与 Apple Books 数据状态…" : `正在检测 ${APPLE_TMP_COPY_DIR}/ 中的副本…`
      );
      return;
    }

    const status = input.status;
    if (input.mode === "auto") {
      if (!status) {
        this.renderAppleValidationLine(body, "info", "", "点击「读取 Apple Books 数据」开始校验。");
        return;
      }
      if (status.booksRunning) {
        this.renderAppleValidationLine(body, "alert-triangle", "is-warn", "检测到 Apple Books 正在运行：建议先按 ⌘Q 完全退出后再读取（不会自动结束进程）。");
      }
      if (status.sourceStatus === "permission") {
        this.renderAppleValidationLine(body, "alert-triangle", "is-danger", "权限未授予：点击上方「打开系统设置配置权限」授权 Obsidian 后重启，再点「重新检测/刷新权限」。");
      } else if (status.sourceStatus === "missing") {
        this.renderAppleValidationLine(body, "alert-triangle", "is-warn", "未找到 Apple Books 数据：请确认本机 Apple Books 有本地划线/笔记，或切换到「手动读取（/tmp）」。");
      } else if (status.sourceStatus === "ok") {
        this.renderAppleValidationLine(body, "check-circle", "is-ok", "已检测到 Apple Books 数据，点击「读取 Apple Books 数据」开始只读校验（原库不会被修改）。");
      } else {
        this.renderAppleValidationLine(body, "alert-triangle", "is-danger", "检测状态异常：请稍后点击「重新检测/刷新权限」重试。");
      }
      return;
    }

    if (!status) {
      this.renderAppleValidationLine(body, "info", "", "运行上方命令复制副本后，点击「读取 /tmp 中的数据库副本」开始校验。");
      return;
    }
    if (status.booksRunning) {
      this.renderAppleValidationLine(body, "alert-triangle", "is-warn", "检测到 Apple Books 正在运行：建议先按 ⌘Q 完全退出后再复制或读取（不会自动结束进程）。");
    }
    if (status.tmpCopyReady) {
      this.renderAppleValidationLine(body, "check-circle", "is-ok", `已检测到 ${APPLE_TMP_COPY_DIR}/ 中的副本，点击「读取 /tmp 中的数据库副本」开始校验。`);
    } else {
      this.renderAppleValidationLine(body, "info", "is-warn", `尚未在 ${APPLE_TMP_COPY_DIR}/ 发现有效副本：请先退出 Apple Books 并在 Terminal / iTerm 运行上方命令（终端需具备读取权限，否则请改用「自动读取」）。`);
    }
  }

  private appleValidationErrorView(
    result: ImportParseResult,
    mode: "auto" | "manual",
    errorMessage: string | null
  ): { text: string } {
    const kind = result.appleAccessError;
    if (kind === "permission") {
      return {
        text: mode === "auto"
          ? "权限未授予：请在系统设置中允许 Obsidian 读取 Apple Books 数据（Apple Books 受保护文件夹 / App 或完全磁盘访问权限），必要时重启 Obsidian 后再点「读取 Apple Books 数据」。"
          : "权限不足：请确认 Terminal / iTerm 已在系统设置中获得读取 Apple Books 数据的权限后重新运行复制命令，或改用「自动读取」（授权 Obsidian 访问 Apple Books 数据）。"
      };
    }
    if (kind === "missing") {
      return {
        text: mode === "auto"
          ? "未找到 Apple Books 数据：请确认本机 Apple Books 有本地划线/笔记，或切换到「手动读取（/tmp）」复制副本后读取。"
          : `未找到 ${APPLE_TMP_COPY_DIR}/ 中的有效副本：请先按 ⌘Q 退出 Apple Books，在 Terminal / iTerm 运行上方命令后重试（若终端无读取权限，请改用「自动读取」或先授权终端）。`
      };
    }
    if (kind === "books-running") {
      return { text: "检测到 Apple Books 正在运行：请先按 ⌘Q 完全退出 Apple Books 后重试（不会自动结束进程）。" };
    }
    if (kind === "corrupt") {
      return { text: "数据库校验未通过：请先按 ⌘Q 完全退出 Apple Books 后重试；若仍失败，请切换到「手动读取（/tmp）」重新复制副本。" };
    }
    return { text: this.compactAppleErrorText(result.validationError ?? errorMessage ?? "读取或校验失败，请重试。") };
  }

  private compactAppleErrorText(raw: string): string {
    const text = raw.replace(/\s+/g, " ").trim();
    if (/结构不兼容|schema/i.test(text)) {
      return "副本数据库结构不兼容：请确认副本来自 Apple Books 的 AEAnnotation 与 BKLibrary 数据库，或重新复制后再试。";
    }
    if (/完整性校验|quick_check|malformed|not a database/i.test(text)) {
      return "数据库校验未通过：请先按 ⌘Q 完全退出 Apple Books 后重试；若仍失败，请重新复制副本或切换读取方式。";
    }
    if (/未读取到任何标注/.test(text)) {
      return "副本中未读取到任何划线或笔记：请确认 Apple Books 中有本地标注后再试。";
    }
    if (/权限|permission|EACCES|EPERM|unable to open/i.test(text)) {
      return "权限未授予：请在系统设置中允许 Obsidian 读取 Apple Books 数据后重启重试。";
    }
    if (/未找到|not found|ENOENT/i.test(text)) {
      return "未找到 Apple Books 数据或副本，请确认来源后重试。";
    }
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  }

  private renderAppleValidationLine(
    parent: HTMLElement,
    icon: string,
    tone: "" | "is-ok" | "is-warn" | "is-danger",
    text: string
  ): void {
    const row = parent.createDiv({ cls: `zz-imp-validation-line${tone ? ` ${tone}` : ""}` });
    const iconBox = row.createSpan({ cls: "zz-imp-validation-line-icon" });
    setIcon(iconBox, icon);
    row.createSpan({ cls: "zz-imp-validation-line-text", text });
  }

  private renderAppleValidationDetails(
    parent: HTMLElement,
    checks: ImportCheck[],
    rawError: string | null
  ): void {
    if (checks.length === 0 && !rawError) return;
    const details = parent.createEl("details", { cls: "zz-imp-details zz-imp-validation-details" });
    details.createEl("summary", { text: "查看技术校验明细" });
    const body = details.createDiv({ cls: "zz-imp-validation-details-body" });
    if (rawError) body.createDiv({ cls: "zz-imp-validation-detail-error", text: rawError });
    for (const check of checks) {
      const row = body.createDiv({ cls: `zz-imp-validation-detail-row is-${check.status}` });
      const iconBox = row.createSpan({ cls: "zz-imp-validation-detail-icon" });
      setIcon(iconBox, check.status === "ok" ? "check" : check.status === "warn" ? "alert-triangle" : "x");
      const content = row.createDiv({ cls: "zz-imp-validation-detail-content" });
      content.createDiv({ cls: "zz-imp-validation-detail-title", text: check.title });
      content.createDiv({ cls: "zz-imp-validation-detail-desc", text: check.desc });
    }
  }

  private switchAppleReadMode(mode: "auto" | "manual"): void {
    if (this.state.busy || this.state.appleReadMode === mode) return;
    this.state.appleReadMode = mode;
    this.state.parseResult = null;
    this.state.validationChecks = [];
    this.state.validationError = null;
    this.state.previewError = null;
    this.state.groups = [];
    this.state.classified = [];
    this.state.summary = null;
    this.state.plannedPaths = {};
    this.requestRender();
    void this.refreshAppleStatus();
  }

  private async refreshAppleStatus(): Promise<void> {
    if (this.state.appleStatusLoading) return;
    this.state.appleStatusLoading = true;
    this.requestRender();
    try {
      this.state.appleStatus = await this.host.plugin.imports.inspectAppleAccessStatus();
      if (this.state.parseResult?.validationError) {
        this.state.parseResult = null;
        this.state.validationChecks = [];
        this.state.validationError = null;
        this.state.previewError = null;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.appleStatus = {
        supported: true,
        booksRunning: false,
        sourceStatus: "error",
        sourceDetail: message,
        tmpCopyDir: APPLE_TMP_COPY_DIR,
        tmpCopyReady: false,
        tmpCopyDetail: message
      };
    } finally {
      this.state.appleStatusLoading = false;
      this.requestRender();
    }
  }

  private async openAppleSettings(): Promise<void> {
    try {
      await this.host.plugin.imports.openApplePrivacySettings();
      new Notice("已尝试打开系统设置：请在「隐私与安全性」中授权 Obsidian（优先 Apple Books 受保护文件夹 / App，或开启完全磁盘访问权限），必要时重启 Obsidian 后点「重新检测/刷新权限」。");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`打开系统设置失败：${message}。请手动打开「系统设置 → 隐私与安全性 → 完全磁盘访问权限」授权 Obsidian。`);
    }
  }

  private async loadAppleAuto(): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    this.state.parseResult = null;
    this.state.validationChecks = [];
    this.state.validationError = null;
    this.state.previewError = null;
    this.requestRender();
    try {
      const result = await this.host.plugin.imports.loadAppleAuto();
      this.applyLoadedResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.validationChecks = [{ status: "error", title: "读取 Apple Books 数据失败", desc: message }];
      this.state.validationError = `读取 Apple Books 数据失败：${message}`;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private async loadAppleTmpCopy(): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    this.state.parseResult = null;
    this.state.validationChecks = [];
    this.state.validationError = null;
    this.state.previewError = null;
    this.requestRender();
    try {
      const result = await this.host.plugin.imports.loadAppleTmpCopy();
      this.applyLoadedResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.validationChecks = [{ status: "error", title: "读取 /tmp 副本失败", desc: message }];
      this.state.validationError = `读取 /tmp 副本失败：${message}`;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private renderGuideStep(
    parent: HTMLElement,
    number: number,
    title: string,
    desc: string
  ): HTMLElement {
    const step = parent.createDiv({ cls: "zz-imp-guide-step" });
    step.createSpan({ cls: "zz-imp-guide-badge", text: String(number) });
    const body = step.createDiv({ cls: "zz-imp-guide-body" });
    body.createDiv({ cls: "zz-imp-guide-title", text: title });
    if (desc) body.createDiv({ cls: "zz-imp-guide-desc", text: desc });
    else body.createDiv({ cls: "zz-imp-guide-desc" });
    return step;
  }

  private copyText(value: string, label: string): void {
    const clipboard = navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      void clipboard.writeText(value).then(
        () => new Notice(`已复制${label}：${value}`),
        () => new Notice(`复制失败，请手动复制${label}：${value}`)
      );
    } else {
      new Notice(`请手动复制${label}：${value}`);
    }
  }

  private canProceedStep2(): boolean {
    const result = this.state.parseResult;
    if (!result || this.state.busy) return false;
    if (result.validationError) return false;
    return result.items.length > 0 || result.skippedRecords.length > 0;
  }

  private applyLoadedResult(result: ImportParseResult): void {
    this.state.source = result.source;
    this.state.parseResult = result;
    this.state.validationChecks = result.checks;
    this.state.validationError = result.validationError;
    this.state.previewError = null;
    this.state.groups = [];
    this.state.classified = [];
    this.state.summary = null;
    this.state.plannedPaths = {};
    this.state.mergeDecisions = {};
    this.state.autoMatchedExpanded = false;
    this.state.deferredItemsExpanded = false;
    this.state.skippedGroupsExpanded = false;
    this.state.summaryDetailsExpanded = false;
    this.state.editingNewBookId = null;
    this.state.previewExpandedBookIds = [];
    this.state.execState = "idle";
    this.state.lastResult = null;
    this.state.execError = null;
    this.state.step = 2;
  }

  private renderTauriViewStep2(
    shell: HTMLElement,
    parseResult: ImportParseResult | null,
    checks: readonly ImportCheck[],
    validationError: string | null,
    canNext: boolean
  ): void {
    const status = this.state.tauriviewStatus;
    const autoSupported = this.host.plugin.imports.isTauriViewAutoSupported();

    const panel = shell.createDiv({ cls: "zz-imp-panel" });
    const panelHead = panel.createDiv({ cls: "zz-imp-panel-head" });
    const title = panelHead.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(title, "book-open-text");
    title.createSpan({ text: "读取 TauriView 本地书库" });
    if (parseResult) {
      this.tagPill(panelHead, parseResult.fileName, validationError ? "is-danger" : "is-ok");
    }

    const modeRow = panel.createDiv({ cls: "zz-imp-tv-mode-row" });
    modeRow.createSpan({
      cls: "zz-imp-panel-sub",
      text: "只读扫描 library.json 与 *.annotations.json，默认导入全部高亮与批注（写入 insight，不修改 TauriView 原数据）。"
    });
    const seg = modeRow.createDiv({ cls: "zz-imp-seg" });
    const addModeBtn = (mode: "auto" | "manual", label: string, disabled = false) => {
      const btn = seg.createEl("button", {
        cls: `zz-imp-seg-btn${this.state.tauriviewReadMode === mode ? " is-active" : ""}`,
        attr: { type: "button" }
      });
      btn.textContent = label;
      btn.disabled = disabled;
      btn.addEventListener("click", () => {
        this.state.tauriviewReadMode = mode;
        this.requestRender();
      });
    };
    addModeBtn("auto", "自动探测本机目录", !autoSupported);
    addModeBtn("manual", "手动选择目录 / JSON");

    if (this.state.tauriviewReadMode === "auto" && autoSupported) {
      const box = panel.createDiv({ cls: `zz-imp-tv-detect${status?.ready ? " is-ready" : ""}` });
      const top = box.createDiv({ cls: "zz-imp-tv-detect-top" });
      const info = top.createDiv({ cls: "zz-imp-tv-detect-info" });
      if (this.state.tauriviewStatusLoading) {
        this.tagPill(info, "探测中…", "is-info");
      } else if (status?.ready) {
        this.tagPill(info, "已检测到本机书库", "is-ok");
      } else {
        this.tagPill(info, "未检测到默认目录", "is-warn");
      }
      const dirText = this.state.tauriviewCustomDir.trim() || status?.resolvedDir || "";
      if (dirText) info.createEl("code", { cls: "zz-imp-tv-path", text: dirText });

      const btns = top.createDiv({ cls: "zz-imp-tv-detect-actions" });
      this.button(btns, "重新探测", {
        icon: "refresh-cw",
        cls: "zz-btn-sm",
        disabled: this.state.busy || this.state.tauriviewStatusLoading,
        onClick: () => void this.refreshTauriViewStatus()
      });
      this.button(btns, "读取并校验", {
        icon: "download",
        cls: "zz-btn-sm zz-btn-primary",
        disabled: this.state.busy || (!status?.ready && !this.state.tauriviewCustomDir.trim()),
        onClick: () => {
          const custom = this.state.tauriviewCustomDir.trim();
          if (custom) void this.loadTauriViewDir(custom);
          else void this.loadTauriViewAuto();
        }
      });

      const sub = box.createDiv({ cls: "zz-imp-tv-detect-sub" });
      if (status?.ready) {
        sub.textContent = `${status.detail}${status.lastModifiedText ? ` · 最近修改 ${status.lastModifiedText}` : ""}。无需关闭 TauriView，也不触发系统权限弹窗。`;
      } else if (status) {
        sub.textContent = status.detail;
      } else {
        sub.textContent = "正在探测 TauriView 默认数据目录…";
      }

      const customRow = box.createDiv({ cls: "zz-imp-tv-custom-row" });
      const customInput = customRow.createEl("input", {
        cls: "zz-imp-input",
        attr: {
          type: "text",
          placeholder: "可选：填写自定义 TauriView books 目录路径（留空使用默认探测路径）",
          "data-zz-focus": "import-tv-custom-dir"
        }
      });
      customInput.value = this.state.tauriviewCustomDir;
      this.bindTextInput(customInput, (value) => {
        this.state.tauriviewCustomDir = value;
        this.requestRender();
      });
      if (this.state.tauriviewCustomDir.trim()) {
        this.button(customRow, "读取该路径", {
          cls: "zz-btn-sm",
          disabled: this.state.busy,
          onClick: () => void this.loadTauriViewDir(this.state.tauriviewCustomDir.trim())
        });
      }
    } else {
      const dropzone = panel.createDiv({ cls: "zz-imp-dropzone" });
      const dzIcon = dropzone.createDiv({ cls: "zz-imp-dropzone-icon" });
      setIcon(dzIcon, "folder-open");
      dropzone.createDiv({
        cls: "zz-imp-dropzone-title",
        text: "选择 TauriView 的 books 目录，或拖入 library.json 与 *.annotations.json"
      });
      dropzone.createDiv({
        cls: "zz-imp-dropzone-sub",
        text: "只读读取本地 JSON 文件，不复制进 Vault；全平台可用"
      });
      const actions = dropzone.createDiv({ cls: "zz-imp-dropzone-actions" });
      const dirInput = actions.createEl("input", {
        attr: { type: "file", multiple: "true" }
      });
      (dirInput as HTMLInputElement & { webkitdirectory?: boolean }).webkitdirectory = true;
      dirInput.style.display = "none";
      const fileInput = actions.createEl("input", {
        attr: { type: "file", accept: ".json,application/json", multiple: "true" }
      });
      fileInput.style.display = "none";

      this.button(actions, "选择 books 文件夹", {
        icon: "folder-open",
        cls: "zz-btn-sm zz-btn-primary",
        disabled: this.state.busy,
        onClick: () => dirInput.click()
      });
      this.button(actions, "多选 JSON 文件", {
        icon: "file-text",
        cls: "zz-btn-sm",
        disabled: this.state.busy,
        onClick: () => fileInput.click()
      });
      dirInput.addEventListener("change", () => {
        const files = Array.from(dirInput.files ?? []);
        if (files.length > 0) void this.loadTauriViewFiles(files);
      });
      fileInput.addEventListener("change", () => {
        const files = Array.from(fileInput.files ?? []);
        if (files.length > 0) void this.loadTauriViewFiles(files);
      });

      dropzone.addEventListener("dragover", (event) => {
        event.preventDefault();
        dropzone.addClass("is-dragover");
      });
      dropzone.addEventListener("dragleave", () => dropzone.removeClass("is-dragover"));
      dropzone.addEventListener("drop", (event) => {
        event.preventDefault();
        dropzone.removeClass("is-dragover");
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length > 0) void this.loadTauriViewFiles(files);
      });
    }

    if (this.state.busy) {
      const loading = panel.createDiv({ cls: "zz-imp-notice-bar" });
      this.icon(loading, "history");
      loading.createDiv({ text: "正在读取并校验 TauriView 书库与标注文件…" });
    }

    if (parseResult || checks.length > 0) {
      const checkHead = panel.createDiv({ cls: "zz-imp-panel-head" });
      checkHead.createSpan({ cls: "zz-imp-check-heading", text: "解析与格式校验结果" });
      if (parseResult) checkHead.createSpan({ cls: "zz-imp-check-meta", text: parseResult.fileMeta });
      const list = panel.createDiv({ cls: "zz-imp-check-list" });
      for (const check of checks) {
        const row = list.createDiv({ cls: `zz-imp-check-row is-${check.status}` });
        const iconBox = row.createSpan({ cls: `zz-imp-check-icon is-${check.status}` });
        setIcon(iconBox, check.status === "ok" ? "check" : check.status === "warn" ? "alert-triangle" : "x");
        const body = row.createDiv({ cls: "zz-imp-check-body" });
        body.createDiv({ cls: "zz-imp-check-title", text: check.title });
        body.createDiv({ cls: "zz-imp-check-desc", text: check.desc });
      }
    }

    if (this.state.previewError) {
      const errBar = shell.createDiv({ cls: "zz-imp-notice-bar is-danger" });
      this.icon(errBar, "alert-triangle");
      errBar.createDiv({ text: this.state.previewError });
    }

    const footer = shell.createDiv({ cls: "zz-imp-footer-bar" });
    const footerStatus = footer.createDiv({ cls: "zz-imp-footer-status" });
    if (validationError) {
      const err = footerStatus.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(err, "alert-triangle", "zz-icon zz-imp-inline-icon");
      err.createSpan({ text: validationError });
    } else if (parseResult && canNext) {
      const ok = footerStatus.createSpan();
      this.icon(ok, "check-circle", "zz-icon zz-imp-inline-icon");
      ok.appendText(`校验通过：${parseResult.books.length} 本书 · ${parseResult.items.length} 条高亮/批注`);
    } else {
      footerStatus.createSpan({ cls: "zz-imp-muted-text", text: "请先读取并校验 TauriView 书库" });
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, "上一步：更换来源", {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: this.state.busy,
      onClick: () => {
        this.state.step = 1;
        this.requestRender();
      }
    });
    this.button(footerActions, "下一步：书目匹配", {
      icon: "arrow-right",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: !canNext || this.state.busy,
      onClick: () => void this.goToStep3()
    });
  }

  private async refreshTauriViewStatus(): Promise<void> {
    if (this.state.tauriviewStatusLoading) return;
    this.state.tauriviewStatusLoading = true;
    this.requestRender();
    try {
      this.state.tauriviewStatus = await this.host.plugin.imports.inspectTauriViewStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.tauriviewStatus = {
        supported: false,
        ready: false,
        resolvedDir: "",
        libraryExists: false,
        annotationFileCount: 0,
        detail: `探测失败：${message}`
      };
    } finally {
      this.state.tauriviewStatusLoading = false;
      this.requestRender();
    }
  }

  private async loadTauriViewAuto(): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    this.state.parseResult = null;
    this.state.validationChecks = [];
    this.state.validationError = null;
    this.state.previewError = null;
    this.requestRender();
    try {
      const result = await this.host.plugin.imports.loadTauriViewAuto();
      this.applyLoadedResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.validationChecks = [{ status: "error", title: "读取 TauriView 书库失败", desc: message }];
      this.state.validationError = message;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private async loadTauriViewDir(dirPath: string): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    this.state.parseResult = null;
    this.state.validationChecks = [];
    this.state.validationError = null;
    this.state.previewError = null;
    this.requestRender();
    try {
      const result = await this.host.plugin.imports.loadTauriViewDirectory(dirPath);
      this.applyLoadedResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.validationChecks = [{ status: "error", title: "读取指定目录失败", desc: message }];
      this.state.validationError = message;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private async loadTauriViewFiles(files: File[]): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    this.state.parseResult = null;
    this.state.validationChecks = [];
    this.state.validationError = null;
    this.state.previewError = null;
    this.requestRender();
    try {
      const result = await this.host.plugin.imports.loadTauriViewSelection(
        files.map((file) => ({ name: file.name, text: () => file.text() }))
      );
      this.applyLoadedResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.validationChecks = [{ status: "error", title: "读取所选文件失败", desc: message }];
      this.state.validationError = message;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private async loadKindleFile(file: File): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    this.state.parseResult = null;
    this.state.validationChecks = [];
    this.state.validationError = null;
    this.state.previewError = null;
    this.requestRender();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = this.host.plugin.imports.parseKindleFile(file.name, bytes);
      this.applyLoadedResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.validationChecks = [
        { status: "error", title: "读取本地文件失败", desc: message }
      ];
      this.state.validationError = `无法读取文件：${message}`;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private async goToStep3(): Promise<void> {
    const parseResult = this.state.parseResult;
    if (!parseResult || !this.canProceedStep2()) return;
    this.state.busy = true;
    this.state.previewError = null;
    this.requestRender();
    try {
      const preview = await this.host.plugin.imports.prepareImport(parseResult);
      this.state.mergeDecisions = {};
      this.applyPreview(preview);
      // 若有跨源同书映射，默认展开「已匹配现有书」方便用户查看跨源来源与 source 追加开关
      const hasCrossSource = preview.groups.some(
        (group) => group.action === "existing" && (group.existingSources?.length ?? 0) > 0 && group.appendSourceTag
      );
      if (hasCrossSource) this.state.autoMatchedExpanded = true;
      this.state.step = 3;
    } catch (error) {
      this.state.previewError = error instanceof Error ? error.message : String(error);
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private applyPreview(preview: ImportPreview): void {
    this.state.groups = preview.groups;
    this.state.classified = preview.classified;
    this.state.summary = preview.summary;
    this.state.plannedPaths = preview.plannedPaths;
    this.state.previewError = null;
  }

  private recomputePreview(): void {
    const parseResult = this.state.parseResult;
    if (!parseResult) return;
    try {
      const preview = this.host.plugin.imports.buildPreviewWithGroups(
        parseResult,
        this.state.groups,
        this.state.mergeDecisions
      );
      this.applyPreview(preview);
    } catch (error) {
      this.state.previewError = error instanceof Error ? error.message : String(error);
    }
  }

  /* ============================ Step 3：书目匹配 ============================ */

  private renderStep3(shell: HTMLElement): void {
    const parseResult = this.state.parseResult;
    const summary = this.state.summary;
    if (!parseResult || !summary) {
      shell.createDiv({ cls: "zz-imp-panel", text: "暂无书目匹配数据，请返回上一步重新读取来源文件。" });
      return;
    }
    const buckets = buildMatchingBookBuckets(this.state.groups, this.state.classified, this.matchBooks());
    this.renderStep3SummaryBar(shell, summary, buckets);
    if (buckets.pending.length > 0) this.renderStep3PendingSection(shell, buckets.pending);
    if (buckets.newBooks.length > 0) this.renderStep3NewBooksSection(shell, buckets.newBooks);
    if (buckets.matched.length > 0) this.renderStep3MatchedSection(shell, buckets.matched);
    if (buckets.skipped.length > 0) this.renderStep3SkippedSection(shell, buckets.skipped);

    const footer = shell.createDiv({ cls: "zz-imp-footer-bar" });
    const status = footer.createDiv({ cls: "zz-imp-footer-status" });
    const gate = evaluateMatchingNextGate({
      groups: this.state.groups,
      summaryPendingBooks: summary.pendingBooks,
      books: this.matchBooks(),
      previewError: this.state.previewError,
      busy: this.state.busy
    });
    const newBookIssue = buckets.newBooks
      .map((group) => newBookNameError(group, this.matchBooks(), this.state.groups))
      .find((reason): reason is string => Boolean(reason));
    if (gate.pendingBooks > 0) {
      const warn = status.createSpan({ cls: "zz-imp-warn-text" });
      this.icon(warn, "alert-triangle", "zz-icon zz-imp-inline-icon");
      warn.createSpan({
        text: newBookIssue
          ? `新书信息待修正：${newBookIssue}`
          : `还有 ${gate.pendingBooks} 本书需要确认（解决后进入数据预览）`
      });
    } else if (this.state.previewError) {
      const err = status.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(err, "alert-triangle", "zz-icon zz-imp-inline-icon");
      err.createSpan({ text: `预览存在错误：${this.state.previewError}` });
    } else if (this.state.busy) {
      status.createSpan({ cls: "zz-imp-muted-text", text: "正在处理中…" });
    } else {
      const ready = status.createSpan();
      this.icon(ready, "check-circle", "zz-icon zz-imp-inline-icon");
      ready.appendText(`书目已确认（匹配 ${buckets.matched.length} 本 · 新建 ${buckets.newBooks.length} 本），共 ${summary.newCount} 条待预览`);
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, "上一步", {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: this.state.busy,
      onClick: () => {
        this.state.step = 2;
        this.requestRender();
      }
    });
    const nextButton = this.button(footerActions, gate.label, {
      icon: "arrow-right",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: !gate.allowed,
      onClick: () => this.goToStep4()
    });
    if (!gate.allowed && gate.reason) nextButton.title = gate.reason;
  }

  private renderStep3SummaryBar(
    shell: HTMLElement,
    summary: ImportPreviewSummary,
    buckets: ReturnType<typeof buildMatchingBookBuckets>
  ): void {
    const skipTotal = summary.importedCount + summary.ignoredCount + summary.skippedCount;
    const bar = shell.createDiv({ cls: "zz-imp-summary-bar" });
    const main = bar.createDiv({ cls: "zz-imp-summary-main" });
    const metrics = main.createDiv({ cls: "zz-imp-summary-metrics" });
    const passPill = metrics.createSpan({ cls: "zz-imp-tag-pill is-ok" });
    this.icon(passPill, "check");
    passPill.createSpan({ text: "校验通过" });
    const addMetric = (label: string, value: number, suffix: string, tone = "") => {
      const span = metrics.createSpan();
      span.appendText(`${label} `);
      span.createEl("strong", {
        cls: `zz-imp-metric-num${tone ? ` ${tone}` : ""}`,
        text: String(value)
      });
      span.appendText(` ${suffix}`);
    };
    addMetric("预计新增", summary.newCount, "条", "is-accent");
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addMetric("匹配现有", buckets.matched.length, "本");
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addMetric("将新建", buckets.newBooks.length, "本", "is-info");
    if (summary.pendingBooks > 0) {
      metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
      metrics.createSpan({ cls: "zz-imp-tag-pill is-warn", text: `需确认 ${summary.pendingBooks} 本` });
    }
    if (summary.conflictCount > 0) {
      metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
      metrics.createSpan({ cls: "zz-imp-tag-pill is-warn", text: `跨源重叠 ${summary.conflictCount} 条` });
    }
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addMetric("跳过", skipTotal, "条");

    const toggle = main.createEl("button", {
      cls: "zz-imp-text-btn is-muted",
      attr: { type: "button", "aria-expanded": this.state.summaryDetailsExpanded ? "true" : "false" }
    });
    toggle.textContent = this.state.summaryDetailsExpanded ? "收起明细 ▴" : "明细 ▾";
    toggle.addEventListener("click", () => {
      this.state.summaryDetailsExpanded = !this.state.summaryDetailsExpanded;
      this.requestRender();
    });
    if (!this.state.summaryDetailsExpanded) return;
    const extra = bar.createDiv({ cls: "zz-imp-summary-extra" });
    extra.createSpan({ text: "来源：" });
    const srcText = this.state.source === "apple"
      ? "Apple Books（EPUB）"
      : this.state.source === "tauriview"
        ? "TauriView 本地书库"
        : "Kindle My Clippings.txt";
    extra.createEl("strong", { text: srcText });
    extra.createSpan({ text: "·" });
    extra.appendText(`已导入跳过 ${summary.importedCount} 条（保留本地编辑）`);
    if (summary.conflictCount > 0) {
      extra.createSpan({ text: "·" });
      extra.appendText(`跨源重叠 ${summary.conflictCount} 条（下一步确认是否合并）`);
    }
    extra.createSpan({ text: "·" });
    extra.appendText(`已删除忽略 ${summary.ignoredCount} 条（墓碑不复活）`);
    extra.createSpan({ text: "·" });
    extra.appendText(`非范围 / 异常跳过 ${summary.skippedCount} 条`);
  }

  private renderStep3PendingSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const section = shell.createDiv({ cls: "zz-imp-group is-pending" });
    const head = section.createDiv({ cls: "zz-imp-group-head" });
    const left = head.createDiv({ cls: "zz-imp-group-head-left" });
    const warnIcon = left.createSpan({ cls: "zz-imp-group-head-icon" });
    setIcon(warnIcon, "alert-triangle");
    left.createSpan({ cls: "zz-imp-group-title", text: `需要确认（${groups.length} 本）` });
    left.createSpan({ cls: "zz-imp-group-meta", text: "仅多候选重名或缺失书名需要人工处理" });
    const list = section.createDiv({ cls: "zz-imp-brow-list" });
    for (const group of groups) {
      const row = list.createDiv({ cls: "zz-imp-brow" });
      const main = row.createDiv({ cls: "zz-imp-brow-main" });
      const info = main.createDiv({ cls: "zz-imp-brow-info" });
      const tagLabel = group.isUnknownMeta
        ? (group.isOrphan ? "孤儿标注 · 禁建 Unknown" : "缺书名 · 禁建 Unknown")
        : (group.candidates.length >= 2
          ? `多候选 · 命中 ${group.candidates.length} 本`
          : (group.candidates.length === 1 ? "弱匹配 · 待确认" : "待确认"));
      const tag = this.tagPill(info, tagLabel, group.isUnknownMeta ? "is-danger" : "is-warn");
      tag.title = group.conflictReason ?? tagLabel;
      const title = info.createSpan({ cls: "zz-imp-brow-title", text: group.sourceTitle || "（缺失书名）" });
      title.title = group.sourceTitle || "（缺失书名）";
      if (group.sourceAuthor) info.createSpan({ cls: "zz-imp-brow-author", text: group.sourceAuthor });
      info.createSpan({ cls: "zz-imp-brow-count", text: `${this.groupNewItemCount(group)} 条` });

      const controls = main.createDiv({ cls: "zz-imp-brow-controls" });
      if (group.candidates.length > 0) {
        const presentation = presentCandidateButtons(group.candidates, this.shelfBookCandidates());
        for (const chipMeta of presentation.chips) {
          const chip = controls.createEl("button", {
            cls: "zz-imp-cand-chip",
            attr: {
              type: "button",
              title: chipMeta.title,
              "aria-label": chipMeta.ariaLabel
            }
          });
          chip.textContent = chipMeta.label;
          chip.addEventListener("click", () => this.pickExistingBook(group, chipMeta.bookKey));
        }
        if (presentation.hiddenCount > 0) {
          controls.createSpan({ cls: "zz-imp-cand-more", text: `另 ${presentation.hiddenCount} 本见下拉` });
        }
      }
      if (group.isUnknownMeta) {
        const skipChip = controls.createEl("button", { cls: "zz-imp-cand-chip", attr: { type: "button" } });
        skipChip.textContent = "跳过此书";
        skipChip.addEventListener("click", () => this.setGroupAction(group.sourceBookId, "skip"));
      }
      this.renderBookActionSelect(controls, group, "pending");
    }
  }

  private renderStep3NewBooksSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const sourceLabel = importSourceBookTag(this.state.source ?? "kindle");
    const defaultStatus = this.host.plugin.settings.defaultStatus;
    const totalNew = groups.reduce((sum, group) => sum + this.groupNewItemCount(group), 0);
    const section = shell.createDiv({ cls: "zz-imp-group" });
    const head = section.createDiv({ cls: "zz-imp-group-head" });
    const left = head.createDiv({ cls: "zz-imp-group-head-left" });
    this.tagPill(left, "新建", "is-info");
    left.createSpan({ cls: "zz-imp-group-title", text: `将新建书籍（${groups.length} 本）` });
    left.createSpan({
      cls: "zz-imp-group-meta",
      text: `共 ${totalNew} 条新摘抄 · 来源标记 ${sourceLabel} · 默认状态「${defaultStatus}」`
    });
    const list = section.createDiv({ cls: "zz-imp-brow-list" });
    for (const group of groups) {
      const isEditing = this.state.editingNewBookId === group.sourceBookId;
      const nameError = newBookNameError(group, this.matchBooks(), this.state.groups);
      const row = list.createDiv({ cls: `zz-imp-brow${nameError ? " is-pending" : ""}` });
      const main = row.createDiv({ cls: "zz-imp-brow-main" });
      const info = main.createDiv({ cls: "zz-imp-brow-info" });
      this.tagPill(info, "将新建", "is-info");
      const displayName = group.newBookDraft.name.trim() || group.sourceTitle || "（待填写书名）";
      const title = info.createSpan({ cls: "zz-imp-brow-title", text: `《${displayName}》` });
      title.title = displayName;
      info.createSpan({ cls: "zz-imp-brow-author", text: group.newBookDraft.author.trim() || "作者留空" });
      info.createSpan({ cls: "zz-imp-brow-count", text: `${this.groupNewItemCount(group)} 条` });

      const controls = main.createDiv({ cls: "zz-imp-brow-controls" });
      const editBtn = controls.createEl("button", {
        cls: "zz-imp-text-btn",
        attr: { type: "button", "aria-expanded": isEditing ? "true" : "false" }
      });
      this.icon(editBtn, "pencil");
      editBtn.createSpan({ text: isEditing ? "完成" : "编辑" });
      editBtn.addEventListener("click", () => {
        this.state.editingNewBookId = isEditing ? null : group.sourceBookId;
        this.requestRender();
      });
      this.renderBookActionSelect(controls, group, "new");

      if (isEditing) {
        const editor = row.createDiv({ cls: "zz-imp-inline-newbook" });
        const nameField = editor.createDiv({ cls: "zz-imp-inline-field" });
        nameField.createEl("label", { text: "书名" });
        const nameInput = nameField.createEl("input", {
          cls: "zz-imp-input",
          attr: {
            type: "text",
            placeholder: "输入书名",
            "data-zz-focus": `import-new-name:${group.sourceBookId}`
          }
        });
        nameInput.value = group.newBookDraft.name;
        this.bindTextInput(nameInput, (value) => {
          this.updateGroup(group.sourceBookId, (draft) => ({
            ...draft,
            newBookDraft: { ...draft.newBookDraft, name: value }
          }));
        });
        const authorField = editor.createDiv({ cls: "zz-imp-inline-field" });
        authorField.createEl("label", { text: "作者" });
        const authorInput = authorField.createEl("input", {
          cls: "zz-imp-input",
          attr: {
            type: "text",
            placeholder: "多位用逗号分隔",
            "data-zz-focus": `import-new-author:${group.sourceBookId}`
          }
        });
        authorInput.value = group.newBookDraft.author;
        this.bindTextInput(authorInput, (value) => {
          this.updateGroup(group.sourceBookId, (draft) => ({
            ...draft,
            newBookDraft: { ...draft.newBookDraft, author: value }
          }));
        });
        editor.createSpan({
          cls: "zz-imp-fixed-meta",
          text: `来源：${group.newBookDraft.source || sourceLabel} · 状态：${group.newBookDraft.status || defaultStatus}`
        });
      }
      if (nameError) {
        const errorLine = row.createDiv({ cls: "zz-imp-newbook-error" });
        this.icon(errorLine, "alert-triangle");
        errorLine.createSpan({ text: nameError });
      }
    }
  }

  private renderStep3MatchedSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const expanded = this.state.autoMatchedExpanded;
    const totalNew = groups.reduce((sum, group) => sum + this.groupNewItemCount(group), 0);
    const diffCount = groups.filter((group) => Boolean(group.authorHint)).length;
    const section = shell.createDiv({ cls: `zz-imp-group${expanded ? "" : " is-collapsed"}` });
    const head = section.createEl("button", {
      cls: "zz-imp-group-head is-toggle",
      attr: { type: "button", "aria-expanded": expanded ? "true" : "false" }
    });
    const left = head.createDiv({ cls: "zz-imp-group-head-left" });
    const chevron = left.createSpan({ cls: `zz-imp-chevron${expanded ? " is-open" : ""}` });
    setIcon(chevron, "chevron-right");
    this.tagPill(left, "匹配", "is-ok");
    left.createSpan({ cls: "zz-imp-group-title", text: `已匹配现有书（${groups.length} 本）` });
    left.createSpan({
      cls: "zz-imp-group-meta",
      text: `共 ${totalNew} 条新摘抄${diffCount > 0 ? ` · 含 ${diffCount} 本作者写法略异` : ""}`
    });
    head.createSpan({ cls: "zz-imp-text-btn", text: expanded ? "收起" : "展开查看 / 更改" });
    head.addEventListener("click", () => {
      this.state.autoMatchedExpanded = !this.state.autoMatchedExpanded;
      this.requestRender();
    });
    if (!expanded) return;
    const list = section.createDiv({ cls: "zz-imp-brow-list" });
    for (const group of groups) {
      const row = list.createDiv({ cls: "zz-imp-brow" });
      const main = row.createDiv({ cls: "zz-imp-brow-main" });
      const info = main.createDiv({ cls: "zz-imp-brow-info" });
      this.tagPill(info, group.matchOrigin === "ledger" ? "账本记忆" : "自动匹配", "is-ok");
      const targetName = this.groupTargetName(group);
      if (group.sourceTitle === targetName) {
        info.createSpan({ cls: "zz-imp-brow-target", text: `《${targetName}》` });
      } else {
        const sourceTitle = info.createSpan({ cls: "zz-imp-brow-title", text: group.sourceTitle || "（缺失书名）" });
        sourceTitle.title = group.sourceTitle || "（缺失书名）";
        info.createSpan({ cls: "zz-imp-brow-arrow", text: "→" });
        info.createSpan({ cls: "zz-imp-brow-target", text: `《${targetName}》` });
      }
      const newCnt = this.groupNewItemCount(group);
      const overlapCnt = this.groupOverlapCount(group);
      info.createSpan({ cls: "zz-imp-brow-count", text: `${newCnt} 条新` });
      if (overlapCnt > 0) {
        this.tagPill(info, `${overlapCnt} 条重叠待合并`, "is-warn");
      }
      const incomingTag = importSourceBookTag(group.source);
      const existingSources = group.existingSources ?? [];
      const isCrossSource = existingSources.length > 0 && !hasSourceTag(existingSources, incomingTag);
      if (isCrossSource) {
        this.tagPill(info, `跨源：${existingSources.join(" + ")} → +${incomingTag}`, "is-info");
      }
      if (group.authorHint) {
        const hint = info.createSpan({ cls: "zz-imp-hint-chip", text: "作者略异" });
        hint.title = group.authorHint;
        hint.setAttribute("data-tip", group.authorHint);
        hint.setAttribute("aria-label", `作者略异：${group.authorHint}`);
      }
      const controls = main.createDiv({ cls: "zz-imp-brow-controls" });
      this.renderBookActionSelect(controls, group, "existing");

      if (!hasSourceTag(existingSources, incomingTag)) {
        const subRow = row.createDiv({ cls: "zz-imp-cross-sub" });
        const toggleLabel = subRow.createEl("label", { cls: "zz-imp-remember-skip" });
        const cb = toggleLabel.createEl("input", { attr: { type: "checkbox" } });
        cb.checked = group.appendSourceTag !== false;
        cb.addEventListener("change", () => {
          this.updateGroup(group.sourceBookId, (draft) => ({
            ...draft,
            appendSourceTag: cb.checked
          }));
        });
        toggleLabel.createSpan({
          text: `同步将 ${incomingTag} 追加到该书 source 属性${existingSources.length > 0 ? `（保留原有 ${existingSources.join(" / ")}）` : ""}`
        });
      }
    }
  }

  private renderStep3SkippedSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const expanded = this.state.skippedGroupsExpanded;
    const totalItems = groups.reduce((sum, group) => sum + this.groupItemCount(group), 0);
    const section = shell.createDiv({ cls: `zz-imp-group${expanded ? "" : " is-collapsed"}` });
    const head = section.createEl("button", {
      cls: "zz-imp-group-head is-toggle",
      attr: { type: "button", "aria-expanded": expanded ? "true" : "false" }
    });
    const left = head.createDiv({ cls: "zz-imp-group-head-left" });
    const chevron = left.createSpan({ cls: `zz-imp-chevron${expanded ? " is-open" : ""}` });
    setIcon(chevron, "chevron-right");
    this.tagPill(left, "跳过", "");
    left.createSpan({ cls: "zz-imp-group-title", text: `已跳过（${groups.length} 本）` });
    left.createSpan({ cls: "zz-imp-group-meta", text: `共 ${totalItems} 条不导入` });
    head.createSpan({ cls: "zz-imp-text-btn is-muted", text: expanded ? "收起" : "展开查看" });
    head.addEventListener("click", () => {
      this.state.skippedGroupsExpanded = !this.state.skippedGroupsExpanded;
      this.requestRender();
    });
    if (!expanded) return;
    const list = section.createDiv({ cls: "zz-imp-brow-list" });
    for (const group of groups) {
      const row = list.createDiv({ cls: "zz-imp-brow" });
      const main = row.createDiv({ cls: "zz-imp-brow-main" });
      const info = main.createDiv({ cls: "zz-imp-brow-info" });
      this.tagPill(
        info,
        group.matchOrigin === "remembered-skip"
          ? "已记住跳过"
          : (group.isOrphan ? "孤儿书目已跳过" : (group.isUnknownMeta ? "缺书名已跳过" : "本次跳过")),
        ""
      );
      const title = info.createSpan({ cls: "zz-imp-brow-title", text: group.sourceTitle || "（缺失书名）" });
      title.title = group.sourceTitle || "（缺失书名）";
      if (group.sourceAuthor) info.createSpan({ cls: "zz-imp-brow-author", text: group.sourceAuthor });
      info.createSpan({ cls: "zz-imp-brow-count", text: `${this.groupItemCount(group)} 条` });
      const controls = main.createDiv({ cls: "zz-imp-brow-controls" });
      const allowRemember = canRememberSkipBook(group);
      const remember = controls.createEl("label", {
        cls: `zz-imp-remember-skip${allowRemember ? "" : " is-disabled"}`,
        attr: {
          title: allowRemember
            ? "勾选后下次导入自动跳过此书"
            : "缺失元数据且无独立书目 ID，不能写入记住跳过"
        }
      });
      const checkbox = remember.createEl("input", { attr: { type: "checkbox" } });
      checkbox.checked = group.rememberSkip;
      if (!allowRemember) {
        checkbox.disabled = true;
      } else {
        checkbox.addEventListener("change", () => {
          this.updateGroup(group.sourceBookId, (draft) => ({
            ...draft,
            rememberSkip: checkbox.checked
          }));
        });
      }
      remember.createSpan({ text: "记住跳过此书" });
      this.renderBookActionSelect(controls, group, "skip");
    }
  }

  private renderBookActionSelect(
    parent: HTMLElement,
    group: ImportBookGroup,
    mode: "pending" | "new" | "existing" | "skip"
  ): HTMLSelectElement {
    const curVal = group.action === "pending"
      ? "__pending__"
      : group.action === "new"
        ? "__new__"
        : group.action === "skip"
          ? "__skip__"
          : `book:${group.targetBookKey || ""}`;
    const select = parent.createEl("select", {
      cls: `zz-imp-compact-select${mode === "pending" ? " is-warn" : ""}`,
      attr: { "aria-label": `选择《${group.sourceTitle || group.newBookDraft.name || "书目"}》的归属` }
    });
    if (mode === "pending") {
      const pendingOpt = select.createEl("option", { text: "— 请选择处理方式 —", attr: { value: "__pending__" } });
      if (curVal === "__pending__") pendingOpt.selected = true;
    }
    if (!group.isUnknownMeta) {
      const newOpt = select.createEl("option", { text: "＋ 新建书籍", attr: { value: "__new__" } });
      if (curVal === "__new__") newOpt.selected = true;
    }
    const skipOpt = select.createEl("option", {
      text: group.isUnknownMeta ? "跳过此书（推荐 · 禁建 Unknown）" : "跳过此书",
      attr: { value: "__skip__" }
    });
    if (curVal === "__skip__") skipOpt.selected = true;

    const seen = new Set<string>();
    const presentation = presentCandidateButtons(group.candidates, this.shelfBookCandidates());
    const optionByKey = new Map(presentation.selectOptions.map((option) => [option.bookKey, option]));
    const addBookOption = (parentEl: HTMLElement, bookKey: string, fallbackLabel: string) => {
      if (!bookKey || seen.has(bookKey)) return;
      seen.add(bookKey);
      const presented = optionByKey.get(bookKey);
      const text = presented?.label ?? fallbackLabel;
      const option = parentEl.createEl("option", {
        text,
        attr: {
          value: `book:${bookKey}`,
          title: presented?.title ?? text,
          "aria-label": presented?.ariaLabel ?? text
        }
      });
      if (curVal === `book:${bookKey}`) option.selected = true;
    };
    if (group.candidates.length > 0) {
      const optgroup = select.createEl("optgroup", { attr: { label: "推荐候选书目" } });
      for (const candidate of group.candidates) {
        addBookOption(
          optgroup,
          candidate.bookKey,
          `《${candidate.name}》${candidate.author.length > 0 ? `（${candidate.author.join(" / ")}）` : ""}`
        );
      }
    }
    const others = this.booksCache.filter((book) => {
      const key = matchKeyForBook(book);
      return !seen.has(key);
    });
    if (others.length > 0) {
      const optgroup = select.createEl("optgroup", { attr: { label: "匹配到书架现有书" } });
      for (const book of others) {
        addBookOption(
          optgroup,
          matchKeyForBook(book),
          `《${book.name}》${book.author.length > 0 ? `（${book.author.join(" / ")}）` : ""}`
        );
      }
    }
    if (group.action === "existing" && group.targetBookKey && !seen.has(group.targetBookKey)) {
      const optgroup = select.createEl("optgroup", { attr: { label: "当前匹配" } });
      const candidate = group.candidates.find((entry) => entry.bookKey === group.targetBookKey);
      addBookOption(
        optgroup,
        group.targetBookKey,
        `《${candidate?.name ?? group.targetBookKey}》${candidate?.author.length ? `（${candidate.author.join(" / ")}）` : ""}`
      );
    }
    select.value = curVal;
    select.addEventListener("change", () => {
      const value = select.value;
      if (value === "__pending__" || !value) return;
      if (value === "__new__") {
        this.setGroupAction(group.sourceBookId, "new");
        return;
      }
      if (value === "__skip__") {
        this.setGroupAction(group.sourceBookId, "skip");
        return;
      }
      if (value.startsWith("book:")) {
        this.pickExistingBook(group, value.slice(5));
      }
    });
    return select;
  }

  private pickExistingBook(group: ImportBookGroup, bookKey: string): void {
    if (!bookKey) return;
    if (this.state.editingNewBookId === group.sourceBookId) this.state.editingNewBookId = null;
    const candidate = group.candidates.find((entry) => entry.bookKey === bookKey);
    const book = this.bookByKey(bookKey);
    const authors = candidate?.author ?? book?.author ?? [];
    const authorHint = buildAuthorHintFor(group.sourceAuthor, authors);
    const existingSources = computeExistingSourcesForBook(
      book ? { bookKey: matchKeyForBook(book), source: book.source } : candidate,
      this.host.plugin.imports.getLedgerState()
    );
    const incomingTag = importSourceBookTag(group.source);
    this.updateGroup(group.sourceBookId, (draft) => ({
      ...draft,
      action: "existing",
      targetBookKey: bookKey,
      existingSources,
      appendSourceTag: !hasSourceTag(existingSources, incomingTag),
      conflictReason: undefined,
      authorHint
    }));
  }

  private goToStep4(): void {
    const summary = this.state.summary;
    if (!summary) return;
    const gate = evaluateMatchingNextGate({
      groups: this.state.groups,
      summaryPendingBooks: summary.pendingBooks,
      books: this.matchBooks(),
      previewError: this.state.previewError,
      busy: this.state.busy
    });
    if (!gate.allowed) return;
    this.resetPreviewExpansion();
    this.state.step = 4;
    this.requestRender();
  }

  private resetPreviewExpansion(): void {
    this.state.previewExpandedBookIds = defaultExpandedPreviewBookIds(
      buildPreviewBookSections(this.state.groups, this.state.classified)
    );
    this.state.deferredItemsExpanded = false;
    this.state.editingNewBookId = null;
  }

  /* ============================ Step 4：数据预览与确认 ============================ */

  private renderStep4(shell: HTMLElement): void {
    const parseResult = this.state.parseResult;
    const summary = this.state.summary;
    if (!parseResult || !summary) {
      shell.createDiv({ cls: "zz-imp-panel", text: "暂无预览数据，请返回上一步重新读取来源文件。" });
      return;
    }
    const source = parseResult.source;
    const sourceLabel = importSourceBookTag(source);
    const skipTotal = summary.importedCount + summary.ignoredCount + summary.skippedCount;
    const sections = buildPreviewBookSections(this.state.groups, this.state.classified);
    const matchedSections = sections.filter((section) => section.bucket === "matched");
    const newSections = sections.filter((section) => section.bucket === "new");
    const overlapEntries = this.state.classified.filter((entry) => Boolean(entry.overlap));
    const allIds = sections.map((section) => section.group.sourceBookId);
    const allExpanded = allIds.length > 0 && allIds.every((id) => this.state.previewExpandedBookIds.includes(id));

    const bar = shell.createDiv({ cls: "zz-imp-summary-bar" });
    const main = bar.createDiv({ cls: "zz-imp-summary-main" });
    const metrics = main.createDiv({ cls: "zz-imp-summary-metrics" });
    const addItemMetric = (label: string, value: number, suffix: string, tone = "") => {
      const span = metrics.createSpan();
      span.appendText(`${label} `);
      span.createEl("strong", {
        cls: `zz-imp-metric-num${tone ? ` ${tone}` : ""}`,
        text: String(value)
      });
      span.appendText(` ${suffix}`);
    };
    addItemMetric("预计新增", summary.newCount, "条摘抄", "is-accent");
    if (overlapEntries.length > 0) {
      metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
      addItemMetric("合并更新", summary.mergeCount, "条", "is-info");
      if (summary.undecidedMergeCount > 0) {
        metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
        metrics.createSpan({ cls: "zz-imp-tag-pill is-warn", text: `待确认合并 ${summary.undecidedMergeCount} 条` });
      }
    }
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addItemMetric("匹配现有", matchedSections.length, "本");
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addItemMetric("新建书籍", newSections.length, "本", "is-info");
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addItemMetric("跳过与忽略", skipTotal, "条");

    const summaryActions = main.createDiv({ cls: "zz-imp-summary-actions" });
    if (allIds.length > 0) {
      const expandAllBtn = summaryActions.createEl("button", {
        cls: "zz-imp-text-btn is-muted",
        attr: { type: "button" }
      });
      expandAllBtn.textContent = allExpanded ? "全部收起" : "全部展开";
      expandAllBtn.addEventListener("click", () => {
        this.state.previewExpandedBookIds = allExpanded ? [] : allIds;
        this.requestRender();
      });
    }
    if (skipTotal > 0) {
      const skipDrawerBtn = summaryActions.createEl("button", {
        cls: "zz-imp-text-btn",
        attr: { type: "button", "aria-expanded": this.state.deferredItemsExpanded ? "true" : "false" }
      });
      skipDrawerBtn.textContent = `跳过明细 (${skipTotal}) ${this.state.deferredItemsExpanded ? "▴" : "▾"}`;
      skipDrawerBtn.addEventListener("click", () => {
        this.state.deferredItemsExpanded = !this.state.deferredItemsExpanded;
        this.requestRender();
      });
    }

    if (overlapEntries.length > 0) {
      this.renderStep4OverlapSection(shell, overlapEntries, summary);
    }

    if (sections.length === 0 && overlapEntries.length === 0) {
      shell.createDiv({ cls: "zz-imp-panel zz-imp-empty", text: "本次没有预计新增或待合并的摘抄；跳过 / 忽略 / 异常项可在下方查看。" });
    } else if (sections.length > 0) {
      if (matchedSections.length > 0) {
        const matchedItems = matchedSections.reduce((sum, section) => sum + section.items.length, 0);
        this.renderStep4SectionHead(shell, "1", "匹配现有书", matchedSections.length, matchedItems, "is-ok");
        const list = shell.createDiv({ cls: "zz-imp-pbook-list" });
        for (const section of matchedSections) this.renderStep4BookCard(list, section, source);
      }
      if (newSections.length > 0) {
        const newItems = newSections.reduce((sum, section) => sum + section.items.length, 0);
        this.renderStep4SectionHead(
          shell,
          "2",
          "新建书籍",
          newSections.length,
          newItems,
          "is-info",
          `来源 ${sourceLabel}`
        );
        const list = shell.createDiv({ cls: "zz-imp-pbook-list" });
        for (const section of newSections) this.renderStep4BookCard(list, section, source);
      }
    }
    if (skipTotal > 0) this.renderStep4DeferredSection(shell, summary);

    const footer = shell.createDiv({ cls: "zz-imp-footer-bar" });
    const status = footer.createDiv({ cls: "zz-imp-footer-status" });
    const pending = summary.pendingBooks;
    const gate = evaluateImportConfirmation({
      summary,
      classified: this.state.classified,
      groups: this.state.groups,
      ledger: this.host.plugin.imports.getLedgerState(),
      books: this.matchBooks(),
      previewError: this.state.previewError,
      busy: this.state.busy
    });
    if (pending > 0) {
      const warn = status.createSpan({ cls: "zz-imp-warn-text" });
      this.icon(warn, "alert-triangle", "zz-icon zz-imp-inline-icon");
      warn.createSpan({ text: `还有 ${pending} 本书需要确认，请返回上一步调整` });
    } else if (gate.undecidedMergeCount > 0) {
      const warn = status.createSpan({ cls: "zz-imp-warn-text" });
      this.icon(warn, "alert-triangle", "zz-icon zz-imp-inline-icon");
      warn.createSpan({ text: `还有 ${gate.undecidedMergeCount} 条跨源重叠未确认是否合并，请先在上方逐条确认或点击批量处理` });
    } else if (this.state.previewError) {
      const err = status.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(err, "alert-triangle", "zz-icon zz-imp-inline-icon");
      err.createSpan({ text: `预览存在错误：${this.state.previewError}` });
    } else if (gate.action === "ledger-only") {
      const ready = status.createSpan();
      this.icon(ready, "check-circle", "zz-icon zz-imp-inline-icon");
      ready.appendText(`无新增摘抄卡片，将写入账本：${describeImportLedgerWork(gate)}`);
    } else if (gate.action === "noop") {
      status.createSpan({
        cls: "zz-imp-muted-text",
        text: gate.reason ?? "当前没有需要新建的摘抄或需要写入账本的确认结果"
      });
    } else if (gate.action === "blocked") {
      status.createSpan({ cls: "zz-imp-muted-text", text: gate.reason ?? "当前暂不可确认" });
    } else {
      const ready = status.createSpan();
      this.icon(ready, "check-circle", "zz-icon zz-imp-inline-icon");
      const parts: string[] = [];
      if (summary.newCount > 0) parts.push(`新建 ${summary.newCount} 条摘抄`);
      if (summary.mergeCount > 0) parts.push(`合并更新 ${summary.mergeCount} 张现有卡`);
      if (newSections.length > 0) parts.push(`新建 ${newSections.length} 本书`);
      ready.appendText(`将${parts.join("、")}（跳过 ${skipTotal} 条）`);
      const ledgerWork = describeImportLedgerWork(gate);
      if (ledgerWork) ready.appendText(` · 同时写入账本：${ledgerWork}`);
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, "上一步：修改书目", {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: this.state.busy,
      onClick: () => {
        this.state.step = 3;
        this.requestRender();
      }
    });
    const confirmButton = this.button(footerActions, gate.label, {
      icon: "download",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: !gate.allowed,
      onClick: () => this.startImport()
    });
    if (!gate.allowed && gate.reason) confirmButton.title = gate.reason;
  }

  private renderStep4OverlapSection(
    shell: HTMLElement,
    overlapEntries: readonly ClassifiedImportItem[],
    summary: ImportPreviewSummary
  ): void {
    const wrap = shell.createDiv({ cls: "zz-imp-overlap-section" });
    const head = wrap.createDiv({ cls: "zz-imp-overlap-head" });
    const headLeft = head.createDiv({ cls: "zz-imp-overlap-head-left" });
    this.tagPill(headLeft, "跨源重叠", "is-warn");
    headLeft.createSpan({
      cls: "zz-imp-group-title",
      text: `相同/相似摘抄合并确认（${overlapEntries.length} 条${summary.undecidedMergeCount > 0 ? ` · 剩余 ${summary.undecidedMergeCount} 条未确认` : " · 已全部确认"}）`
    });
    const batch = head.createDiv({ cls: "zz-imp-overlap-batch" });
    this.button(batch, "全部按推荐合并", {
      cls: "zz-btn-sm zz-btn-primary",
      onClick: () => this.applyBatchMergeDecision(overlapEntries, "recommended")
    });
    this.button(batch, "全部跳过保留现有", {
      cls: "zz-btn-sm",
      onClick: () => this.applyBatchMergeDecision(overlapEntries, "skip")
    });
    this.button(batch, "全部另建新卡", {
      cls: "zz-btn-sm",
      onClick: () => this.applyBatchMergeDecision(overlapEntries, "new")
    });

    const list = wrap.createDiv({ cls: "zz-imp-overlap-list" });
    overlapEntries.forEach((entry, index) => {
      const overlap = entry.overlap!;
      const item = entry.item;
      const decision = resolveOverlapDecision(overlap, entry.mergeDecision);
      const isUndecided = decision.action === "undecided";
      const isMerge = decision.action === "merge";
      const isSkip = decision.action === "skip";
      const isNew = decision.action === "new";

      const card = list.createDiv({ cls: `zz-imp-overlap-card${isUndecided ? " is-undecided" : ""}` });
      const cardHead = card.createDiv({ cls: "zz-imp-overlap-card-head" });
      const cardMeta = cardHead.createDiv({ cls: "zz-imp-overlap-card-meta" });
      cardMeta.createSpan({ cls: "zz-imp-overlap-idx", text: `#${index + 1}` });
      const bookTitle = entry.group ? this.groupTargetName(entry.group) || entry.group.sourceTitle : item.sourceBookTitle;
      cardMeta.createEl("strong", { text: `《${bookTitle}》` });
      const kindLabel = overlap.kind === "same-quote-new-note"
        ? "原文相同 · 新来源补充批注"
        : overlap.kind === "same-quote-both-notes"
          ? "原文相同 · 双端均有不同批注"
          : `原文局部重叠 · 相似度 ${overlap.similarity}%`;
      this.tagPill(cardMeta, kindLabel, overlap.kind === "fuzzy-quote" ? "is-info" : "is-warn");

      const statusPillText = isUndecided
        ? "待确认"
        : isMerge
          ? "已选：合并到现有卡片"
          : isSkip
            ? "已选：跳过保留现有"
            : "已选：另建独立新卡";
      const statusTone = isUndecided ? "is-danger" : isMerge ? "is-ok" : isNew ? "is-info" : "";
      this.tagPill(cardHead, statusPillText, statusTone);

      const grid = card.createDiv({ cls: "zz-imp-diff-grid" });
      // 左侧：现有卡片
      const leftCol = grid.createDiv({ cls: "zz-imp-diff-col" });
      const leftTop = leftCol.createDiv({ cls: "zz-imp-diff-col-head" });
      const leftTitle = leftTop.createDiv({ cls: "zz-imp-diff-col-title" });
      leftTitle.createSpan({ text: "现有卡片（Obsidian）" });
      if (overlap.existingSources.length > 0) {
        for (const src of overlap.existingSources) {
          this.tagPill(leftTitle, importSourceLabel(src), sourcePillTone(src));
        }
      } else {
        this.tagPill(leftTitle, "已有卡片", "");
      }
      if (overlap.existingDate) leftTop.createSpan({ cls: "zz-imp-diff-date", text: overlap.existingDate });
      const leftQuote = leftCol.createDiv({ cls: "zz-imp-diff-box" });
      leftQuote.createDiv({ cls: "zz-imp-diff-box-label", text: "原文 quote" });
      leftQuote.createDiv({ cls: "zz-imp-diff-box-text", text: overlap.existingQuote || "（无原文）" });
      const leftNote = leftCol.createDiv({ cls: "zz-imp-diff-box" });
      leftNote.createDiv({ cls: "zz-imp-diff-box-label", text: "现有批注 insight" });
      if (overlap.existingInsight) {
        renderInsightRich(leftNote, overlap.existingInsight, { cls: "zz-insight-rich zz-imp-diff-rich" });
      } else {
        leftNote.createDiv({ cls: "zz-imp-diff-empty", text: "（空 · 尚无批注）" });
      }
      leftCol.createDiv({ cls: "zz-imp-diff-path", text: overlap.cardPath });

      // 右侧：本次导入
      const rightCol = grid.createDiv({ cls: "zz-imp-diff-col" });
      const rightTop = rightCol.createDiv({ cls: "zz-imp-diff-col-head" });
      const rightTitle = rightTop.createDiv({ cls: "zz-imp-diff-col-title" });
      rightTitle.createSpan({ text: "本次导入（新来源）" });
      this.tagPill(rightTitle, importSourceLabel(item.source), sourcePillTone(item.source));
      rightTop.createSpan({ cls: "zz-imp-diff-date", text: item.createdText });
      const rightQuote = rightCol.createDiv({ cls: "zz-imp-diff-box" });
      rightQuote.createDiv({
        cls: "zz-imp-diff-box-label",
        text: overlap.kind === "fuzzy-quote"
          ? overlap.incomingQuoteReplacesExisting
            ? "原文 quote（与现有不同，默认保留现有；替换需显式确认）"
            : "原文 quote（高亮为新增范围）"
          : "原文 quote（与现有一致）"
      });
      const diffParts = overlap.kind === "fuzzy-quote"
        ? computeQuoteDiffParts(overlap.existingQuote, item.quote)
        : null;
      const rightQuoteText = rightQuote.createDiv({ cls: "zz-imp-diff-box-text" });
      if (diffParts) {
        if (diffParts.prefix) rightQuoteText.createSpan({ cls: "zz-imp-diff-added", text: diffParts.prefix });
        rightQuoteText.createSpan({ cls: "zz-imp-diff-shared", text: diffParts.shared });
        if (diffParts.suffix) rightQuoteText.createSpan({ cls: "zz-imp-diff-added", text: diffParts.suffix });
      } else {
        rightQuoteText.textContent = item.quote || "（无原文）";
      }
      const rightNote = rightCol.createDiv({ cls: "zz-imp-diff-box is-incoming" });
      rightNote.createDiv({ cls: "zz-imp-diff-box-label", text: "新来源批注" });
      if (item.insight) {
        renderInsightRich(rightNote, item.insight, { cls: "zz-insight-rich zz-imp-diff-rich" });
      } else {
        rightNote.createDiv({ cls: "zz-imp-diff-empty", text: "（空 · 无批注）" });
      }
      if (typeof item.extra.chapter === "string" && item.extra.chapter) {
        rightCol.createDiv({ cls: "zz-imp-diff-path", text: `章节定位（仅存账本）：${item.extra.chapter}` });
      }

      // 选择合并时展示实时合并预览
      if (isMerge) {
        const previewBox = card.createDiv({ cls: "zz-imp-merge-preview" });
        const previewHead = previewBox.createDiv({ cls: "zz-imp-merge-preview-head" });
        previewHead.createSpan({ text: "合并后写入预览（保留思考卡片、标签、心情与教练点评不变；默认保留现有原文）" });
        if (overlap.kind === "fuzzy-quote") {
          const quoteOpt = previewHead.createEl("label", { cls: "zz-imp-remember-skip" });
          const cb = quoteOpt.createEl("input", { attr: { type: "checkbox" } });
          if (overlap.incomingQuoteReplacesExisting) {
            cb.checked = Boolean(decision.replaceQuote);
            cb.addEventListener("change", () => {
              this.setMergeDecision(item.sourceId, {
                action: "merge",
                updateQuote: cb.checked,
                replaceQuote: cb.checked
              });
            });
            quoteOpt.createSpan({ text: "用新来源原文整段替换现有原文（需显式确认；默认保留现有原文）" });
          } else {
            cb.checked = Boolean(decision.updateQuote);
            cb.addEventListener("change", () => {
              this.setMergeDecision(item.sourceId, {
                action: "merge",
                updateQuote: cb.checked,
                replaceQuote: false
              });
            });
            quoteOpt.createSpan({ text: "同步扩展原文为更完整片段（现有原文作为子串保留，仅追加前后缀）" });
          }
        }
        const previewBody = previewBox.createDiv({ cls: "zz-imp-merge-preview-body" });
        if (overlap.kind === "fuzzy-quote") {
          const qLine = previewBody.createDiv({ cls: "zz-imp-merge-preview-line" });
          qLine.createSpan({ cls: "zz-imp-diff-box-label", text: "quote：" });
          const containmentDiff = computeQuoteDiffParts(overlap.existingQuote, item.quote);
          if (decision.replaceQuote) {
            const replaceDiff = computeQuoteReplaceDiff(overlap.existingQuote, item.quote);
            if (replaceDiff) {
              qLine.createSpan({ text: "（已显式确认整段替换现有原文）" });
              const qBox = previewBody.createDiv({ cls: "zz-imp-merge-preview-line zz-imp-diff-box-text" });
              if (replaceDiff.commonPrefix) {
                qBox.createSpan({ cls: "zz-imp-diff-shared", text: replaceDiff.commonPrefix });
              }
              if (replaceDiff.removed) {
                qBox.createSpan({ cls: "zz-imp-diff-removed", text: replaceDiff.removed });
              }
              if (replaceDiff.added) {
                qBox.createSpan({ cls: "zz-imp-diff-added", text: replaceDiff.added });
              }
              if (replaceDiff.commonSuffix) {
                qBox.createSpan({ cls: "zz-imp-diff-shared", text: replaceDiff.commonSuffix });
              }
              previewBody.createDiv({
                cls: "zz-imp-diff-box-label",
                text: "红色删除线为现有原文被替换部分，高亮为新增部分"
              });
            } else {
              qLine.createSpan({ text: mergeQuoteText(overlap.existingQuote, item.quote, true, { allowReplace: true }) ?? overlap.existingQuote });
            }
          } else if (decision.updateQuote && containmentDiff) {
            qLine.createSpan({ text: "（在现有原文基础上扩展，现有原文作为子串保留）" });
            const qBox = previewBody.createDiv({ cls: "zz-imp-merge-preview-line zz-imp-diff-box-text" });
            if (containmentDiff.prefix) {
              qBox.createSpan({ cls: "zz-imp-diff-added", text: containmentDiff.prefix });
            }
            qBox.createSpan({ cls: "zz-imp-diff-shared", text: containmentDiff.shared });
            if (containmentDiff.suffix) {
              qBox.createSpan({ cls: "zz-imp-diff-added", text: containmentDiff.suffix });
            }
          } else {
            qLine.createSpan({ text: "保留现有原文不变（不修改 quote）" });
          }
        }
        const mergedNote = mergeInsightText(overlap.existingInsight, item.insight, item.source, item.createdText);
        if (mergedNote) {
          previewBody.createDiv({ cls: "zz-imp-diff-box-label", text: "insight（工作台渲染效果）：" });
          renderInsightRich(previewBody, mergedNote, { cls: "zz-insight-rich zz-imp-diff-rich" });
        }
      }

      const actions = card.createDiv({ cls: "zz-imp-overlap-actions" });
      actions.createSpan({ cls: "zz-imp-overlap-actions-label", text: "处理方式：" });
      const btnRow = actions.createDiv({ cls: "zz-imp-overlap-btn-row" });
        const mergeLabel = !overlap.existingInsight ? "填入批注到现有卡（推荐）" : "追加合并批注（推荐）";
        const mkChoice = (label: string, action: "merge" | "skip" | "new", active: boolean, tone: string) => {
        const btn = btnRow.createEl("button", {
          cls: `zz-imp-choice-btn${active ? ` is-active ${tone}` : ""}`,
          attr: { type: "button" },
          text: label
        });
        btn.addEventListener("click", () => {
          this.setMergeDecision(item.sourceId, {
            action,
            updateQuote: action === "merge" ? Boolean(decision.updateQuote) : false,
            replaceQuote: action === "merge" ? Boolean(decision.replaceQuote) : false
          });
        });
      };
      mkChoice(mergeLabel, "merge", isMerge, "is-ok");
      mkChoice("跳过，保留现有不变", "skip", isSkip, "is-muted");
      mkChoice("另建一张新卡片", "new", isNew, "is-info");
    });
  }

  private setMergeDecision(sourceId: string, decision: ImportMergeDecision): void {
    this.state.mergeDecisions = {
      ...this.state.mergeDecisions,
      [sourceId]: decision
    };
    this.recomputePreview();
    this.requestRender();
  }

  private applyBatchMergeDecision(
    overlapEntries: readonly ClassifiedImportItem[],
    mode: "recommended" | "skip" | "new"
  ): void {
    const next = { ...this.state.mergeDecisions };
    for (const entry of overlapEntries) {
      const overlap = entry.overlap;
      if (!overlap) continue;
      if (mode === "recommended") {
        next[entry.item.sourceId] = {
          action: overlap.recommended,
          updateQuote: overlap.recommended === "merge" ? overlap.incomingQuoteMoreComplete : false,
          replaceQuote: false
        };
      } else {
        next[entry.item.sourceId] = { action: mode, updateQuote: false, replaceQuote: false };
      }
    }
    this.state.mergeDecisions = next;
    this.recomputePreview();
    this.requestRender();
  }

  private renderStep4SectionHead(
    shell: HTMLElement,
    index: string,
    label: string,
    bookCount: number,
    itemCount: number,
    tone: "" | "is-ok" | "is-info",
    extra = ""
  ): void {
    const head = shell.createDiv({ cls: "zz-imp-section-head" });
    const labelWrap = head.createDiv({ cls: "zz-imp-section-label" });
    this.tagPill(labelWrap, index, tone);
    labelWrap.createSpan({
      text: `${label}（${bookCount} 本 · ${itemCount} 条新摘抄${extra ? ` · ${extra}` : ""}）`
    });
  }

  private renderStep4BookCard(
    parent: HTMLElement,
    section: {
      group: ImportBookGroup;
      bucket: "matched" | "new";
      label: string;
      items: ClassifiedImportItem[];
      nonNewCount: number;
    },
    source: ImportSource
  ): void {
    const group = section.group;
    const isOpen = this.state.previewExpandedBookIds.includes(group.sourceBookId);
    const targetBook = this.bookByKey(group.targetBookKey);
    const candidate = group.candidates.find((entry) => entry.bookKey === group.targetBookKey);
    const bookName = section.bucket === "matched"
      ? (targetBook?.name ?? candidate?.name ?? group.sourceTitle)
      : (group.newBookDraft.name.trim() || group.sourceTitle);
    const bookAuthor = section.bucket === "matched"
      ? ((targetBook?.author?.join(" / ") || candidate?.author?.join(" / ") || group.sourceAuthor) || "")
      : group.newBookDraft.author;
    const card = parent.createDiv({ cls: `zz-imp-pbook-card${isOpen ? " is-open" : ""}` });
    const head = card.createEl("button", {
      cls: "zz-imp-pbook-head",
      attr: { type: "button", "aria-expanded": isOpen ? "true" : "false" }
    });
    const left = head.createDiv({ cls: "zz-imp-pbook-left" });
    const chevron = left.createSpan({ cls: `zz-imp-chevron${isOpen ? " is-open" : ""}` });
    setIcon(chevron, "chevron-right");
    this.tagPill(left, section.bucket === "matched" ? "匹配现有" : "新建书籍", section.bucket === "matched" ? "is-ok" : "is-info");
    left.createEl("strong", { cls: "zz-imp-pbook-name", text: `《${bookName}》` });
    if (bookAuthor) left.createSpan({ cls: "zz-imp-pbook-author", text: bookAuthor });
    const right = head.createDiv({ cls: "zz-imp-pbook-right" });
    right.createEl("strong", { cls: "zz-imp-pbook-count", text: `+${section.items.length} 条` });
    if (section.nonNewCount > 0) right.createSpan({ text: `· 跳过 ${section.nonNewCount}` });
    head.addEventListener("click", () => {
      if (isOpen) {
        this.state.previewExpandedBookIds = this.state.previewExpandedBookIds.filter((id) => id !== group.sourceBookId);
      } else {
        this.state.previewExpandedBookIds = [...this.state.previewExpandedBookIds, group.sourceBookId];
      }
      this.requestRender();
    });
    if (!isOpen) return;
    const list = card.createDiv({ cls: "zz-imp-ex-list" });
    for (const entry of section.items) this.renderStep4ItemRow(list, entry, source);
  }

  private renderStep4ItemRow(parent: HTMLElement, entry: ClassifiedImportItem, source: ImportSource): void {
    const item = entry.item;
    const row = parent.createDiv({ cls: "zz-imp-ex-row" });
    row.createDiv({ cls: "zz-imp-quote", text: item.quote || "（无划线正文）" });
    if (item.insight) {
      const insight = row.createDiv({ cls: "zz-imp-insight" });
      insight.createEl("strong", { text: "感悟 / 笔记：" });
      renderInsightRich(insight, item.insight, { cls: "zz-insight-rich zz-imp-inline-rich" });
    }
    const meta = row.createDiv({ cls: "zz-imp-ex-meta" });
    const metaLeft = meta.createDiv({ cls: "zz-imp-ex-meta-left" });
    const badges = this.itemBadges(item).filter(
      (badge) => badge !== "页码写入 page" && badge !== "仅位置信息 · page 留空" && badge !== "页码/章节留空"
    );
    for (const badge of badges) metaLeft.createSpan({ cls: "zz-mini-badge is-done", text: badge });
    metaLeft.createSpan({
      cls: "zz-imp-ex-page",
      text: item.page !== undefined
        ? `第 ${item.page} 页`
        : source === "kindle"
          ? "仅位置 · 页码留空"
          : "EPUB · 页码留空"
    });
    const planned = this.state.plannedPaths[item.sourceId];
    const fileName = planned ? planned.split("/").pop() : `${DEFAULT_EXCERPT_FILE_PREFIX}_${item.filenameStamp}.md`;
    meta.createSpan({ cls: "zz-imp-ex-file", text: `${item.createdText} · ${fileName}` });
  }

  private renderStep4DeferredSection(shell: HTMLElement, summary: ImportPreviewSummary): void {
    const expanded = this.state.deferredItemsExpanded;
    const skipTotal = summary.importedCount + summary.ignoredCount + summary.skippedCount;
    const section = shell.createDiv({ cls: `zz-imp-group${expanded ? "" : " is-collapsed"}` });
    const head = section.createEl("button", {
      cls: "zz-imp-group-head is-toggle",
      attr: { type: "button", "aria-expanded": expanded ? "true" : "false" }
    });
    const left = head.createDiv({ cls: "zz-imp-group-head-left" });
    const chevron = left.createSpan({ cls: `zz-imp-chevron${expanded ? " is-open" : ""}` });
    setIcon(chevron, "chevron-right");
    left.createSpan({
      cls: "zz-imp-group-title",
      text: `跳过、已导入与忽略明细（${skipTotal} 条）`
    });
    left.createSpan({
      cls: "zz-imp-group-meta",
      text: `已导入 ${summary.importedCount} · 已删除忽略 ${summary.ignoredCount} · 非范围/异常 ${summary.skippedCount}`
    });
    head.createSpan({ cls: "zz-imp-text-btn is-muted", text: expanded ? "收起" : "展开查看" });
    head.addEventListener("click", () => {
      this.state.deferredItemsExpanded = !this.state.deferredItemsExpanded;
      this.requestRender();
    });
    if (!expanded) return;
    const parseResult = this.state.parseResult;
    if (!parseResult) return;
    const body = section.createDiv({ cls: "zz-imp-deferred-body" });
    const classified = this.state.classified;
    const imported = classified.filter((entry) => entry.bucket === "imported");
    const ignored = classified.filter((entry) => entry.bucket === "ignored");
    const skippedEntries = classified.filter((entry) => entry.bucket === "skipped");
    const skippedRecords = parseResult.skippedRecords;

    if (imported.length > 0) {
      const bucket = body.createDiv({ cls: "zz-imp-skip-bucket" });
      bucket.createDiv({
        cls: "zz-imp-skip-bucket-title",
        text: `已导入跳过（${summary.importedCount} 条 · Local-first 保留本地编辑）`
      });
      for (const entry of imported) {
        const heading = `${entry.group?.sourceTitle || "未匹配书目"} · ${entry.item.createdText}`;
        this.renderDeferredRow(bucket, heading, entry.item.quote || entry.item.insight || "（无划线正文）", "已存在", "");
      }
    }
    if (ignored.length > 0) {
      const bucket = body.createDiv({ cls: "zz-imp-skip-bucket" });
      bucket.createDiv({
        cls: "zz-imp-skip-bucket-title is-warn",
        text: `已删除忽略（${summary.ignoredCount} 条 · 账本墓碑保护不复活）`
      });
      for (const entry of ignored) {
        const heading = `${entry.group?.sourceTitle || "未匹配书目"} · ${entry.item.createdText}`;
        this.renderDeferredRow(
          bucket,
          heading,
          entry.item.quote || entry.item.insight || "（无划线正文）",
          "",
          "",
          () => void this.restoreIgnoredInline(entry.item.sourceId)
        );
      }
    }
    if (skippedEntries.length > 0 || skippedRecords.length > 0) {
      const bucket = body.createDiv({ cls: "zz-imp-skip-bucket" });
      bucket.createDiv({
        cls: "zz-imp-skip-bucket-title is-muted",
        text: `非范围 / 异常 / 跳过书目（${summary.skippedCount} 条）`
      });
      for (const entry of skippedEntries) {
        const heading = `${entry.group?.sourceTitle || "未匹配书目"} · ${entry.item.createdText}`;
        this.renderDeferredRow(
          bucket,
          heading,
          entry.item.quote || entry.item.insight || "（无划线正文）",
          entry.label,
          "is-warn"
        );
      }
      for (const record of skippedRecords) {
        const sourceMeta = record.sourceDate || importSourceLabel(record.source);
        const heading = `${record.bookTitle || "（非范围 / 异常条目）"} · ${sourceMeta}${record.count > 1 ? ` · ${record.count} 条` : ""}`;
        this.renderDeferredRow(
          bucket,
          heading,
          record.quotePreview || "（无摘抄正文）",
          record.label,
          "is-warn"
        );
      }
    }
  }

  private renderDeferredRow(
    parent: HTMLElement,
    heading: string,
    quote: string,
    tagLabel: string,
    tagTone: "" | "is-ok" | "is-warn" | "is-danger" | "is-info",
    onRestore?: () => void
  ): void {
    const row = parent.createDiv({ cls: "zz-imp-skip-item" });
    const main = row.createDiv({ cls: "zz-imp-skip-item-main" });
    main.createDiv({ cls: "zz-imp-skip-item-meta", text: heading });
    main.createDiv({ cls: "zz-imp-skip-item-quote", text: quote });
    if (tagLabel) this.tagPill(row, tagLabel, tagTone);
    if (onRestore) {
      this.button(row, "恢复本次导入", {
        icon: "rotate-ccw",
        cls: "zz-btn-sm",
        onClick: onRestore
      });
    }
  }

  private groupItemCount(group: ImportBookGroup): number {
    return this.state.classified.filter((entry) => entry.group?.sourceBookId === group.sourceBookId).length;
  }

  private groupNewItemCount(group: ImportBookGroup): number {
    return this.state.classified.filter(
      (entry) => entry.group?.sourceBookId === group.sourceBookId && entry.bucket === "new"
    ).length;
  }

  private groupOverlapCount(group: ImportBookGroup): number {
    return this.state.classified.filter(
      (entry) => entry.group?.sourceBookId === group.sourceBookId && Boolean(entry.overlap)
    ).length;
  }

  private groupTargetName(group: ImportBookGroup): string {
    const candidate = group.candidates.find((entry) => entry.bookKey === group.targetBookKey);
    return candidate?.name ?? this.bookByKey(group.targetBookKey)?.name ?? group.targetBookKey;
  }

  private shelfBookCandidates(): ImportBookCandidate[] {
    return this.booksCache
      .map((book) => ({
        bookKey: matchKeyForBook(book),
        name: book.name,
        author: book.author,
        excerptCount: book.excerptCount,
        path: book.path
      }));
  }

  private updateGroup(
    sourceBookId: string,
    updater: (draft: ImportBookGroup) => ImportBookGroup
  ): void {
    const groups = this.state.groups.map((group) => {
      if (group.sourceBookId !== sourceBookId) return group;
      const draft: ImportBookGroup = {
        ...group,
        candidates: group.candidates.map((candidate) => ({ ...candidate })),
        newBookDraft: { ...group.newBookDraft }
      };
      const next = updater(draft);
      if (group.createdBookKey) {
        const decisionChanged = next.action !== "new"
          || next.action !== group.action
          || next.newBookDraft.name.trim() !== group.newBookDraft.name.trim()
          || next.newBookDraft.author.trim() !== group.newBookDraft.author.trim()
          || next.newBookDraft.status !== group.newBookDraft.status
          || next.targetBookKey !== group.targetBookKey;
        if (decisionChanged) {
          const copy = { ...next };
          delete copy.createdBookKey;
          delete copy.createdBookName;
          delete copy.createdBookBasename;
          return copy;
        }
      }
      return next;
    });
    this.state.groups = groups;
    this.recomputePreview();
    this.requestRender();
  }

  private setGroupAction(sourceBookId: string, action: "existing" | "new" | "skip"): void {
    if (action !== "new" && this.state.editingNewBookId === sourceBookId) {
      this.state.editingNewBookId = null;
    }
    this.updateGroup(sourceBookId, (draft) => {
      if (action === "skip") {
        return { ...draft, action, targetBookKey: "" };
      }
      if (action === "new") {
        const name = draft.newBookDraft.name.trim() || (draft.isUnknownMeta ? "" : draft.sourceTitle);
        return {
          ...draft,
          action,
          targetBookKey: "",
          conflictReason: undefined,
          authorHint: undefined,
          newBookDraft: {
            ...draft.newBookDraft,
            name,
            author: draft.newBookDraft.author,
            status: draft.newBookDraft.status || this.host.plugin.settings.defaultStatus,
            source: importSourceBookTag(draft.source)
          }
        };
      }
      return { ...draft, action, targetBookKey: draft.targetBookKey };
    });
  }

  private itemBadges(item: ImportParsedItem): string[] {
    const badges: string[] = [];
    if (item.source === "kindle") {
      const noteCount = typeof item.extra.mergedNoteCount === "number" ? item.extra.mergedNoteCount : 0;
      const overlapCount = typeof item.extra.mergedOverlapCount === "number" ? item.extra.mergedOverlapCount : 0;
      if (noteCount > 0) badges.push(`合并 ${noteCount} 条笔记`);
      if (overlapCount > 0) badges.push("位置重叠已合并");
      if (item.page !== undefined) badges.push("页码写入 page");
      else badges.push("仅位置信息 · page 留空");
      badges.push("chapter 留空");
    } else if (item.source === "tauriview") {
      if (item.insight) badges.push("含 TauriView 批注");
      if (item.extra.fav === true) badges.push("★ 收藏");
      badges.push("页码/章节留空");
      if (item.unstableId) badges.push("ID 缺失 · 回退哈希");
    } else {
      if (item.insight) badges.push("含 Apple 笔记");
      if (item.extra.representativeFallback === true) badges.push("已回退 representativeText");
      badges.push("页码/章节留空");
      if (item.unstableId) badges.push("UUID 缺失 · 回退本机 PK");
    }
    if (item.dateFallback) badges.push("来源时间缺失 · 回退导入日");
    return badges;
  }

  private async restoreIgnoredInline(sourceId: string): Promise<void> {
    try {
      const removed = await this.host.plugin.imports.restoreIgnored([sourceId]);
      if (removed > 0) new Notice("已恢复本次导入：下次导入时将重新创建该卡片");
      this.recomputePreview();
      this.requestRender();
    } catch (error) {
      new Notice(`恢复导入失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /* ============================ 批量执行 / 结果 ============================ */

  private startImport(): void {
    const parseResult = this.state.parseResult;
    const summary = this.state.summary;
    if (!parseResult || !summary) return;
    if (this.state.execState === "running") return;
    const gate = evaluateImportConfirmation({
      summary,
      classified: this.state.classified,
      groups: this.state.groups,
      ledger: this.host.plugin.imports.getLedgerState(),
      books: this.matchBooks(),
      previewError: this.state.previewError,
      busy: this.state.busy
    });
    if (!gate.allowed) return;
    this.cancelRequested = false;
    this.state.execState = "running";
    this.state.step = 5;
    this.state.execError = null;
    this.state.lastResult = null;
    this.state.execProgress = {
      done: 0,
      total: gate.newItemCount + gate.mergeItemCount,
      currentLabel: gate.action === "ledger-only" ? "正在写入账本确认结果…" : `准备写入 ${this.excerptsFolderLabel()} …`,
      recentLogs: []
    };
    this.lastProgressRenderAt = 0;
    this.requestRender();
    const groups = this.state.groups;
    const mergeDecisions = { ...this.state.mergeDecisions };
    const confirmedPreview: ImportPreview = {
      parseResult,
      groups,
      classified: this.state.classified,
      summary,
      plannedPaths: this.state.plannedPaths
    };
    void this.host.plugin.imports
      .executeImport({
        parseResult,
        groups,
        mergeDecisions,
        confirmedPreview,
        onProgress: (progress) => {
          this.applyProgress(progress);
        },
        shouldCancel: () => this.cancelRequested
      })
      .then((result) => {
        this.state.lastResult = result;
        this.state.execState = result.wasCancelled ? "cancelled" : "done";
        this.state.execError = null;
      })
      .catch((error) => {
        this.state.execState = "done";
        this.state.execError = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        this.requestRender();
      });
  }

  private retryFailed(): void {
    const result = this.state.lastResult;
    if (!result || result.failedItems.length === 0) return;
    if (this.state.execState === "running") return;
    this.cancelRequested = false;
    this.state.execState = "running";
    this.state.execError = null;
    this.state.execProgress = {
      done: 0,
      total: result.failedItems.length,
      currentLabel: "准备重试失败项…",
      recentLogs: []
    };
    this.lastProgressRenderAt = 0;
    this.requestRender();
    void this.host.plugin.imports
      .retryFailedImport({
        result,
        onProgress: (progress) => {
          this.applyProgress(progress);
        },
        shouldCancel: () => this.cancelRequested
      })
      .then((updated) => {
        this.state.lastResult = updated;
        this.state.execState = updated.wasCancelled ? "cancelled" : "done";
        this.state.execError = null;
      })
      .catch((error) => {
        this.state.execState = "done";
        this.state.execError = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        this.requestRender();
      });
  }

  private renderStep5(shell: HTMLElement): void {
    if (this.state.execState === "running") {
      this.renderProgress(shell);
      return;
    }
    if (this.state.execError) {
      this.renderExecError(shell);
      return;
    }
    const result = this.state.lastResult;
    if (!result) {
      const panel = shell.createDiv({ cls: "zz-imp-panel zz-imp-empty" });
      panel.createSpan({ text: "暂无导入结果，请返回数据预览开始导入。" });
      this.button(panel, "返回数据预览", {
        cls: "zz-btn-sm",
        onClick: () => void this.backToPreview()
      });
      return;
    }
    this.renderResult(shell, result);
  }

  private renderProgress(shell: HTMLElement): void {
    const progress = this.state.execProgress;
    const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 100;
    const isRetry = Boolean(this.state.lastResult && this.state.lastResult.failedItems.length > 0);
    const card = shell.createDiv({ cls: "zz-imp-progress-card" });
    const head = card.createDiv({ cls: "zz-imp-progress-head" });
    const headText = head.createDiv();
    headText.createEl("h2", { text: isRetry ? "正在重试失败项…" : "正在批量写入摘抄卡片…" });
    headText.createDiv({ cls: "zz-imp-progress-sub", text: progress.currentLabel || `准备写入 ${this.excerptsFolderLabel()} …` });
    head.createDiv({ cls: "zz-imp-progress-count", text: `${progress.done} / ${progress.total}（${pct}%）` });
    const track = card.createDiv({ cls: "zz-imp-progress-track" });
    const fill = track.createDiv({ cls: "zz-imp-progress-fill" });
    fill.style.width = `${pct}%`;

    const logBox = card.createDiv({ cls: "zz-imp-progress-logs" });
    const logs = progress.recentLogs.length > 0
      ? progress.recentLogs
      : [{ ok: true, text: progress.currentLabel || `正在准备写入 ${this.excerptsFolderLabel()} …` }];
    for (const log of logs) {
      const row = logBox.createDiv({ cls: "zz-imp-progress-log-row" });
      const iconSpan = row.createSpan({ cls: log.ok ? "zz-imp-log-ok" : "zz-imp-log-warn" });
      setIcon(iconSpan, log.ok ? "check" : "history");
      row.createSpan({ cls: "zz-imp-progress-log-text", text: log.text });
    }

    const foot = card.createDiv({ cls: "zz-imp-progress-foot" });
    foot.createSpan({
      cls: "zz-imp-progress-note",
      text: "批量静默建卡中，完成后仅显示统一摘要提示（避免逐条弹出 Notice 打扰）；取消后已写入卡片保留不回滚。"
    });
    this.button(foot, this.cancelRequested ? "正在取消剩余导入…" : "取消剩余导入", {
      icon: "x",
      cls: "zz-btn-sm zz-btn-danger-ghost",
      disabled: this.cancelRequested,
      onClick: () => {
        this.cancelRequested = true;
        this.state.execProgress = {
          ...this.state.execProgress,
          currentLabel: "正在取消剩余导入…"
        };
        this.requestRender();
      }
    });
  }

  private renderExecError(shell: HTMLElement): void {
    const hero = shell.createDiv({ cls: "zz-imp-result-hero" });
    const left = hero.createDiv({ cls: "zz-imp-result-hero-left" });
    const iconBox = left.createDiv({ cls: "zz-imp-result-icon is-warn" });
    setIcon(iconBox, "alert-triangle");
    const textCol = left.createDiv();
    textCol.createEl("h2", { text: "导入未能完成" });
    textCol.createDiv({ cls: "zz-imp-result-sub", text: "写入过程出现错误；已创建的卡片与书籍会保留，可返回数据预览重新核对。" });
    const actions = hero.createDiv({ cls: "zz-imp-result-actions" });
    this.button(actions, "返回数据预览核对", {
      cls: "zz-btn-sm zz-btn-primary",
      onClick: () => void this.backToPreview()
    });
    this.button(actions, "管理导入账本", {
      icon: "history",
      cls: "zz-btn-sm",
      onClick: () => {
        this.state.view = "ledger";
        this.requestRender();
      }
    });
    const errorBar = shell.createDiv({ cls: "zz-imp-notice-bar is-danger" });
    this.icon(errorBar, "alert-triangle");
    const body = errorBar.createDiv();
    body.createEl("strong", { text: "可读错误：" });
    body.createSpan({ text: this.state.execError ?? "未知错误" });
  }

  private async backToPreview(): Promise<void> {
    await this.recomputePreviewForNavigation(4);
  }

  /**
   * 从结果页返回/步骤条回退：刷新账本与书架并按现有 groups 重算预览（保留人工决定，不陈旧）。
   * 重算后仍有未决项或重算失败时回到第三步；目标为第四步且无未决项时再进入数据预览。
   */
  private async recomputePreviewForNavigation(targetStep: 3 | 4): Promise<void> {
    const parseResult = this.state.parseResult;
    if (!parseResult) {
      this.state.step = targetStep === 4 ? 3 : targetStep;
      this.requestRender();
      return;
    }
    if (this.state.busy || this.state.execState === "running") return;
    this.state.busy = true;
    this.requestRender();
    try {
      const preview = await this.host.plugin.imports.refreshPreviewWithGroups(
        parseResult,
        this.state.groups,
        this.state.mergeDecisions
      );
      this.applyPreview(preview);
      this.state.execState = "idle";
      this.state.execError = null;
      if (targetStep === 4 && preview.summary.pendingBooks > 0) {
        this.state.step = 3;
        this.state.deferredItemsExpanded = false;
      } else {
        if (targetStep === 4) this.resetPreviewExpansion();
        this.state.step = targetStep;
      }
    } catch (error) {
      this.state.previewError = error instanceof Error ? error.message : String(error);
      this.state.step = 3;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private renderResult(shell: HTMLElement, result: ImportExecutionResult): void {
    const hasFail = result.failedItems.length > 0;
    const mergedCount = result.mergedCount ?? 0;
    const doneParts: string[] = [];
    if (result.createdCount > 0) doneParts.push(`新增 ${result.createdCount} 条摘抄`);
    if (mergedCount > 0) doneParts.push(`合并更新 ${mergedCount} 张现有卡`);
    if (result.createdBooksCount > 0) doneParts.push(`${result.createdBooksCount} 本书籍`);
    const heroTitle = result.wasCancelled
      ? `已取消剩余导入 · 已新建 ${result.createdCount} 条摘抄${mergedCount > 0 ? `、合并 ${mergedCount} 条` : ""}`
      : hasFail
        ? `导入完成（${result.failedItems.length} 条写入失败可重试）`
        : doneParts.length === 0
          ? "已确认并写入账本 · 无新增摘抄"
          : `导入完成 · ${doneParts.join("、")}`;
    const hero = shell.createDiv({ cls: "zz-imp-result-hero" });
    const left = hero.createDiv({ cls: "zz-imp-result-hero-left" });
    const iconBox = left.createDiv({ cls: `zz-imp-result-icon${hasFail || result.wasCancelled ? " is-warn" : ""}` });
    setIcon(iconBox, hasFail || result.wasCancelled ? "alert-triangle" : "check-circle");
    const textCol = left.createDiv();
    textCol.createEl("h2", { text: heroTitle });
    const sub = textCol.createDiv({ cls: "zz-imp-result-sub" });
    const srcName = result.source === "apple"
      ? "Apple Books 副本"
      : result.source === "tauriview"
        ? "TauriView 本地书库"
        : "Kindle My Clippings.txt";
    sub.appendText(`来源：${srcName}（${result.fileName}）· 导入记录已写入插件目录 `);
    sub.createEl("code", { text: "import-state.json" });

    const actions = hero.createDiv({ cls: "zz-imp-result-actions" });
    this.button(actions, "管理导入账本", {
      icon: "history",
      cls: "zz-btn-sm",
      onClick: () => {
        this.state.view = "ledger";
        this.requestRender();
      }
    });
    this.button(actions, "继续导入其他来源", {
      icon: "download",
      cls: "zz-btn-sm",
      onClick: () => {
        this.state.step = 1;
        this.state.source = null;
        this.state.parseResult = null;
        this.state.validationChecks = [];
        this.state.validationError = null;
        this.state.previewError = null;
        this.state.groups = [];
        this.state.classified = [];
        this.state.summary = null;
        this.state.plannedPaths = {};
        this.state.mergeDecisions = {};
        this.state.execState = "idle";
        this.state.lastResult = null;
        this.state.execError = null;
        this.state.editingNewBookId = null;
        this.state.previewExpandedBookIds = [];
        this.state.summaryDetailsExpanded = false;
        this.requestRender();
      }
    });
    this.button(actions, "前往全部摘抄", {
      icon: "arrow-right",
      cls: "zz-btn-sm zz-btn-primary",
      onClick: () => this.host.returnTo("excerpts")
    });

    const kpiStrip = shell.createDiv({ cls: "zz-imp-kpi-strip" });
    const kpis = [
      { label: "新建摘抄卡片", value: String(result.createdCount), sub: `新建书籍 ${result.createdBooksCount} 本`, tone: "is-accent" },
      ...(mergedCount > 0
        ? [{ label: "合并更新现有卡", value: String(mergedCount), sub: "已双源绑定不复活", tone: "is-accent" }]
        : []),
      { label: "已导入跳过", value: String(result.skippedImported), sub: "未覆盖本地编辑", tone: "" },
      { label: "已删除忽略", value: String(result.skippedIgnored), sub: "墓碑保护未复活", tone: "" },
      {
        label: "异常 / 非范围跳过",
        value: String(result.skippedInvalid),
        sub: result.wasCancelled ? `取消剩余 ${result.remainingOnCancel} 条` : "书签 / 截断 / 跳过书",
        tone: ""
      },
      {
        label: "写入失败",
        value: String(result.failedItems.length),
        sub: hasFail ? "可下方一键重试" : "全部写入成功",
        tone: hasFail ? "is-danger" : "is-accent",
        danger: hasFail
      }
    ];
    for (const kpi of kpis) {
      const card = kpiStrip.createDiv({ cls: `zz-imp-kpi${kpi.danger ? " is-danger" : ""}` });
      card.style.cursor = "default";
      card.createSpan({ cls: "zz-imp-kpi-label", text: kpi.label });
      card.createSpan({ cls: `zz-imp-kpi-val${kpi.tone ? ` ${kpi.tone}` : ""}`, text: kpi.value });
      card.createSpan({ cls: "zz-imp-kpi-sub", text: kpi.sub });
    }

    if (result.mergedItems && result.mergedItems.length > 0) {
      const mergePanel = shell.createDiv({ cls: "zz-imp-panel" });
      const mergeHead = mergePanel.createDiv({ cls: "zz-imp-panel-head" });
      const mergeTitle = mergeHead.createDiv({ cls: "zz-imp-panel-title" });
      this.icon(mergeTitle, "git-merge");
      mergeTitle.createSpan({ text: `本次合并更新的现有卡片（${result.mergedItems.length} 张）` });
      mergeHead.createSpan({ cls: "zz-imp-panel-sub", text: "同一卡片已绑定多源 ID，后续删卡将同步进入墓碑" });
      for (const merged of result.mergedItems) {
        const row = mergePanel.createDiv({ cls: "zz-imp-merged-row" });
        const leftPart = row.createDiv({ cls: "zz-imp-merged-row-main" });
        const topLine = leftPart.createDiv({ cls: "zz-imp-merged-row-top" });
        topLine.createEl("strong", { text: `《${merged.bookName}》` });
        for (const src of merged.existingSources) {
          this.tagPill(topLine, importSourceLabel(src), sourcePillTone(src));
        }
        this.tagPill(topLine, `+ ${importSourceLabel(result.source)}`, sourcePillTone(result.source));
        const actionDesc = merged.updatedQuote && merged.updatedInsight
          ? "更新原文（已确认）+ 合入批注"
          : merged.updatedQuote
            ? "更新原文（已确认）"
            : merged.updatedInsight
              ? "合入批注 insight"
              : "绑定多源关系";
        this.tagPill(topLine, actionDesc, "is-ok");
        leftPart.createDiv({ cls: "zz-imp-diff-path", text: merged.cardPath });
      }
    }

    if (hasFail) {
      const panel = shell.createDiv({ cls: "zz-imp-panel zz-imp-failed-panel" });
      const head = panel.createDiv({ cls: "zz-imp-panel-head" });
      const title = head.createDiv({ cls: "zz-imp-panel-title zz-imp-title-danger" });
      this.icon(title, "alert-triangle");
      title.createSpan({ text: `失败条目（${result.failedItems.length} 条）` });
      this.button(head, "重试失败项", {
        icon: "rotate-ccw",
        cls: "zz-btn-sm zz-btn-danger",
        disabled: this.state.execState === "running",
        onClick: () => this.retryFailed()
      });
      for (const failure of result.failedItems) {
        const row = panel.createDiv({ cls: "zz-imp-failed-row" });
        const first = row.createDiv();
        first.createEl("strong", { text: failure.fileHint });
        first.appendText(` · ${failure.error}`);
        row.createDiv({
          cls: "zz-imp-failed-quote",
          text: `原文片段：${summarizeQuote(failure.item.quote || failure.item.insight)}`
        });
      }
    }

    const perPanel = shell.createDiv({ cls: "zz-imp-panel" });
    const perHead = perPanel.createDiv({ cls: "zz-imp-panel-head" });
    const perTitle = perHead.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(perTitle, "library");
    perTitle.createSpan({ text: "分书目导入明细（按匹配现有书 → 新建书籍排序）" });
    perHead.createSpan({ cls: "zz-imp-panel-sub", text: "点击「查看该书」可在拾墨内直达书籍详情" });
    const table = perPanel.createEl("table", { cls: "zz-imp-result-table" });
    const thead = table.createEl("thead");
    const headRow = thead.createEl("tr");
    for (const heading of ["书目", "新建卡片", "跳过与忽略原因", "操作"]) headRow.createEl("th", { text: heading });
    const tbody = table.createEl("tbody");
    const perBookRows = sortPerBookResultsForDisplay(result.perBook).filter(
      (row) => row.created > 0 || (row.merged ?? 0) > 0 || row.skippedImported > 0 || row.skippedIgnored > 0 || row.skippedInvalid > 0 || row.failed > 0
    );
    if (perBookRows.length === 0) {
      const tr = tbody.createEl("tr");
      tr.createEl("td", { attr: { colspan: "4" }, text: "本次没有分书目明细" });
    }
    for (const row of perBookRows) {
      const tr = tbody.createEl("tr");
      const bookCell = tr.createEl("td");
      const bookWrap = bookCell.createDiv({ cls: "zz-imp-result-book" });
      const name = row.isSkippedBook ? row.title : `《${row.title}》`;
      bookWrap.createEl("strong", { text: name });
      if (row.isSkippedBook) this.tagPill(bookWrap, "跳过", "");
      else if (row.isNewBook) this.tagPill(bookWrap, "新建书籍", "is-info");
      else this.tagPill(bookWrap, "匹配现有书", "is-ok");
      const createdCell = tr.createEl("td");
      createdCell.createEl("strong", {
        text: `+${row.created}`,
        cls: row.created > 0 ? "zz-imp-created-count" : "zz-imp-created-zero"
      });
      if ((row.merged ?? 0) > 0) {
        createdCell.createSpan({ cls: "zz-imp-merged-inline", text: ` · 合并 ${row.merged}` });
      }
      const reasons: string[] = [];
      if (row.skippedImported > 0) reasons.push(`已导入跳过 ${row.skippedImported}`);
      if (row.skippedIgnored > 0) reasons.push(`已删除忽略 ${row.skippedIgnored}`);
      if (row.skippedInvalid > 0) reasons.push(`异常/跳过 ${row.skippedInvalid}`);
      if (row.failed > 0) reasons.push(`写入失败 ${row.failed}`);
      tr.createEl("td", { cls: "zz-imp-result-reasons", text: reasons.length > 0 ? reasons.join(" · ") : "无跳过项" });
      const actionCell = tr.createEl("td", { cls: "zz-imp-result-action" });
      const book = this.bookByKey(row.bookKey);
      if (row.bookKey && (book || row.bookPath)) {
        this.button(actionCell, "查看该书", {
          icon: "arrow-right",
          cls: "zz-btn-sm",
          onClick: () => this.host.openBook(row.bookKey, row.bookPath)
        });
      } else {
        actionCell.createSpan({ cls: "zz-imp-dash", text: "—" });
      }
    }
  }

  /* ============================ 账本管理视图 ============================ */

  private renderLedgerView(shell: HTMLElement): void {
    const ledgerState = this.host.plugin.imports.getLedgerState();
    const loadError = this.host.plugin.imports.getLoadError();
    const ignored = ledgerState.ignored;
    const kindleCount = ignored.filter((entry) => entry.source === "kindle").length;
    const appleCount = ignored.filter((entry) => entry.source === "apple").length;
    const tauriviewCount = ignored.filter((entry) => entry.source === "tauriview").length;

    if (loadError) {
      const errorBar = shell.createDiv({ cls: "zz-imp-notice-bar is-danger" });
      this.icon(errorBar, "alert-triangle");
      const body = errorBar.createDiv();
      body.createEl("strong", { text: "导入账本不可用：" });
      body.createSpan({ text: `${loadError}。为保护损坏的账本文件，当前不提供写入操作。` });
    }

    const notice = shell.createDiv({ cls: "zz-imp-notice-bar" });
    this.icon(notice, "shield-check");
    notice.createDiv({
      text: "在拾墨内删除或 Vault 中外部删除的已导入摘抄会自动写入插件本地 import-state.json（不写入 KnowledgeOS 笔记），重复导入时自动跳过、绝不复活。点击「恢复导入」或清除记录后，下次导入对应来源文件将重新创建卡片。"
    });

    const subtabs = shell.createDiv({ cls: "zz-imp-subtabs-row" });
    const seg = subtabs.createDiv({ cls: "zz-imp-seg", attr: { role: "tablist" } });
    const renderLedgerTab = (tab: LedgerTab, icon: string, label: string, count: number) => {
      const btn = seg.createEl("button", {
        cls: `zz-imp-seg-btn${this.state.ledgerTab === tab ? " is-active" : ""}`,
        attr: { type: "button", role: "tab" }
      });
      const iconSpan = btn.createSpan();
      setIcon(iconSpan, icon);
      btn.createSpan({ text: label });
      btn.createSpan({ cls: "zz-imp-count-chip", text: String(count) });
      btn.addEventListener("click", () => {
        this.state.ledgerTab = tab;
        this.requestRender();
      });
    };
    renderLedgerTab("ignored", "trash", "已忽略 / 已删除记录", ignored.length);
    renderLedgerTab("mappings", "library", "书目关联与导入历史", ledgerState.bookMappings.length);
    const pillWrap = subtabs.createDiv({ cls: "zz-imp-ledger-pills" });
    this.tagPill(pillWrap, `Kindle ${kindleCount} 条`);
    this.tagPill(pillWrap, `Apple Books ${appleCount} 条`, "is-info");
    this.tagPill(pillWrap, `TauriView ${tauriviewCount} 条`, "is-ok");

    if (this.state.ledgerTab === "mappings") {
      this.renderLedgerMappings(shell, ledgerState);
      return;
    }
    this.renderLedgerIgnored(shell, ignored);
  }

  private renderLedgerIgnored(shell: HTMLElement, ignored: ImportIgnoredRecord[]): void {
    const bookNames = collectIgnoredBookNames(ignored);
    if (this.state.ledgerBookFilter !== "all" && !bookNames.includes(this.state.ledgerBookFilter)) {
      this.state.ledgerBookFilter = "all";
    }
    const filtered = filterIgnoredRecords(ignored, {
      source: this.state.ledgerSourceFilter,
      bookName: this.state.ledgerBookFilter,
      query: this.state.ledgerSearch
    });

    const toolbar = shell.createDiv({ cls: "zz-imp-ledger-toolbar" });
    const filters = toolbar.createDiv({ cls: "zz-imp-ledger-filters" });
    const pills = filters.createDiv({ cls: "zz-imp-filter-pills" });
    const sourceDefs: { key: "all" | ImportSource; label: string; count: number }[] = [
      { key: "all", label: "全部", count: ignored.length },
      { key: "kindle", label: "Kindle", count: ignored.filter((entry) => entry.source === "kindle").length },
      { key: "apple", label: "Apple Books", count: ignored.filter((entry) => entry.source === "apple").length },
      { key: "tauriview", label: "TauriView", count: ignored.filter((entry) => entry.source === "tauriview").length }
    ];
    for (const def of sourceDefs) {
      const pill = pills.createEl("button", {
        cls: `zz-imp-filter-pill${this.state.ledgerSourceFilter === def.key ? " is-active" : ""}`,
        attr: { type: "button" }
      });
      pill.createSpan({ text: `${def.label} (${def.count})` });
      pill.addEventListener("click", () => {
        this.state.ledgerSourceFilter = def.key;
        this.requestRender();
      });
    }
    const bookSelect = filters.createEl("select", { cls: "zz-select zz-imp-ledger-book-select" });
    bookSelect.createEl("option", { text: "全部书目", attr: { value: "all" } });
    for (const bookName of bookNames) {
      const option = bookSelect.createEl("option", { text: `《${bookName}》`, attr: { value: bookName } });
      if (this.state.ledgerBookFilter === bookName) option.selected = true;
    }
    bookSelect.value = this.state.ledgerBookFilter;
    bookSelect.addEventListener("change", () => {
      this.state.ledgerBookFilter = bookSelect.value;
      this.requestRender();
    });

    const searchWrap = filters.createDiv({ cls: "zz-imp-ledger-search" });
    const searchIcon = searchWrap.createSpan({ cls: "zz-search-icon" });
    setIcon(searchIcon, "search");
    const searchInput = searchWrap.createEl("input", {
      cls: "zz-input",
      attr: { type: "text", placeholder: "搜索正文或书名…", "data-zz-focus": "import-ledger-search" }
    });
    searchInput.value = this.state.ledgerSearch;
    this.bindTextInput(searchInput, (value) => {
      this.state.ledgerSearch = value;
      this.requestRender();
    });

    this.button(toolbar, `清除当前忽略记录（${filtered.length}）`, {
      icon: "trash",
      cls: "zz-btn-sm zz-btn-danger-ghost",
      disabled: filtered.length === 0 || Boolean(this.host.plugin.imports.getLoadError()),
      onClick: () => this.openClearIgnoredConfirm(filtered, "当前筛选")
    });

    const list = shell.createDiv({ cls: "zz-imp-item-list" });
    if (filtered.length === 0) {
      list.createDiv({
        cls: "zz-imp-panel zz-imp-empty",
        text: ignored.length === 0 ? "暂无已忽略或已删除的导入记录" : "当前筛选下没有已忽略或已删除的导入记录"
      });
      return;
    }
    for (const record of filtered) {
      const row = list.createDiv({ cls: "zz-imp-tombstone-row" });
      const main = row.createDiv({ cls: "zz-imp-tombstone-main" });
      const titleRow = main.createDiv({ cls: "zz-imp-tombstone-title" });
      this.tagPill(titleRow, importSourceLabel(record.source), sourcePillTone(record.source));
      titleRow.createEl("strong", {
        cls: "zz-imp-tombstone-book",
        text: record.bookName ? `《${record.bookName}》` : "（未关联书目）"
      });
      this.tagPill(titleRow, ignoredReasonLabel(record.reason), "is-warn");
      main.createDiv({ cls: "zz-imp-quote zz-imp-tombstone-quote", text: record.quotePreview || "（无摘抄摘要）" });
      const dates = main.createDiv({ cls: "zz-imp-tombstone-dates" });
      dates.appendText(`原划线日期：${record.sourceDate || "未知"} · 忽略时间：${formatIgnoredTime(record.deletedAt)}`);
      const actions = row.createDiv({ cls: "zz-imp-tombstone-actions" });
      this.button(actions, "恢复导入", {
        icon: "rotate-ccw",
        cls: "zz-btn-sm",
        title: "取消忽略：下次导入时重新创建此卡片",
        disabled: Boolean(this.host.plugin.imports.getLoadError()),
        onClick: () => void this.restoreIgnoredRecords([record.sourceId])
      });
      const clearBtn = actions.createEl("button", {
        cls: "zz-icon-btn zz-icon-btn-danger",
        attr: { type: "button", title: "清除此条忽略记录" }
      });
      setIcon(clearBtn, "trash");
      clearBtn.disabled = Boolean(this.host.plugin.imports.getLoadError());
      clearBtn.addEventListener("click", () => this.openClearIgnoredConfirm([record], "单条"));
    }
  }

  private renderLedgerMappings(shell: HTMLElement, ledgerState: ReturnType<ZhaiZhaiPlugin["imports"]["getLedgerState"]>): void {
    const mappingPanel = shell.createDiv({ cls: "zz-imp-panel" });
    const head = mappingPanel.createDiv({ cls: "zz-imp-panel-head" });
    const title = head.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(title, "library");
    title.createSpan({ text: `已记住的书目关联（${ledgerState.bookMappings.length} 本）` });
    head.createSpan({ cls: "zz-imp-panel-sub", text: "解除关联后，下次导入该书目时会重新弹出书目匹配确认" });
    if (ledgerState.bookMappings.length === 0) {
      mappingPanel.createDiv({ cls: "zz-imp-empty", text: "暂无已记忆的书目关联" });
    } else {
      // 按 bookKey 聚合展示多源映射，清晰呈现同一本书绑定的多个阅读器来源
      const grouped = new Map<string, typeof ledgerState.bookMappings>();
      for (const mapping of ledgerState.bookMappings) {
        const list = grouped.get(mapping.bookKey) ?? [];
        list.push(mapping);
        grouped.set(mapping.bookKey, list);
      }
      for (const [bookKey, mappings] of grouped) {
        const target = this.bookByKey(bookKey);
        if (mappings.length === 1) {
          const mapping = mappings[0];
          const row = mappingPanel.createDiv({ cls: "zz-imp-tombstone-row" });
          const main = row.createDiv({ cls: "zz-imp-tombstone-main" });
          const titleRow = main.createDiv({ cls: "zz-imp-tombstone-title" });
          this.tagPill(titleRow, importSourceLabel(mapping.source), sourcePillTone(mapping.source));
          titleRow.createEl("strong", { text: mapping.sourceTitle || "（未命名来源书目）" });
          titleRow.createSpan({ cls: "zz-imp-mapping-arrow", text: "→" });
          titleRow.createEl("strong", {
            cls: "zz-imp-mapping-target",
            text: target ? `《${target.name}》` : "（书籍已不存在）"
          });
          main.createDiv({
            cls: "zz-imp-tombstone-dates",
            text: `作者：${mapping.sourceAuthor || "未知"} · 最近更新：${formatIgnoredTime(mapping.updatedAt)}`
          });
          const actions = row.createDiv({ cls: "zz-imp-tombstone-actions" });
          this.button(actions, "解除关联", {
            icon: "unlink",
            cls: "zz-btn-sm",
            disabled: Boolean(this.host.plugin.imports.getLoadError()),
            onClick: () => void this.unlinkMapping(mapping.source, mapping.sourceBookId)
          });
        } else {
          const groupBox = mappingPanel.createDiv({ cls: "zz-imp-multi-mapping" });
          const groupHead = groupBox.createDiv({ cls: "zz-imp-multi-mapping-head" });
          groupHead.createEl("strong", {
            cls: "zz-imp-mapping-target",
            text: target ? `《${target.name}》` : `（书籍已不存在：${bookKey}）`
          });
          this.tagPill(groupHead, `多源合流（${mappings.length} 个来源）`, "is-ok");
          const subList = groupBox.createDiv({ cls: "zz-imp-multi-mapping-list" });
          for (const mapping of mappings) {
            const subRow = subList.createDiv({ cls: "zz-imp-multi-mapping-item" });
            const info = subRow.createDiv({ cls: "zz-imp-tombstone-main" });
            const titleRow = info.createDiv({ cls: "zz-imp-tombstone-title" });
            this.tagPill(titleRow, importSourceLabel(mapping.source), sourcePillTone(mapping.source));
            titleRow.createSpan({ text: mapping.sourceTitle || "（未命名来源书目）" });
            info.createDiv({
              cls: "zz-imp-tombstone-dates",
              text: `作者：${mapping.sourceAuthor || "未知"} · 更新于 ${formatIgnoredTime(mapping.updatedAt)}`
            });
            this.button(subRow, "解除关联", {
              icon: "unlink",
              cls: "zz-btn-sm",
              disabled: Boolean(this.host.plugin.imports.getLoadError()),
              onClick: () => void this.unlinkMapping(mapping.source, mapping.sourceBookId)
            });
          }
        }
      }
    }

    const runsPanel = shell.createDiv({ cls: "zz-imp-panel" });
    const runsHead = runsPanel.createDiv({ cls: "zz-imp-panel-head" });
    const runsTitle = runsHead.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(runsTitle, "history");
    runsTitle.createSpan({ text: "最近导入历史" });
    if (ledgerState.runs.length === 0) {
      runsPanel.createDiv({ cls: "zz-imp-empty", text: "暂无导入历史记录" });
      return;
    }
    const table = runsPanel.createEl("table", { cls: "zz-imp-result-table" });
    const thead = table.createEl("thead");
    const headRow = thead.createEl("tr");
    for (const heading of ["时间", "来源文件", "结果统计"]) headRow.createEl("th", { text: heading });
    const tbody = table.createEl("tbody");
    for (const run of ledgerState.runs) {
      const tr = tbody.createEl("tr");
      tr.createEl("td", { cls: "zz-imp-run-time", text: run.at });
      const fileCell = tr.createEl("td");
      const pill = this.tagPill(fileCell, importSourceLabel(run.source), sourcePillTone(run.source));
      pill.style.marginRight = "6px";
      fileCell.createSpan({ text: run.fileLabel });
      const stat = tr.createEl("td", { cls: "zz-imp-run-stats" });
      stat.appendText("新增 ");
      stat.createEl("strong", { text: String(run.createdCount) });
      stat.appendText(` 条${(run.mergedCount ?? 0) > 0 ? ` · 合并 ${run.mergedCount} 条` : ""}${run.createdBooks > 0 ? `（新书 ${run.createdBooks}）` : ""} · 已导入跳过 ${run.skippedImported} · 忽略 ${run.skippedIgnored} · 异常跳过 ${run.skippedInvalid}`);
      if (run.failedCount > 0) {
        const failSpan = stat.createEl("span", { cls: "zz-imp-danger-text", text: ` · 失败 ${run.failedCount}` });
        failSpan.style.color = "var(--zz-danger)";
      }
    }
  }

  private async restoreIgnoredRecords(sourceIds: string[]): Promise<void> {
    try {
      const removed = await this.host.plugin.imports.restoreIgnored(sourceIds);
      if (removed > 0) new Notice(`已恢复导入（${removed} 条）：下次导入将重新创建对应卡片`);
      this.requestRender();
    } catch (error) {
      new Notice(`恢复导入失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private openClearIgnoredConfirm(records: ImportIgnoredRecord[], scope: string): void {
    if (records.length === 0) return;
    const ids = records.map((record) => record.sourceId);
    const message = scope === "单条"
      ? `清除后，该条忽略记录将从插件目录 import-state.json 中移除。下次导入对应的 Kindle / Apple Books / TauriView 来源时，系统会重新创建对应摘抄卡片。`
      : `清除后，这 ${records.length} 条忽略记录将从插件目录 import-state.json 中移除。下次导入对应的 Kindle / Apple Books / TauriView 来源时，系统会重新创建对应摘抄卡片。`;
    const modal = new ImportConfirmModal(this.host.plugin.app, {
      title: scope === "单条" ? "清除这条忽略记录？" : `清除 ${records.length} 条忽略记录？`,
      message,
      confirmLabel: scope === "单条" ? "确认清除" : `确认清除（${records.length} 条）`,
      onConfirm: async () => {
        try {
          const removed = await this.host.plugin.imports.clearIgnored(ids);
          new Notice(`已清除 ${removed} 条忽略记录，下次导入将重新创建`);
          this.requestRender();
        } catch (error) {
          new Notice(`清除忽略记录失败：${error instanceof Error ? error.message : String(error)}`);
          throw error;
        }
      }
    });
    modal.open();
  }

  private async unlinkMapping(source: ImportSource, sourceBookId: string): Promise<void> {
    try {
      const changed = await this.host.plugin.imports.unlinkBookMapping(source, sourceBookId);
      if (changed) new Notice("已解除书目关联：下次导入将重新确认匹配");
      this.requestRender();
    } catch (error) {
      new Notice(`解除关联失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/* ============================ 辅助函数 ============================ */

function sourcePillTone(source: ImportSource): "" | "is-ok" | "is-info" {
  if (source === "apple") return "is-info";
  if (source === "tauriview") return "is-ok";
  return "";
}


function formatIgnoredTime(value: string): string {
  if (!value) return "未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function collectAppleVisibleWarnings(checks: readonly ImportCheck[]): ImportCheck[] {
  const seen = new Set<string>();
  const result: ImportCheck[] = [];
  for (const check of checks) {
    if (check.status !== "warn") continue;
    if (check.title === "范围与完整性说明") continue;
    if (seen.has(check.title)) continue;
    seen.add(check.title);
    result.push(check);
  }
  return result;
}
