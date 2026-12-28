/**
 * P3 高亮导入站内全画布视图：
 * 5 步向导（选择来源 → 读取与校验 → 书目匹配 → 数据预览与确认 → 批量进度与结果）
 * + 账本管理视图（已忽略与导入记录：已忽略/已删除记录、书目关联与导入历史）。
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
import { t } from "../i18n";
import { statusLabel } from "../i18n/labels";
import { localizeImportStoredText } from "../i18n/import-labels";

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
      books: t("import.view.backBooks"),
      excerpts: t("import.view.backExcerpts"),
      explore: t("import.view.backExplore"),
      stats: t("import.view.backStats")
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
      text: this.state.view === "ledger" ? t("import.view.titleLedger") : t("import.view.titleWizard")
    });
    const schemaPill = titleGroup.createSpan({ cls: "zz-imp-pill-schema" });
    this.icon(schemaPill, "shield-check", "zz-imp-inline-icon");
    schemaPill.createSpan({ text: t("import.view.schemaPill") });

    const right = headbar.createDiv({ cls: "zz-imp-headbar-right" });
    if (this.state.view === "ledger") {
      this.button(right, t("import.view.backToWizard"), {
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
      ledgerBtn.createSpan({ cls: "zz-btn-label", text: t("import.view.ignoredAndHistory") });
      ledgerBtn.createSpan({ cls: "zz-imp-count-chip", text: String(summary.ignoredCount) });
      ledgerBtn.addEventListener("click", () => {
        this.state.view = "ledger";
        this.requestRender();
      });
    }
  }

  private renderStepper(shell: HTMLElement): void {
    const steps: { num: WizardStep; label: string }[] = [
      { num: 1, label: t("import.view.step.source") },
      { num: 2, label: t("import.view.step.read") },
      { num: 3, label: t("import.view.step.match") },
      { num: 4, label: t("import.view.step.preview") },
      { num: 5, label: t("import.view.step.result") }
    ];
    const stepper = shell.createDiv({ cls: "zz-imp-stepper", attr: { role: "navigation", "aria-label": t("import.view.stepsAria") } });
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
    intro.createEl("h2", { text: t("import.view.step1.title") });
    intro.createEl("p", {
      text: t("import.view.step1.intro")
    });

    const grid = shell.createDiv({ cls: "zz-imp-source-grid" });
    this.renderSourceCard(grid, "kindle");
    this.renderSourceCard(grid, "apple");
    this.renderSourceCard(grid, "tauriview");

    const notice = shell.createDiv({ cls: "zz-imp-notice-bar" });
    this.icon(notice, "info");
    const noticeBody = notice.createDiv();
    const strong = noticeBody.createEl("strong", { text: t("import.view.step1.scopeStrong") });
    strong.insertAdjacentText("afterend", t("import.view.step1.scopeBody"));

    const banner = shell.createDiv({ cls: "zz-imp-ledger-banner" });
    const stats = banner.createDiv({ cls: "zz-imp-ledger-stats" });
    this.renderLedgerStat(stats, t("import.view.step1.ledgerPathLabel"), t("import.view.step1.ledgerPathValue"), true);
    this.renderLedgerStat(stats, t("import.view.step1.totalActive"), itemCountText(summary.totalActive), true);
    this.renderLedgerStat(stats, t("import.view.step1.mappingCount"), bookCountText(summary.mappingCount));
    this.renderLedgerStat(stats, t("import.view.step1.ignoredCount"), itemCountText(summary.ignoredCount));
    if (summary.lastRun) {
      this.renderLedgerStat(
        stats,
        t("import.view.step1.lastRun"),
        `${summary.lastRun.at} · ${importSourceLabel(summary.lastRun.source)}`
      );
    }
    this.button(banner, t("import.view.step1.manage"), {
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
      body.createEl("strong", { text: t("import.view.ledgerUnavailable") });
      body.createSpan({ text: t("import.view.ledgerPaused", { error: summary.loadError }) });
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
        ? t("import.view.source.appleTitle")
        : isTauriView
          ? t("import.view.source.tauriTitle")
          : t("import.view.source.kindleTitle")
    });
    headText.createDiv({
      cls: "zz-imp-source-sub",
      text: isApple
        ? t("import.view.source.appleSub")
        : isTauriView
          ? t("import.view.source.tauriSub")
          : t("import.view.source.kindleSub")
    });

    const bullets = card.createEl("ul", { cls: "zz-imp-source-bullets" });
    const bulletTexts = isApple
      ? [
          t("import.view.source.appleBullet1"),
          t("import.view.source.appleBullet2"),
          t("import.view.source.appleBullet3")
        ]
      : isTauriView
        ? [
            t("import.view.source.tauriBullet1"),
            t("import.view.source.tauriBullet2"),
            t("import.view.source.tauriBullet3")
          ]
        : [
            t("import.view.source.kindleBullet1"),
            t("import.view.source.kindleBullet2"),
            t("import.view.source.kindleBullet3")
          ];
    for (const bulletText of bulletTexts) {
      const li = bullets.createEl("li");
      li.createSpan({ cls: "zz-imp-bullet-dot" });
      li.createSpan({ text: bulletText });
    }

    const tags = card.createDiv({ cls: "zz-imp-source-tags" });
    if (isApple) {
      this.tagPill(tags, t("import.view.source.appleTag1"), "is-info");
      this.tagPill(tags, t("import.view.source.appleTag2"), "is-warn");
      if (appleUnsupported) this.tagPill(tags, t("import.view.source.appleTag3"), "is-danger");
    } else if (isTauriView) {
      this.tagPill(tags, t("import.view.source.tauriTag1"), "is-ok");
      this.tagPill(tags, t("import.view.source.tauriTag2"), "is-info");
      this.tagPill(tags, t("import.view.source.tauriTag3"), "is-ok");
    } else {
      this.tagPill(tags, t("import.view.source.kindleTag1"), "is-ok");
      this.tagPill(tags, t("import.view.source.kindleTag2"));
      this.tagPill(tags, t("import.view.source.kindleTag3"));
    }
    if (appleUnsupported) {
      const warn = card.createDiv({ cls: "zz-imp-notice-bar is-warn" });
      this.icon(warn, "info");
      warn.createDiv({ text: t("import.view.source.appleUnsupportedWarn") });
    }

    const foot = card.createDiv({ cls: "zz-imp-source-foot" });
    const hint = foot.createSpan({ cls: "zz-imp-source-hint" });
    hint.appendText(t("import.view.source.tagHint"));
    hint.createEl("code", { text: importSourceBookTag(source) });
    const action = this.button(
      foot,
      isApple
        ? t("import.view.source.actionApple")
        : isTauriView
          ? t("import.view.source.actionTauri")
          : t("import.view.source.actionKindle"),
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
      new Notice(t("import.view.source.appleUnsupportedNotice"));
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
    title.createSpan({ text: t("import.view.kindle2.title") });
    if (parseResult) {
      this.tagPill(panelHead, localizeImportStoredText(parseResult.fileName), validationError ? "is-danger" : "is-ok");
    }

    const dropzone = panel.createDiv({ cls: "zz-imp-dropzone" });
    const dzIcon = dropzone.createDiv({ cls: "zz-imp-dropzone-icon" });
    setIcon(dzIcon, "upload");
    dropzone.createDiv({
      cls: "zz-imp-dropzone-title",
      text: t("import.view.kindle2.dropTitle")
    });
    dropzone.createDiv({
      cls: "zz-imp-dropzone-sub",
      text: t("import.view.kindle2.dropSub")
    });

    const actions = dropzone.createDiv({ cls: "zz-imp-dropzone-actions" });
    const fileInput = actions.createEl("input", { attr: { type: "file", accept: ".txt,text/plain" } });
    fileInput.style.display = "none";
    this.button(actions, t("import.view.kindle2.choose"), {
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
      loading.createDiv({ text: t("import.view.kindle2.loading") });
    }

    if (parseResult || checks.length > 0) {
      const checkHead = panel.createDiv({ cls: "zz-imp-panel-head" });
      checkHead.createSpan({
        cls: "zz-imp-check-heading",
        text: t("import.view.parseCheckHeading")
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
      body.createEl("strong", { text: t("import.view.cannotContinue") });
      body.createSpan({ text: errorMessage });
    }

    const footer = shell.createDiv({ cls: "zz-imp-footer-bar" });
    const status = footer.createDiv({ cls: "zz-imp-footer-status" });
    if (canNext) {
      this.icon(status, "check-circle");
      const span = status.createSpan();
      span.appendText(t("import.view.kindle2.validPrefix"));
      span.createEl("strong", { text: String(parseResult?.books.length ?? 0) });
      span.appendText(t("import.view.kindle2.validMid"));
      span.createEl("strong", { text: String((parseResult?.items.length ?? 0) + (parseResult?.skippedRecords.length ?? 0)) });
      span.appendText(t("import.view.kindle2.validSuffix"));
    } else if (this.state.busy) {
      status.createSpan({ text: t("import.view.kindle2.busy") });
    } else if (errorMessage) {
      const danger = status.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(danger, "alert-triangle", "zz-icon zz-imp-inline-icon");
      danger.createSpan({ text: t("import.view.kindle2.invalid") });
    } else {
      status.createSpan({ text: t("import.view.kindle2.empty") });
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, t("import.view.prev"), {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: this.state.busy,
      onClick: () => {
        this.state.step = 1;
        this.requestRender();
      }
    });
    this.button(footerActions, t("import.view.nextMatch"), {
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
    title.createSpan({ text: t("import.view.kindleGuide.title") });
    this.tagPill(head, t("import.view.kindleGuide.pill"), "is-ok");
    const steps = panel.createDiv({ cls: "zz-imp-guide-steps" });
    const guides = [
      {
        title: t("import.view.kindleGuide.s1title"),
        desc: t("import.view.kindleGuide.s1desc")
      },
      {
        title: t("import.view.kindleGuide.s2title"),
        desc: t("import.view.kindleGuide.s2desc")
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
    title.createSpan({ text: t("import.view.apple2.title") });
    this.tagPill(head, t("import.view.apple2.pill"), "is-info");
    card.createDiv({
      cls: "zz-imp-apple-lead",
      text: t("import.view.apple2.lead")
    });

    const modeSeg = card.createDiv({
      cls: "zz-imp-seg zz-imp-apple-mode-seg",
      attr: { role: "tablist", "aria-label": t("import.view.apple2.modeAria") }
    });
    this.renderAppleModeButton(modeSeg, "auto", t("import.view.apple2.modeAuto"), "book-copy");
    this.renderAppleModeButton(modeSeg, "manual", t("import.view.apple2.modeManual"), "folder");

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
    this.button(footerActions, t("import.view.prev"), {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: busy,
      onClick: () => {
        this.state.step = 1;
        this.requestRender();
      }
    });
    this.button(footerActions, t("import.view.nextMatch"), {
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
      text: t("import.view.apple2.autoLead")
    });
    const actions = body.createDiv({ cls: "zz-imp-apple-actions" });
    this.button(actions, busy ? t("import.view.apple2.autoReadBusy") : t("import.view.apple2.autoRead"), {
      icon: "download",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: busy,
      onClick: () => void this.loadAppleAuto()
    });
    this.button(actions, t("import.view.apple2.openSettings"), {
      icon: "settings",
      cls: "zz-btn-sm",
      onClick: () => void this.openAppleSettings()
    });
  }

  private renderAppleManualControls(parent: HTMLElement, busy: boolean, command: string): void {
    const body = parent.createDiv({ cls: "zz-imp-apple-mode-body" });
    body.createDiv({
      cls: "zz-imp-apple-lead",
      text: t("import.view.apple2.manualLead", { dir: APPLE_TMP_COPY_DIR })
    });
    const commandBox = body.createDiv({ cls: "zz-imp-command-box" });
    commandBox.createEl("code", { text: command });
    const actions = body.createDiv({ cls: "zz-imp-apple-actions" });
    this.button(actions, t("import.view.apple2.copyCommand"), {
      icon: "copy",
      cls: "zz-btn-sm",
      onClick: () => this.copyText(command, t("import.view.apple2.commandLabel"))
    });
    this.button(actions, busy ? t("import.view.apple2.tmpReadBusy") : t("import.view.apple2.tmpRead"), {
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
    title.createSpan({ text: t("import.view.apple2.checkTitle") });
    this.tagPill(
      head,
      input.mode === "auto" ? t("import.view.apple2.modeAutoShort") : t("import.view.apple2.modeManualShort"),
      input.mode === "auto" ? "is-info" : ""
    );
    const showRefresh = input.mode === "auto"
      && !input.busy
      && !input.statusLoading
      && (!input.parseResult || Boolean(input.parseResult.validationError));
    if (showRefresh) {
      this.button(head, t("import.view.apple2.refresh"), {
        icon: "refresh-cw",
        cls: "zz-btn-sm",
        onClick: () => void this.refreshAppleStatus()
      });
    }
    const body = box.createDiv({ cls: "zz-imp-validation-body" });

    if (input.busy) {
      this.renderAppleValidationLine(body, "history", "", t("import.view.apple2.busyLine"));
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
        t("import.view.apple2.passSummary", {
          valid: summary.validCount,
          skipped: summary.skippedCount,
          books: result.books.length
        })
      );
      for (const warning of collectAppleVisibleWarnings(result.checks)) {
        this.renderAppleValidationLine(
          body,
          "alert-triangle",
          "is-warn",
          t("import.view.apple2.warnLine", { title: warning.title, desc: warning.desc })
        );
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
        input.mode === "auto"
          ? t("import.view.apple2.detectingAuto")
          : t("import.view.apple2.detectingManual", { dir: APPLE_TMP_COPY_DIR })
      );
      return;
    }

    const status = input.status;
    if (input.mode === "auto") {
      if (!status) {
        this.renderAppleValidationLine(body, "info", "", t("import.view.apple2.clickAutoStart"));
        return;
      }
      if (status.booksRunning) {
        this.renderAppleValidationLine(body, "alert-triangle", "is-warn", t("import.view.apple2.booksRunningAuto"));
      }
      if (status.sourceStatus === "permission") {
        this.renderAppleValidationLine(body, "alert-triangle", "is-danger", t("import.view.apple2.permHint"));
      } else if (status.sourceStatus === "missing") {
        this.renderAppleValidationLine(body, "alert-triangle", "is-warn", t("import.view.apple2.missingHint"));
      } else if (status.sourceStatus === "ok") {
        this.renderAppleValidationLine(body, "check-circle", "is-ok", t("import.view.apple2.okHint"));
      } else {
        this.renderAppleValidationLine(body, "alert-triangle", "is-danger", t("import.view.apple2.errorHint"));
      }
      return;
    }

    if (!status) {
      this.renderAppleValidationLine(body, "info", "", t("import.view.apple2.manualStartHint"));
      return;
    }
    if (status.booksRunning) {
      this.renderAppleValidationLine(body, "alert-triangle", "is-warn", t("import.view.apple2.booksRunningManual"));
    }
    if (status.tmpCopyReady) {
      this.renderAppleValidationLine(
        body,
        "check-circle",
        "is-ok",
        t("import.view.apple2.tmpReadyHint", { dir: APPLE_TMP_COPY_DIR })
      );
    } else {
      this.renderAppleValidationLine(
        body,
        "info",
        "is-warn",
        t("import.view.apple2.tmpMissingHint", { dir: APPLE_TMP_COPY_DIR })
      );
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
          ? t("import.view.apple2.errPermAuto")
          : t("import.view.apple2.errPermManual")
      };
    }
    if (kind === "missing") {
      return {
        text: mode === "auto"
          ? t("import.view.apple2.errMissingAuto")
          : t("import.view.apple2.errMissingManual", { dir: APPLE_TMP_COPY_DIR })
      };
    }
    if (kind === "books-running") {
      return { text: t("import.view.apple2.errRunning") };
    }
    if (kind === "corrupt") {
      return { text: t("import.view.apple2.errCorrupt") };
    }
    return { text: this.compactAppleErrorText(result.validationError ?? errorMessage ?? t("import.view.apple2.errFallback")) };
  }

  private compactAppleErrorText(raw: string): string {
    const text = raw.replace(/\s+/g, " ").trim();
    if (/结构不兼容|schema|incompatible/i.test(text)) {
      return t("import.view.apple2.compactSchema");
    }
    if (/完整性校验|integrity|quick_check|malformed|not a database/i.test(text)) {
      return t("import.view.apple2.compactIntegrity");
    }
    if (/未读取到任何标注|no annotations/i.test(text)) {
      return t("import.view.apple2.compactNoAnnotations");
    }
    if (/权限|permission|EACCES|EPERM|unable to open/i.test(text)) {
      return t("import.view.apple2.compactPermission");
    }
    if (/未找到|not found|ENOENT/i.test(text)) {
      return t("import.view.apple2.compactMissing");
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
    details.createEl("summary", { text: t("import.view.apple2.detailsSummary") });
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
      new Notice(t("import.view.apple2.openSettingsSuccess"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(t("import.view.apple2.openSettingsFailed", { error: message }));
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
      this.state.validationChecks = [{ status: "error", title: t("import.view.apple2.loadFailTitle"), desc: message }];
      this.state.validationError = t("import.view.apple2.loadFail", { error: message });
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
      this.state.validationChecks = [{ status: "error", title: t("import.view.apple2.tmpLoadFailTitle"), desc: message }];
      this.state.validationError = t("import.view.apple2.tmpLoadFail", { error: message });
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
        () => new Notice(t("import.view.copy.success", { label, value })),
        () => new Notice(t("import.view.copy.failed", { label, value }))
      );
    } else {
      new Notice(t("import.view.copy.manual", { label, value }));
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
    title.createSpan({ text: t("import.view.tv.title") });
    if (parseResult) {
      this.tagPill(panelHead, localizeImportStoredText(parseResult.fileName), validationError ? "is-danger" : "is-ok");
    }

    const modeRow = panel.createDiv({ cls: "zz-imp-tv-mode-row" });
    modeRow.createSpan({
      cls: "zz-imp-panel-sub",
      text: t("import.view.tv.sub")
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
    addModeBtn("auto", t("import.view.tv.modeAuto"), !autoSupported);
    addModeBtn("manual", t("import.view.tv.modeManual"));

    if (this.state.tauriviewReadMode === "auto" && autoSupported) {
      const box = panel.createDiv({ cls: `zz-imp-tv-detect${status?.ready ? " is-ready" : ""}` });
      const top = box.createDiv({ cls: "zz-imp-tv-detect-top" });
      const info = top.createDiv({ cls: "zz-imp-tv-detect-info" });
      if (this.state.tauriviewStatusLoading) {
        this.tagPill(info, t("import.view.tv.detecting"), "is-info");
      } else if (status?.ready) {
        this.tagPill(info, t("import.view.tv.detected"), "is-ok");
      } else {
        this.tagPill(info, t("import.view.tv.notDetected"), "is-warn");
      }
      const dirText = this.state.tauriviewCustomDir.trim() || status?.resolvedDir || "";
      if (dirText) info.createEl("code", { cls: "zz-imp-tv-path", text: dirText });

      const btns = top.createDiv({ cls: "zz-imp-tv-detect-actions" });
      this.button(btns, t("import.view.tv.redetect"), {
        icon: "refresh-cw",
        cls: "zz-btn-sm",
        disabled: this.state.busy || this.state.tauriviewStatusLoading,
        onClick: () => void this.refreshTauriViewStatus()
      });
      this.button(btns, t("import.view.tv.readValidate"), {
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
        sub.textContent = t("import.view.tv.readyDetail", {
          detail: status.detail,
          modified: status.lastModifiedText
            ? t("import.view.tv.modifiedSuffix", { time: status.lastModifiedText })
            : ""
        });
      } else if (status) {
        sub.textContent = status.detail;
      } else {
        sub.textContent = t("import.view.tv.detectingDefault");
      }

      const customRow = box.createDiv({ cls: "zz-imp-tv-custom-row" });
      const customInput = customRow.createEl("input", {
        cls: "zz-imp-input",
        attr: {
          type: "text",
          placeholder: t("import.view.tv.placeholder"),
          "data-zz-focus": "import-tv-custom-dir"
        }
      });
      customInput.value = this.state.tauriviewCustomDir;
      this.bindTextInput(customInput, (value) => {
        this.state.tauriviewCustomDir = value;
        this.requestRender();
      });
      if (this.state.tauriviewCustomDir.trim()) {
        this.button(customRow, t("import.view.tv.readPath"), {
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
        text: t("import.view.tv.dropTitle")
      });
      dropzone.createDiv({
        cls: "zz-imp-dropzone-sub",
        text: t("import.view.tv.dropSub")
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

      this.button(actions, t("import.view.tv.chooseFolder"), {
        icon: "folder-open",
        cls: "zz-btn-sm zz-btn-primary",
        disabled: this.state.busy,
        onClick: () => dirInput.click()
      });
      this.button(actions, t("import.view.tv.chooseFiles"), {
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
      loading.createDiv({ text: t("import.view.tv.loading") });
    }

    if (parseResult || checks.length > 0) {
      const checkHead = panel.createDiv({ cls: "zz-imp-panel-head" });
      checkHead.createSpan({ cls: "zz-imp-check-heading", text: t("import.view.parseCheckHeading") });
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
      ok.appendText(t("import.view.tv.valid", {
        books: parseResult.books.length,
        items: parseResult.items.length
      }));
    } else {
      footerStatus.createSpan({ cls: "zz-imp-muted-text", text: t("import.view.tv.needRead") });
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, t("import.view.tv.prevChange"), {
      icon: "arrow-left",
      cls: "zz-btn-sm",
      disabled: this.state.busy,
      onClick: () => {
        this.state.step = 1;
        this.requestRender();
      }
    });
    this.button(footerActions, t("import.view.nextMatch"), {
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
        detail: t("import.view.tv.probeFail", { error: message })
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
      this.state.validationChecks = [{ status: "error", title: t("import.view.tv.loadFailTitle"), desc: message }];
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
      this.state.validationChecks = [{ status: "error", title: t("import.view.tv.dirFailTitle"), desc: message }];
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
      this.state.validationChecks = [{ status: "error", title: t("import.view.tv.filesFailTitle"), desc: message }];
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
        { status: "error", title: t("import.view.kindle2.fileFailTitle"), desc: message }
      ];
      this.state.validationError = t("import.view.kindle2.fileFail", { error: message });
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
      shell.createDiv({ cls: "zz-imp-panel", text: t("import.view.step3.empty") });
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
          ? t("import.view.step3.newBookIssue", { issue: newBookIssue })
          : t("import.view.step3.pendingStatus", { count: gate.pendingBooks })
      });
    } else if (this.state.previewError) {
      const err = status.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(err, "alert-triangle", "zz-icon zz-imp-inline-icon");
      err.createSpan({ text: t("import.view.step3.previewError", { error: this.state.previewError }) });
    } else if (this.state.busy) {
      status.createSpan({ cls: "zz-imp-muted-text", text: t("import.view.step3.busy") });
    } else {
      const ready = status.createSpan();
      this.icon(ready, "check-circle", "zz-icon zz-imp-inline-icon");
      ready.appendText(t("import.view.step3.ready", {
        matched: buckets.matched.length,
        newBooks: buckets.newBooks.length,
        items: summary.newCount
      }));
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, t("import.view.prev"), {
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
    passPill.createSpan({ text: t("import.view.passPill") });
    const addMetric = (label: string, value: number, suffix: string, tone = "") => {
      const span = metrics.createSpan();
      span.appendText(`${label} `);
      span.createEl("strong", {
        cls: `zz-imp-metric-num${tone ? ` ${tone}` : ""}`,
        text: String(value)
      });
      span.appendText(` ${suffix}`);
    };
    addMetric(t("import.view.metric.new"), summary.newCount, metricUnit(summary.newCount, "excerpt"), "is-accent");
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addMetric(t("import.view.metric.matched"), buckets.matched.length, metricUnit(buckets.matched.length, "book"));
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addMetric(t("import.view.metric.newBooks"), buckets.newBooks.length, metricUnit(buckets.newBooks.length, "book"), "is-info");
    if (summary.pendingBooks > 0) {
      metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
      metrics.createSpan({
        cls: "zz-imp-tag-pill is-warn",
        text: t("import.view.step3.pendingChip", { count: summary.pendingBooks })
      });
    }
    if (summary.conflictCount > 0) {
      metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
      metrics.createSpan({
        cls: "zz-imp-tag-pill is-warn",
        text: t("import.view.step3.overlapChip", { count: summary.conflictCount })
      });
    }
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addMetric(t("import.view.metric.skip"), skipTotal, metricUnit(skipTotal, "item"));

    const toggle = main.createEl("button", {
      cls: "zz-imp-text-btn is-muted",
      attr: { type: "button", "aria-expanded": this.state.summaryDetailsExpanded ? "true" : "false" }
    });
    toggle.textContent = this.state.summaryDetailsExpanded
      ? t("import.view.step3.collapseDetails")
      : t("import.view.step3.showDetails");
    toggle.addEventListener("click", () => {
      this.state.summaryDetailsExpanded = !this.state.summaryDetailsExpanded;
      this.requestRender();
    });
    if (!this.state.summaryDetailsExpanded) return;
    const extra = bar.createDiv({ cls: "zz-imp-summary-extra" });
    extra.createSpan({ text: t("import.view.sourceLabel") });
    const srcText = this.state.source === "apple"
      ? t("import.view.source.appleShort")
      : this.state.source === "tauriview"
        ? t("import.view.source.tauriTitle")
        : "Kindle My Clippings.txt";
    extra.createEl("strong", { text: srcText });
    extra.createSpan({ text: "·" });
    extra.appendText(t("import.view.step3.extraImported", { count: summary.importedCount }));
    if (summary.conflictCount > 0) {
      extra.createSpan({ text: "·" });
      extra.appendText(t("import.view.step3.extraOverlap", { count: summary.conflictCount }));
    }
    extra.createSpan({ text: "·" });
    extra.appendText(t("import.view.step3.extraIgnored", { count: summary.ignoredCount }));
    extra.createSpan({ text: "·" });
    extra.appendText(t("import.view.step3.extraSkipped", { count: summary.skippedCount }));
  }

  private renderStep3PendingSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const section = shell.createDiv({ cls: "zz-imp-group is-pending" });
    const head = section.createDiv({ cls: "zz-imp-group-head" });
    const left = head.createDiv({ cls: "zz-imp-group-head-left" });
    const warnIcon = left.createSpan({ cls: "zz-imp-group-head-icon" });
    setIcon(warnIcon, "alert-triangle");
    left.createSpan({ cls: "zz-imp-group-title", text: t("import.view.pending.title", { count: groups.length }) });
    left.createSpan({ cls: "zz-imp-group-meta", text: t("import.view.pending.meta") });
    const list = section.createDiv({ cls: "zz-imp-brow-list" });
    for (const group of groups) {
      const row = list.createDiv({ cls: "zz-imp-brow" });
      const main = row.createDiv({ cls: "zz-imp-brow-main" });
      const info = main.createDiv({ cls: "zz-imp-brow-info" });
      const tagLabel = group.isUnknownMeta
        ? (group.isOrphan ? t("import.view.tag.orphanUnknown") : t("import.view.tag.missingUnknown"))
        : (group.candidates.length >= 2
          ? t("import.view.tag.multiCandidate", { count: group.candidates.length })
          : (group.candidates.length === 1 ? t("import.view.tag.weakMatch") : t("import.view.tag.pending")));
      const tag = this.tagPill(info, tagLabel, group.isUnknownMeta ? "is-danger" : "is-warn");
      tag.title = group.conflictReason ?? tagLabel;
      const sourceTitleText = localizeImportStoredText(group.sourceTitle) || t("import.view.missingTitle");
      const title = info.createSpan({ cls: "zz-imp-brow-title", text: sourceTitleText });
      title.title = sourceTitleText;
      if (group.sourceAuthor) info.createSpan({ cls: "zz-imp-brow-author", text: group.sourceAuthor });
      info.createSpan({ cls: "zz-imp-brow-count", text: itemCountText(this.groupNewItemCount(group)) });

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
          controls.createSpan({
            cls: "zz-imp-cand-more",
            text: t("import.view.pending.moreHidden", { count: presentation.hiddenCount })
          });
        }
      }
      if (group.isUnknownMeta) {
        const skipChip = controls.createEl("button", { cls: "zz-imp-cand-chip", attr: { type: "button" } });
        skipChip.textContent = t("import.view.skipBook");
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
    this.tagPill(left, t("import.view.tag.newShort"), "is-info");
    left.createSpan({ cls: "zz-imp-group-title", text: t("import.view.newBooks.title", { count: groups.length }) });
    left.createSpan({
      cls: "zz-imp-group-meta",
      text: t("import.view.newBooks.meta", {
        items: totalNew,
        tag: sourceLabel,
        status: statusLabel(defaultStatus)
      })
    });
    const list = section.createDiv({ cls: "zz-imp-brow-list" });
    for (const group of groups) {
      const isEditing = this.state.editingNewBookId === group.sourceBookId;
      const nameError = newBookNameError(group, this.matchBooks(), this.state.groups);
      const row = list.createDiv({ cls: `zz-imp-brow${nameError ? " is-pending" : ""}` });
      const main = row.createDiv({ cls: "zz-imp-brow-main" });
      const info = main.createDiv({ cls: "zz-imp-brow-info" });
      this.tagPill(info, t("import.view.tag.willCreate"), "is-info");
      const displayName = group.newBookDraft.name.trim()
        || localizeImportStoredText(group.sourceTitle)
        || t("import.view.newBooks.placeholderTitle");
      const title = info.createSpan({ cls: "zz-imp-brow-title", text: t("common.bookTitle", { name: displayName }) });
      title.title = displayName;
      info.createSpan({ cls: "zz-imp-brow-author", text: group.newBookDraft.author.trim() || t("import.view.newBooks.authorEmpty") });
      info.createSpan({ cls: "zz-imp-brow-count", text: itemCountText(this.groupNewItemCount(group)) });

      const controls = main.createDiv({ cls: "zz-imp-brow-controls" });
      const editBtn = controls.createEl("button", {
        cls: "zz-imp-text-btn",
        attr: { type: "button", "aria-expanded": isEditing ? "true" : "false" }
      });
      this.icon(editBtn, "pencil");
      editBtn.createSpan({ text: isEditing ? t("import.view.action.done") : t("import.view.action.edit") });
      editBtn.addEventListener("click", () => {
        this.state.editingNewBookId = isEditing ? null : group.sourceBookId;
        this.requestRender();
      });
      this.renderBookActionSelect(controls, group, "new");

      if (isEditing) {
        const editor = row.createDiv({ cls: "zz-imp-inline-newbook" });
        const nameField = editor.createDiv({ cls: "zz-imp-inline-field" });
        nameField.createEl("label", { text: t("import.view.field.title") });
        const nameInput = nameField.createEl("input", {
          cls: "zz-imp-input",
          attr: {
            type: "text",
            placeholder: t("import.view.field.titlePlaceholder"),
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
        authorField.createEl("label", { text: t("import.view.field.author") });
        const authorInput = authorField.createEl("input", {
          cls: "zz-imp-input",
          attr: {
            type: "text",
            placeholder: t("import.view.field.authorPlaceholder"),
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
          text: t("import.view.newBooks.fixedMeta", {
            source: group.newBookDraft.source || sourceLabel,
            status: statusLabel(group.newBookDraft.status || defaultStatus)
          })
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
    this.tagPill(left, t("import.view.tag.matchedShort"), "is-ok");
    left.createSpan({ cls: "zz-imp-group-title", text: t("import.view.matched.title", { count: groups.length }) });
    left.createSpan({
      cls: "zz-imp-group-meta",
      text: `${t("import.view.matched.meta", { items: totalNew })}${diffCount > 0 ? t("import.view.matched.metaDiff", { count: diffCount }) : ""}`
    });
    head.createSpan({
      cls: "zz-imp-text-btn",
      text: expanded ? t("import.view.action.collapse") : t("import.view.action.expandEdit")
    });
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
      this.tagPill(
        info,
        group.matchOrigin === "ledger" ? t("import.view.origin.ledger") : t("import.view.origin.auto"),
        "is-ok"
      );
      const targetNameRaw = this.groupTargetName(group);
      const targetName = localizeImportStoredText(targetNameRaw);
      if (group.sourceTitle === targetNameRaw) {
        info.createSpan({ cls: "zz-imp-brow-target", text: t("common.bookTitle", { name: targetName }) });
      } else {
        const sourceTitleText = localizeImportStoredText(group.sourceTitle) || t("import.view.missingTitle");
        const sourceTitle = info.createSpan({ cls: "zz-imp-brow-title", text: sourceTitleText });
        sourceTitle.title = sourceTitleText;
        info.createSpan({ cls: "zz-imp-brow-arrow", text: "→" });
        info.createSpan({ cls: "zz-imp-brow-target", text: t("common.bookTitle", { name: targetName }) });
      }
      const newCnt = this.groupNewItemCount(group);
      const overlapCnt = this.groupOverlapCount(group);
      info.createSpan({ cls: "zz-imp-brow-count", text: t("import.view.matched.newCount", { count: newCnt }) });
      if (overlapCnt > 0) {
        this.tagPill(info, t("import.view.matched.overlapCount", { count: overlapCnt }), "is-warn");
      }
      const incomingTag = importSourceBookTag(group.source);
      const existingSources = group.existingSources ?? [];
      const isCrossSource = existingSources.length > 0 && !hasSourceTag(existingSources, incomingTag);
      if (isCrossSource) {
        this.tagPill(info, t("import.view.matched.crossSource", {
          existing: existingSources.join(" + "),
          incoming: incomingTag
        }), "is-info");
      }
      if (group.authorHint) {
        const hint = info.createSpan({ cls: "zz-imp-hint-chip", text: t("import.view.matched.authorDiff") });
        hint.title = group.authorHint;
        hint.setAttribute("data-tip", group.authorHint);
        hint.setAttribute("aria-label", t("import.view.matched.authorDiffAria", { hint: group.authorHint }));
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
          text: `${t("import.view.matched.appendSource", { incoming: incomingTag })}${existingSources.length > 0
            ? t("import.view.matched.appendSourceKeep", { existing: existingSources.join(" / ") })
            : ""}`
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
    this.tagPill(left, t("import.view.metric.skip"), "");
    left.createSpan({ cls: "zz-imp-group-title", text: t("import.view.skipped.title", { count: groups.length }) });
    left.createSpan({ cls: "zz-imp-group-meta", text: t("import.view.skipped.meta", { items: totalItems }) });
    head.createSpan({
      cls: "zz-imp-text-btn is-muted",
      text: expanded ? t("import.view.action.collapse") : t("import.view.action.expand")
    });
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
          ? t("import.view.tag.rememberedSkip")
          : (group.isOrphan
            ? t("import.view.tag.orphanSkipped")
            : (group.isUnknownMeta ? t("import.view.tag.missingSkipped") : t("import.view.tag.skippedNow"))),
        ""
      );
      const sourceTitleText = localizeImportStoredText(group.sourceTitle) || t("import.view.missingTitle");
      const title = info.createSpan({ cls: "zz-imp-brow-title", text: sourceTitleText });
      title.title = sourceTitleText;
      if (group.sourceAuthor) info.createSpan({ cls: "zz-imp-brow-author", text: group.sourceAuthor });
      info.createSpan({ cls: "zz-imp-brow-count", text: itemCountText(this.groupItemCount(group)) });
      const controls = main.createDiv({ cls: "zz-imp-brow-controls" });
      const allowRemember = canRememberSkipBook(group);
      const remember = controls.createEl("label", {
        cls: `zz-imp-remember-skip${allowRemember ? "" : " is-disabled"}`,
        attr: {
          title: allowRemember
            ? t("import.view.skipped.rememberTitle")
            : t("import.view.skipped.rememberDisabledTitle")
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
      remember.createSpan({ text: t("import.view.skipped.rememberLabel") });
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
      attr: {
        "aria-label": t("import.view.select.aria", {
          title: localizeImportStoredText(group.sourceTitle) || group.newBookDraft.name || t("import.view.select.bookFallback")
        })
      }
    });
    if (mode === "pending") {
      const pendingOpt = select.createEl("option", {
        text: t("import.view.select.pendingOption"),
        attr: { value: "__pending__" }
      });
      if (curVal === "__pending__") pendingOpt.selected = true;
    }
    if (!group.isUnknownMeta) {
      const newOpt = select.createEl("option", { text: t("import.view.select.newOption"), attr: { value: "__new__" } });
      if (curVal === "__new__") newOpt.selected = true;
    }
    const skipOpt = select.createEl("option", {
      text: group.isUnknownMeta ? t("import.view.select.skipUnknownOption") : t("import.view.select.skipOption"),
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
      const optgroup = select.createEl("optgroup", { attr: { label: t("import.view.select.candidatesGroup") } });
      for (const candidate of group.candidates) {
        addBookOption(
          optgroup,
          candidate.bookKey,
          candidateOptionLabel(candidate.name, candidate.author)
        );
      }
    }
    const others = this.booksCache.filter((book) => {
      const key = matchKeyForBook(book);
      return !seen.has(key);
    });
    if (others.length > 0) {
      const optgroup = select.createEl("optgroup", { attr: { label: t("import.view.select.shelfGroup") } });
      for (const book of others) {
        addBookOption(
          optgroup,
          matchKeyForBook(book),
          candidateOptionLabel(book.name, book.author)
        );
      }
    }
    if (group.action === "existing" && group.targetBookKey && !seen.has(group.targetBookKey)) {
      const optgroup = select.createEl("optgroup", { attr: { label: t("import.view.select.currentGroup") } });
      const candidate = group.candidates.find((entry) => entry.bookKey === group.targetBookKey);
      addBookOption(
        optgroup,
        group.targetBookKey,
        candidateOptionLabel(candidate?.name ?? group.targetBookKey, candidate?.author ?? [])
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
      shell.createDiv({ cls: "zz-imp-panel", text: t("import.view.step4.empty") });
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
    addItemMetric(t("import.view.metric.new"), summary.newCount, metricUnit(summary.newCount, "excerpt"), "is-accent");
    if (overlapEntries.length > 0) {
      metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
      addItemMetric(t("import.view.metric.mergeUpdate"), summary.mergeCount, metricUnit(summary.mergeCount, "item"), "is-info");
      if (summary.undecidedMergeCount > 0) {
        metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
        metrics.createSpan({
          cls: "zz-imp-tag-pill is-warn",
          text: t("import.view.step4.undecidedChip", { count: summary.undecidedMergeCount })
        });
      }
    }
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addItemMetric(t("import.view.metric.matched"), matchedSections.length, metricUnit(matchedSections.length, "book"));
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addItemMetric(t("import.view.metric.newBooksLabel"), newSections.length, metricUnit(newSections.length, "book"), "is-info");
    metrics.createSpan({ cls: "zz-imp-metric-sep", text: "·" });
    addItemMetric(t("import.view.metric.skipAndIgnore"), skipTotal, metricUnit(skipTotal, "item"));

    const summaryActions = main.createDiv({ cls: "zz-imp-summary-actions" });
    if (allIds.length > 0) {
      const expandAllBtn = summaryActions.createEl("button", {
        cls: "zz-imp-text-btn is-muted",
        attr: { type: "button" }
      });
      expandAllBtn.textContent = allExpanded ? t("import.view.step4.collapseAll") : t("import.view.step4.expandAll");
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
      skipDrawerBtn.textContent = t("import.view.step4.skipDrawer", {
        count: skipTotal,
        arrow: this.state.deferredItemsExpanded ? "▴" : "▾"
      });
      skipDrawerBtn.addEventListener("click", () => {
        this.state.deferredItemsExpanded = !this.state.deferredItemsExpanded;
        this.requestRender();
      });
    }

    if (overlapEntries.length > 0) {
      this.renderStep4OverlapSection(shell, overlapEntries, summary);
    }

    if (sections.length === 0 && overlapEntries.length === 0) {
      shell.createDiv({ cls: "zz-imp-panel zz-imp-empty", text: t("import.view.step4.emptyBody") });
    } else if (sections.length > 0) {
      if (matchedSections.length > 0) {
        const matchedItems = matchedSections.reduce((sum, section) => sum + section.items.length, 0);
        this.renderStep4SectionHead(
          shell,
          "1",
          t("import.view.step4.sectionMatchedLabel"),
          matchedSections.length,
          matchedItems,
          "is-ok"
        );
        const list = shell.createDiv({ cls: "zz-imp-pbook-list" });
        for (const section of matchedSections) this.renderStep4BookCard(list, section, source);
      }
      if (newSections.length > 0) {
        const newItems = newSections.reduce((sum, section) => sum + section.items.length, 0);
        this.renderStep4SectionHead(
          shell,
          "2",
          t("import.view.metric.newBooksLabel"),
          newSections.length,
          newItems,
          "is-info",
          t("import.view.step4.sourceExtra", { tag: sourceLabel })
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
      warn.createSpan({ text: t("import.view.step4.pendingFooter", { count: pending }) });
    } else if (gate.undecidedMergeCount > 0) {
      const warn = status.createSpan({ cls: "zz-imp-warn-text" });
      this.icon(warn, "alert-triangle", "zz-icon zz-imp-inline-icon");
      warn.createSpan({ text: t("import.view.step4.undecidedFooter", { count: gate.undecidedMergeCount }) });
    } else if (this.state.previewError) {
      const err = status.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(err, "alert-triangle", "zz-icon zz-imp-inline-icon");
      err.createSpan({ text: t("import.view.step3.previewError", { error: this.state.previewError }) });
    } else if (gate.action === "ledger-only") {
      const ready = status.createSpan();
      this.icon(ready, "check-circle", "zz-icon zz-imp-inline-icon");
      ready.appendText(t("import.view.step4.ledgerOnly", { work: describeImportLedgerWork(gate) }));
    } else if (gate.action === "noop") {
      status.createSpan({
        cls: "zz-imp-muted-text",
        text: gate.reason ?? t("import.preview.confirm.noopReason")
      });
    } else if (gate.action === "blocked") {
      status.createSpan({ cls: "zz-imp-muted-text", text: gate.reason ?? t("import.view.step4.blocked") });
    } else {
      const ready = status.createSpan();
      this.icon(ready, "check-circle", "zz-icon zz-imp-inline-icon");
      const parts: string[] = [];
      if (summary.newCount > 0) parts.push(t("import.view.step4.partNew", { count: summary.newCount }));
      if (summary.mergeCount > 0) parts.push(t("import.view.step4.partMerge", { count: summary.mergeCount }));
      if (newSections.length > 0) parts.push(t("import.view.step4.partNewBooks", { count: newSections.length }));
      ready.appendText(
        `${t("import.view.step4.readyPrefix")}${parts.join(t("common.listSeparator"))}${t("import.view.step4.readySuffix", { count: skipTotal })}`
      );
      const ledgerWork = describeImportLedgerWork(gate);
      if (ledgerWork) ready.appendText(t("import.view.step4.ledgerWorkSuffix", { work: ledgerWork }));
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, t("import.view.step4.backEdit"), {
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
    this.tagPill(headLeft, t("import.view.overlap.pill"), "is-warn");
    headLeft.createSpan({
      cls: "zz-imp-group-title",
      text: t("import.view.overlap.title", {
        count: overlapEntries.length,
        tail: summary.undecidedMergeCount > 0
          ? t("import.view.overlap.titlePendingTail", { count: summary.undecidedMergeCount })
          : t("import.view.overlap.titleAllTail")
      })
    });
    const batch = head.createDiv({ cls: "zz-imp-overlap-batch" });
    this.button(batch, t("import.view.overlap.batchRecommended"), {
      cls: "zz-btn-sm zz-btn-primary",
      onClick: () => this.applyBatchMergeDecision(overlapEntries, "recommended")
    });
    this.button(batch, t("import.view.overlap.batchSkip"), {
      cls: "zz-btn-sm",
      onClick: () => this.applyBatchMergeDecision(overlapEntries, "skip")
    });
    this.button(batch, t("import.view.overlap.batchNew"), {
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
      const bookTitle = localizeImportStoredText(
        entry.group ? this.groupTargetName(entry.group) || entry.group.sourceTitle : item.sourceBookTitle
      );
      cardMeta.createEl("strong", { text: t("common.bookTitle", { name: bookTitle }) });
      const kindLabel = overlap.kind === "same-quote-new-note"
        ? t("import.view.overlap.kind.sameNewNote")
        : overlap.kind === "same-quote-both-notes"
          ? t("import.view.overlap.kind.sameBothNotes")
          : t("import.view.overlap.kind.fuzzy", { percent: overlap.similarity });
      this.tagPill(cardMeta, kindLabel, overlap.kind === "fuzzy-quote" ? "is-info" : "is-warn");

      const statusPillText = isUndecided
        ? t("import.view.overlap.status.undecided")
        : isMerge
          ? t("import.view.overlap.status.merge")
          : isSkip
            ? t("import.view.overlap.status.skip")
            : t("import.view.overlap.status.new");
      const statusTone = isUndecided ? "is-danger" : isMerge ? "is-ok" : isNew ? "is-info" : "";
      this.tagPill(cardHead, statusPillText, statusTone);

      const grid = card.createDiv({ cls: "zz-imp-diff-grid" });
      // 左侧：现有卡片
      const leftCol = grid.createDiv({ cls: "zz-imp-diff-col" });
      const leftTop = leftCol.createDiv({ cls: "zz-imp-diff-col-head" });
      const leftTitle = leftTop.createDiv({ cls: "zz-imp-diff-col-title" });
      leftTitle.createSpan({ text: t("import.view.overlap.existingCol") });
      if (overlap.existingSources.length > 0) {
        for (const src of overlap.existingSources) {
          this.tagPill(leftTitle, importSourceLabel(src), sourcePillTone(src));
        }
      } else {
        this.tagPill(leftTitle, t("import.view.overlap.existingTag"), "");
      }
      if (overlap.existingDate) leftTop.createSpan({ cls: "zz-imp-diff-date", text: overlap.existingDate });
      const leftQuote = leftCol.createDiv({ cls: "zz-imp-diff-box" });
      leftQuote.createDiv({ cls: "zz-imp-diff-box-label", text: t("import.view.overlap.quoteLabel") });
      leftQuote.createDiv({ cls: "zz-imp-diff-box-text", text: overlap.existingQuote || t("import.view.overlap.noQuote") });
      const leftNote = leftCol.createDiv({ cls: "zz-imp-diff-box" });
      leftNote.createDiv({ cls: "zz-imp-diff-box-label", text: t("import.view.overlap.insightLabel") });
      if (overlap.existingInsight) {
        renderInsightRich(leftNote, overlap.existingInsight, { cls: "zz-insight-rich zz-imp-diff-rich" });
      } else {
        leftNote.createDiv({ cls: "zz-imp-diff-empty", text: t("import.view.overlap.emptyInsight") });
      }
      leftCol.createDiv({ cls: "zz-imp-diff-path", text: overlap.cardPath });

      // 右侧：本次导入
      const rightCol = grid.createDiv({ cls: "zz-imp-diff-col" });
      const rightTop = rightCol.createDiv({ cls: "zz-imp-diff-col-head" });
      const rightTitle = rightTop.createDiv({ cls: "zz-imp-diff-col-title" });
      rightTitle.createSpan({ text: t("import.view.overlap.incomingCol") });
      this.tagPill(rightTitle, importSourceLabel(item.source), sourcePillTone(item.source));
      rightTop.createSpan({ cls: "zz-imp-diff-date", text: item.createdText });
      const rightQuote = rightCol.createDiv({ cls: "zz-imp-diff-box" });
      rightQuote.createDiv({
        cls: "zz-imp-diff-box-label",
        text: overlap.kind === "fuzzy-quote"
          ? overlap.incomingQuoteReplacesExisting
            ? t("import.view.overlap.incomingQuoteLabelFuzzyReplace")
            : t("import.view.overlap.incomingQuoteLabelFuzzyAdd")
          : t("import.view.overlap.incomingQuoteLabelSame")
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
        rightQuoteText.textContent = item.quote || t("import.view.overlap.noQuote");
      }
      const rightNote = rightCol.createDiv({ cls: "zz-imp-diff-box is-incoming" });
      rightNote.createDiv({ cls: "zz-imp-diff-box-label", text: t("import.view.overlap.incomingInsightLabel") });
      if (item.insight) {
        renderInsightRich(rightNote, item.insight, { cls: "zz-insight-rich zz-imp-diff-rich" });
      } else {
        rightNote.createDiv({ cls: "zz-imp-diff-empty", text: t("import.view.overlap.emptyIncomingInsight") });
      }
      if (typeof item.extra.chapter === "string" && item.extra.chapter) {
        rightCol.createDiv({
          cls: "zz-imp-diff-path",
          text: t("import.view.overlap.chapterLedger", { chapter: item.extra.chapter })
        });
      }

      // 选择合并时展示实时合并预览
      if (isMerge) {
        const previewBox = card.createDiv({ cls: "zz-imp-merge-preview" });
        const previewHead = previewBox.createDiv({ cls: "zz-imp-merge-preview-head" });
        previewHead.createSpan({ text: t("import.view.overlap.mergePreviewHead") });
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
            quoteOpt.createSpan({ text: t("import.view.overlap.replaceQuoteLabel") });
          } else {
            cb.checked = Boolean(decision.updateQuote);
            cb.addEventListener("change", () => {
              this.setMergeDecision(item.sourceId, {
                action: "merge",
                updateQuote: cb.checked,
                replaceQuote: false
              });
            });
            quoteOpt.createSpan({ text: t("import.view.overlap.extendQuoteLabel") });
          }
        }
        const previewBody = previewBox.createDiv({ cls: "zz-imp-merge-preview-body" });
        if (overlap.kind === "fuzzy-quote") {
          const qLine = previewBody.createDiv({ cls: "zz-imp-merge-preview-line" });
          qLine.createSpan({ cls: "zz-imp-diff-box-label", text: t("import.view.overlap.labelQuote") });
          const containmentDiff = computeQuoteDiffParts(overlap.existingQuote, item.quote);
          if (decision.replaceQuote) {
            const replaceDiff = computeQuoteReplaceDiff(overlap.existingQuote, item.quote);
            if (replaceDiff) {
              qLine.createSpan({ text: t("import.view.overlap.replacedNote") });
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
                text: t("import.view.overlap.replaceLegend")
              });
            } else {
              qLine.createSpan({ text: mergeQuoteText(overlap.existingQuote, item.quote, true, { allowReplace: true }) ?? overlap.existingQuote });
            }
          } else if (decision.updateQuote && containmentDiff) {
            qLine.createSpan({ text: t("import.view.overlap.extendedNote") });
            const qBox = previewBody.createDiv({ cls: "zz-imp-merge-preview-line zz-imp-diff-box-text" });
            if (containmentDiff.prefix) {
              qBox.createSpan({ cls: "zz-imp-diff-added", text: containmentDiff.prefix });
            }
            qBox.createSpan({ cls: "zz-imp-diff-shared", text: containmentDiff.shared });
            if (containmentDiff.suffix) {
              qBox.createSpan({ cls: "zz-imp-diff-added", text: containmentDiff.suffix });
            }
          } else {
            qLine.createSpan({ text: t("import.view.overlap.keepQuote") });
          }
        }
        const mergedNote = mergeInsightText(overlap.existingInsight, item.insight, item.source, item.createdText);
        if (mergedNote) {
          previewBody.createDiv({ cls: "zz-imp-diff-box-label", text: t("import.view.overlap.mergedInsightLabel") });
          renderInsightRich(previewBody, mergedNote, { cls: "zz-insight-rich zz-imp-diff-rich" });
        }
      }

      const actions = card.createDiv({ cls: "zz-imp-overlap-actions" });
      actions.createSpan({ cls: "zz-imp-overlap-actions-label", text: t("import.view.overlap.actionsLabel") });
      const btnRow = actions.createDiv({ cls: "zz-imp-overlap-btn-row" });
        const mergeLabel = !overlap.existingInsight
          ? t("import.view.overlap.mergeFillBtn")
          : t("import.view.overlap.mergeAppendBtn");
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
      mkChoice(t("import.view.overlap.skipBtn"), "skip", isSkip, "is-muted");
      mkChoice(t("import.view.overlap.newBtn"), "new", isNew, "is-info");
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
      text: t("import.view.step4.sectionHead", {
        label,
        books: bookCount,
        items: itemCount,
        extra: extra ? t("import.view.step4.sectionExtra", { extra }) : ""
      })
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
    const bookName = localizeImportStoredText(section.bucket === "matched"
      ? (targetBook?.name ?? candidate?.name ?? group.sourceTitle)
      : (group.newBookDraft.name.trim() || group.sourceTitle));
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
    this.tagPill(
      left,
      section.bucket === "matched" ? t("import.view.pbook.matchedTag") : t("import.view.pbook.newTag"),
      section.bucket === "matched" ? "is-ok" : "is-info"
    );
    left.createEl("strong", { cls: "zz-imp-pbook-name", text: t("common.bookTitle", { name: bookName }) });
    if (bookAuthor) left.createSpan({ cls: "zz-imp-pbook-author", text: bookAuthor });
    const right = head.createDiv({ cls: "zz-imp-pbook-right" });
    right.createEl("strong", { cls: "zz-imp-pbook-count", text: pbookCountText(section.items.length) });
    if (section.nonNewCount > 0) right.createSpan({ text: t("import.view.pbook.skipCount", { count: section.nonNewCount }) });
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
    row.createDiv({ cls: "zz-imp-quote", text: item.quote || t("import.view.item.noQuote") });
    if (item.insight) {
      const insight = row.createDiv({ cls: "zz-imp-insight" });
      insight.createEl("strong", { text: t("import.view.item.insightLabel") });
      renderInsightRich(insight, item.insight, { cls: "zz-insight-rich zz-imp-inline-rich" });
    }
    const meta = row.createDiv({ cls: "zz-imp-ex-meta" });
    const metaLeft = meta.createDiv({ cls: "zz-imp-ex-meta-left" });
    const hiddenBadgeIds = new Set(["page-saved", "location-page-empty", "no-page-chapter"]);
    const badges = this.itemBadges(item).filter((badge) => !hiddenBadgeIds.has(badge.id));
    for (const badge of badges) metaLeft.createSpan({ cls: "zz-mini-badge is-done", text: badge.text });
    metaLeft.createSpan({
      cls: "zz-imp-ex-page",
      text: item.page !== undefined
        ? t("import.view.item.page", { page: item.page })
        : source === "kindle"
          ? t("import.view.item.kindleNoPage")
          : t("import.view.item.epubNoPage")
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
      text: t("import.view.deferred.title", { count: skipTotal })
    });
    left.createSpan({
      cls: "zz-imp-group-meta",
      text: t("import.view.deferred.meta", {
        imported: summary.importedCount,
        ignored: summary.ignoredCount,
        skipped: summary.skippedCount
      })
    });
    head.createSpan({
      cls: "zz-imp-text-btn is-muted",
      text: expanded ? t("import.view.action.collapse") : t("import.view.action.expand")
    });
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
        text: t("import.view.deferred.importedTitle", { count: summary.importedCount })
      });
      for (const entry of imported) {
        const heading = t("import.view.deferred.itemHeading", {
          title: localizeImportStoredText(entry.group?.sourceTitle) || t("import.view.deferred.unmatchedBook"),
          date: entry.item.createdText
        });
        this.renderDeferredRow(
          bucket,
          heading,
          entry.item.quote || entry.item.insight || t("import.view.item.noQuote"),
          t("import.view.deferred.existingTag"),
          ""
        );
      }
    }
    if (ignored.length > 0) {
      const bucket = body.createDiv({ cls: "zz-imp-skip-bucket" });
      bucket.createDiv({
        cls: "zz-imp-skip-bucket-title is-warn",
        text: t("import.view.deferred.ignoredTitle", { count: summary.ignoredCount })
      });
      for (const entry of ignored) {
        const heading = t("import.view.deferred.itemHeading", {
          title: localizeImportStoredText(entry.group?.sourceTitle) || t("import.view.deferred.unmatchedBook"),
          date: entry.item.createdText
        });
        this.renderDeferredRow(
          bucket,
          heading,
          entry.item.quote || entry.item.insight || t("import.view.item.noQuote"),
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
        text: t("import.view.deferred.skippedTitle", { count: summary.skippedCount })
      });
      for (const entry of skippedEntries) {
        const heading = t("import.view.deferred.itemHeading", {
          title: localizeImportStoredText(entry.group?.sourceTitle) || t("import.view.deferred.unmatchedBook"),
          date: entry.item.createdText
        });
        this.renderDeferredRow(
          bucket,
          heading,
          entry.item.quote || entry.item.insight || t("import.view.item.noQuote"),
          entry.label,
          "is-warn"
        );
      }
      for (const record of skippedRecords) {
        const sourceMeta = record.sourceDate || importSourceLabel(record.source);
        const heading = `${t("import.view.deferred.itemHeading", {
          title: localizeImportStoredText(record.bookTitle) || t("import.view.deferred.skippedBookHeading"),
          date: sourceMeta
        })}${record.count > 1 ? t("import.view.deferred.countSuffix", { count: record.count }) : ""}`;
        this.renderDeferredRow(
          bucket,
          heading,
          localizeImportStoredText(record.quotePreview) || t("common.emptyQuote"),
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
      this.button(row, t("import.view.deferred.restore"), {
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

  private itemBadges(item: ImportParsedItem): Array<{ id: string; text: string }> {
    const badges: Array<{ id: string; text: string }> = [];
    if (item.source === "kindle") {
      const noteCount = typeof item.extra.mergedNoteCount === "number" ? item.extra.mergedNoteCount : 0;
      const overlapCount = typeof item.extra.mergedOverlapCount === "number" ? item.extra.mergedOverlapCount : 0;
      if (noteCount > 0) badges.push({ id: "note-merge", text: t("import.view.badge.noteMerge", { count: noteCount }) });
      if (overlapCount > 0) badges.push({ id: "overlap-merged", text: t("import.view.badge.overlapMerged") });
      if (item.page !== undefined) badges.push({ id: "page-saved", text: t("import.view.badge.pageSaved") });
      else badges.push({ id: "location-page-empty", text: t("import.view.badge.locationOnlyPageEmpty") });
      badges.push({ id: "no-chapter", text: t("import.view.badge.noChapter") });
    } else if (item.source === "tauriview") {
      if (item.insight) badges.push({ id: "tauri-note", text: t("import.view.badge.tauriNote") });
      if (item.extra.fav === true) badges.push({ id: "favorite", text: t("import.view.badge.favorite") });
      badges.push({ id: "no-page-chapter", text: t("import.view.badge.noPageChapter") });
      if (item.unstableId) badges.push({ id: "id-fallback", text: t("import.view.badge.idFallback") });
    } else {
      if (item.insight) badges.push({ id: "apple-note", text: t("import.view.badge.appleNote") });
      if (item.extra.representativeFallback === true) badges.push({ id: "rep-fallback", text: t("import.view.badge.repFallback") });
      badges.push({ id: "no-page-chapter", text: t("import.view.badge.noPageChapter") });
      if (item.unstableId) badges.push({ id: "uuid-fallback", text: t("import.view.badge.uuidFallback") });
    }
    if (item.dateFallback) badges.push({ id: "date-fallback", text: t("import.view.badge.dateFallback") });
    return badges;
  }

  private async restoreIgnoredInline(sourceId: string): Promise<void> {
    try {
      const removed = await this.host.plugin.imports.restoreIgnored([sourceId]);
      if (removed > 0) new Notice(t("import.view.restore.inlineDone"));
      this.recomputePreview();
      this.requestRender();
    } catch (error) {
      new Notice(t("import.view.restore.failed", { error: error instanceof Error ? error.message : String(error) }));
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
      currentLabel: gate.action === "ledger-only"
        ? t("import.view.exec.ledgerOnly")
        : t("import.view.exec.preparing", { folder: this.excerptsFolderLabel() }),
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
      currentLabel: t("import.view.exec.retryPreparing"),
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
      panel.createSpan({ text: t("import.view.step5.empty") });
      this.button(panel, t("import.view.step5.backPreview"), {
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
    headText.createEl("h2", {
      text: isRetry ? t("import.view.exec.retrying") : t("import.view.exec.running")
    });
    headText.createDiv({
      cls: "zz-imp-progress-sub",
      text: progress.currentLabel || t("import.view.exec.preparing", { folder: this.excerptsFolderLabel() })
    });
    head.createDiv({
      cls: "zz-imp-progress-count",
      text: t("import.view.exec.progressCount", { done: progress.done, total: progress.total, pct })
    });
    const track = card.createDiv({ cls: "zz-imp-progress-track" });
    const fill = track.createDiv({ cls: "zz-imp-progress-fill" });
    fill.style.width = `${pct}%`;

    const logBox = card.createDiv({ cls: "zz-imp-progress-logs" });
    const logs = progress.recentLogs.length > 0
      ? progress.recentLogs
      : [{ ok: true, text: progress.currentLabel || t("import.view.exec.preparingLog", { folder: this.excerptsFolderLabel() }) }];
    for (const log of logs) {
      const row = logBox.createDiv({ cls: "zz-imp-progress-log-row" });
      const iconSpan = row.createSpan({ cls: log.ok ? "zz-imp-log-ok" : "zz-imp-log-warn" });
      setIcon(iconSpan, log.ok ? "check" : "history");
      row.createSpan({ cls: "zz-imp-progress-log-text", text: log.text });
    }

    const foot = card.createDiv({ cls: "zz-imp-progress-foot" });
    foot.createSpan({
      cls: "zz-imp-progress-note",
      text: t("import.view.exec.silentNote")
    });
    this.button(foot, this.cancelRequested ? t("import.view.exec.cancelling") : t("import.view.exec.cancel"), {
      icon: "x",
      cls: "zz-btn-sm zz-btn-danger-ghost",
      disabled: this.cancelRequested,
      onClick: () => {
        this.cancelRequested = true;
        this.state.execProgress = {
          ...this.state.execProgress,
          currentLabel: t("import.view.exec.cancelling")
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
    textCol.createEl("h2", { text: t("import.view.exec.failedTitle") });
    textCol.createDiv({ cls: "zz-imp-result-sub", text: t("import.view.exec.failedSub") });
    const actions = hero.createDiv({ cls: "zz-imp-result-actions" });
    this.button(actions, t("import.view.exec.backPreviewCheck"), {
      cls: "zz-btn-sm zz-btn-primary",
      onClick: () => void this.backToPreview()
    });
    this.button(actions, t("import.view.exec.manageLedger"), {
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
    body.createEl("strong", { text: t("import.view.exec.readableError") });
    body.createSpan({ text: this.state.execError ?? t("import.view.exec.unknownError") });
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
    if (result.createdCount > 0) doneParts.push(t("import.view.result.createdPart", { count: result.createdCount }));
    if (mergedCount > 0) doneParts.push(t("import.view.result.mergedPart", { count: mergedCount }));
    if (result.createdBooksCount > 0) doneParts.push(t("import.view.result.booksPart", { count: result.createdBooksCount }));
    const heroTitle = result.wasCancelled
      ? t("import.view.result.cancelled", {
        created: result.createdCount,
        merged: mergedCount > 0 ? t("import.view.result.cancelledMerged", { count: mergedCount }) : ""
      })
      : hasFail
        ? t("import.view.result.completedWithFail", { count: result.failedItems.length })
        : doneParts.length === 0
          ? t("import.view.result.ledgerOnlyDone")
          : t("import.view.result.completed", { parts: doneParts.join(t("common.listSeparator")) });
    const hero = shell.createDiv({ cls: "zz-imp-result-hero" });
    const left = hero.createDiv({ cls: "zz-imp-result-hero-left" });
    const iconBox = left.createDiv({ cls: `zz-imp-result-icon${hasFail || result.wasCancelled ? " is-warn" : ""}` });
    setIcon(iconBox, hasFail || result.wasCancelled ? "alert-triangle" : "check-circle");
    const textCol = left.createDiv();
    textCol.createEl("h2", { text: heroTitle });
    const sub = textCol.createDiv({ cls: "zz-imp-result-sub" });
    const srcName = result.source === "apple"
      ? t("import.view.result.sourceAppleCopy")
      : result.source === "tauriview"
        ? t("import.view.source.tauriTitle")
        : "Kindle My Clippings.txt";
    sub.appendText(t("import.view.result.subPrefix", { source: srcName, file: localizeImportStoredText(result.fileName) }));
    sub.createEl("code", { text: "import-state.json" });

    const actions = hero.createDiv({ cls: "zz-imp-result-actions" });
    this.button(actions, t("import.view.exec.manageLedger"), {
      icon: "history",
      cls: "zz-btn-sm",
      onClick: () => {
        this.state.view = "ledger";
        this.requestRender();
      }
    });
    this.button(actions, t("import.view.result.continueOther"), {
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
    this.button(actions, t("import.view.result.goExcerpts"), {
      icon: "arrow-right",
      cls: "zz-btn-sm zz-btn-primary",
      onClick: () => this.host.returnTo("excerpts")
    });

    const kpiStrip = shell.createDiv({ cls: "zz-imp-kpi-strip" });
    const kpis = [
      {
        label: t("import.view.result.kpiCreated"),
        value: String(result.createdCount),
        sub: t("import.view.result.kpiBooksSub", { count: result.createdBooksCount }),
        tone: "is-accent"
      },
      ...(mergedCount > 0
        ? [{
          label: t("import.view.result.kpiMerged"),
          value: String(mergedCount),
          sub: t("import.view.result.kpiMergedSub"),
          tone: "is-accent"
        }]
        : []),
      {
        label: t("import.view.result.kpiImported"),
        value: String(result.skippedImported),
        sub: t("import.view.result.kpiImportedSub"),
        tone: ""
      },
      {
        label: t("import.view.result.kpiIgnored"),
        value: String(result.skippedIgnored),
        sub: t("import.view.result.kpiIgnoredSub"),
        tone: ""
      },
      {
        label: t("import.view.result.kpiInvalid"),
        value: String(result.skippedInvalid),
        sub: result.wasCancelled
          ? t("import.view.result.kpiInvalidCancelled", { count: result.remainingOnCancel })
          : t("import.view.result.kpiInvalidDefault"),
        tone: ""
      },
      {
        label: t("import.view.result.kpiFailed"),
        value: String(result.failedItems.length),
        sub: hasFail ? t("import.view.result.kpiFailedSubRetry") : t("import.view.result.kpiFailedSubAllOk"),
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
      mergeTitle.createSpan({
        text: t("import.view.result.mergedPanelTitle", { count: result.mergedItems.length })
      });
      mergeHead.createSpan({ cls: "zz-imp-panel-sub", text: t("import.view.result.mergedPanelSub") });
      for (const merged of result.mergedItems) {
        const row = mergePanel.createDiv({ cls: "zz-imp-merged-row" });
        const leftPart = row.createDiv({ cls: "zz-imp-merged-row-main" });
        const topLine = leftPart.createDiv({ cls: "zz-imp-merged-row-top" });
        topLine.createEl("strong", { text: t("common.bookTitle", { name: localizeImportStoredText(merged.bookName) }) });
        for (const src of merged.existingSources) {
          this.tagPill(topLine, importSourceLabel(src), sourcePillTone(src));
        }
        this.tagPill(
          topLine,
          t("import.view.result.mergedTagPlus", { source: importSourceLabel(result.source) }),
          sourcePillTone(result.source)
        );
        const actionDesc = merged.updatedQuote && merged.updatedInsight
          ? t("import.view.result.actionQuoteAndNote")
          : merged.updatedQuote
            ? t("import.view.result.actionQuote")
            : merged.updatedInsight
              ? t("import.view.result.actionNote")
              : t("import.view.result.actionBind");
        this.tagPill(topLine, actionDesc, "is-ok");
        leftPart.createDiv({ cls: "zz-imp-diff-path", text: merged.cardPath });
      }
    }

    if (hasFail) {
      const panel = shell.createDiv({ cls: "zz-imp-panel zz-imp-failed-panel" });
      const head = panel.createDiv({ cls: "zz-imp-panel-head" });
      const title = head.createDiv({ cls: "zz-imp-panel-title zz-imp-title-danger" });
      this.icon(title, "alert-triangle");
      title.createSpan({ text: t("import.view.result.failedTitle", { count: result.failedItems.length }) });
      this.button(head, t("import.view.result.retryFailed"), {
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
          text: t("import.view.result.failedQuote", {
            quote: localizeImportStoredText(summarizeQuote(failure.item.quote || failure.item.insight))
          })
        });
      }
    }

    const perPanel = shell.createDiv({ cls: "zz-imp-panel" });
    const perHead = perPanel.createDiv({ cls: "zz-imp-panel-head" });
    const perTitle = perHead.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(perTitle, "library");
    perTitle.createSpan({ text: t("import.view.result.perBookTitle") });
    perHead.createSpan({ cls: "zz-imp-panel-sub", text: t("import.view.result.perBookSub") });
    const table = perPanel.createEl("table", { cls: "zz-imp-result-table" });
    const thead = table.createEl("thead");
    const headRow = thead.createEl("tr");
    for (const heading of [
      t("import.view.result.colBook"),
      t("import.view.result.colCreated"),
      t("import.view.result.colReasons"),
      t("import.view.result.colAction")
    ]) headRow.createEl("th", { text: heading });
    const tbody = table.createEl("tbody");
    const perBookRows = sortPerBookResultsForDisplay(result.perBook).filter(
      (row) => row.created > 0 || (row.merged ?? 0) > 0 || row.skippedImported > 0 || row.skippedIgnored > 0 || row.skippedInvalid > 0 || row.failed > 0
    );
    if (perBookRows.length === 0) {
      const tr = tbody.createEl("tr");
      tr.createEl("td", { attr: { colspan: "4" }, text: t("import.view.result.noPerBook") });
    }
    for (const row of perBookRows) {
      const tr = tbody.createEl("tr");
      const bookCell = tr.createEl("td");
      const bookWrap = bookCell.createDiv({ cls: "zz-imp-result-book" });
      const displayTitle = localizeImportStoredText(row.title);
      const name = row.isSkippedBook ? displayTitle : t("common.bookTitle", { name: displayTitle });
      bookWrap.createEl("strong", { text: name });
      if (row.isSkippedBook) this.tagPill(bookWrap, t("import.view.metric.skip"), "");
      else if (row.isNewBook) this.tagPill(bookWrap, t("import.view.metric.newBooksLabel"), "is-info");
      else this.tagPill(bookWrap, t("import.view.step4.sectionMatchedLabel"), "is-ok");
      const createdCell = tr.createEl("td");
      createdCell.createEl("strong", {
        text: `+${row.created}`,
        cls: row.created > 0 ? "zz-imp-created-count" : "zz-imp-created-zero"
      });
      if ((row.merged ?? 0) > 0) {
        createdCell.createSpan({
          cls: "zz-imp-merged-inline",
          text: t("import.view.result.mergedInline", { count: row.merged ?? 0 })
        });
      }
      const reasons: string[] = [];
      if (row.skippedImported > 0) reasons.push(t("import.view.result.reasonImported", { count: row.skippedImported }));
      if (row.skippedIgnored > 0) reasons.push(t("import.view.result.reasonIgnored", { count: row.skippedIgnored }));
      if (row.skippedInvalid > 0) reasons.push(t("import.view.result.reasonInvalid", { count: row.skippedInvalid }));
      if (row.failed > 0) reasons.push(t("import.view.result.reasonFailed", { count: row.failed }));
      tr.createEl("td", {
        cls: "zz-imp-result-reasons",
        text: reasons.length > 0 ? reasons.join(" · ") : t("import.view.result.noReasons")
      });
      const actionCell = tr.createEl("td", { cls: "zz-imp-result-action" });
      const book = this.bookByKey(row.bookKey);
      if (row.bookKey && (book || row.bookPath)) {
        this.button(actionCell, t("import.view.result.viewBook"), {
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
      body.createEl("strong", { text: t("import.view.ledger.unavailablePrefix") });
      body.createSpan({ text: t("import.view.ledger.writeDisabled", { error: loadError }) });
    }

    const notice = shell.createDiv({ cls: "zz-imp-notice-bar" });
    this.icon(notice, "shield-check");
    notice.createDiv({
      text: t("import.view.ledger.notice")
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
    renderLedgerTab("ignored", "trash", t("import.view.ledger.tabIgnored"), ignored.length);
    renderLedgerTab("mappings", "library", t("import.view.ledger.tabMappings"), ledgerState.bookMappings.length);
    const pillWrap = subtabs.createDiv({ cls: "zz-imp-ledger-pills" });
    this.tagPill(pillWrap, t("import.view.ledger.sourceCount", { count: kindleCount }));
    this.tagPill(pillWrap, t("import.view.ledger.sourceCountApple", { count: appleCount }), "is-info");
    this.tagPill(pillWrap, t("import.view.ledger.sourceCountTauri", { count: tauriviewCount }), "is-ok");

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
      { key: "all", label: t("import.view.ledger.filterAll"), count: ignored.length },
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
    bookSelect.createEl("option", { text: t("import.view.ledger.allBooks"), attr: { value: "all" } });
    for (const bookName of bookNames) {
      const option = bookSelect.createEl("option", {
        text: t("common.bookTitle", { name: localizeImportStoredText(bookName) }),
        attr: { value: bookName }
      });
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
      attr: { type: "text", placeholder: t("import.view.ledger.searchPlaceholder"), "data-zz-focus": "import-ledger-search" }
    });
    searchInput.value = this.state.ledgerSearch;
    this.bindTextInput(searchInput, (value) => {
      this.state.ledgerSearch = value;
      this.requestRender();
    });

    this.button(toolbar, t("import.view.ledger.clearFiltered", { count: filtered.length }), {
      icon: "trash",
      cls: "zz-btn-sm zz-btn-danger-ghost",
      disabled: filtered.length === 0 || Boolean(this.host.plugin.imports.getLoadError()),
      onClick: () => this.openClearIgnoredConfirm(filtered, "filtered")
    });

    const list = shell.createDiv({ cls: "zz-imp-item-list" });
    if (filtered.length === 0) {
      list.createDiv({
        cls: "zz-imp-panel zz-imp-empty",
        text: ignored.length === 0 ? t("import.view.ledger.emptyAll") : t("import.view.ledger.emptyFiltered")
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
        text: record.bookName
          ? t("common.bookTitle", { name: localizeImportStoredText(record.bookName) })
          : t("import.view.ledger.unlinkedBook")
      });
      this.tagPill(titleRow, ignoredReasonLabel(record.reason), "is-warn");
      main.createDiv({
        cls: "zz-imp-quote zz-imp-tombstone-quote",
        text: localizeImportStoredText(record.quotePreview) || t("import.view.ledger.noQuotePreview")
      });
      const dates = main.createDiv({ cls: "zz-imp-tombstone-dates" });
      dates.appendText(t("import.view.ledger.dates", {
        sourceDate: record.sourceDate || t("import.view.unknown"),
        deletedAt: formatIgnoredTime(record.deletedAt)
      }));
      const actions = row.createDiv({ cls: "zz-imp-tombstone-actions" });
      this.button(actions, t("import.view.ledger.restoreImport"), {
        icon: "rotate-ccw",
        cls: "zz-btn-sm",
        title: t("import.view.ledger.restoreTitle"),
        disabled: Boolean(this.host.plugin.imports.getLoadError()),
        onClick: () => void this.restoreIgnoredRecords([record.sourceId])
      });
      const clearBtn = actions.createEl("button", {
        cls: "zz-icon-btn zz-icon-btn-danger",
        attr: { type: "button", title: t("import.view.ledger.clearTitle") }
      });
      setIcon(clearBtn, "trash");
      clearBtn.disabled = Boolean(this.host.plugin.imports.getLoadError());
      clearBtn.addEventListener("click", () => this.openClearIgnoredConfirm([record], "single"));
    }
  }

  private renderLedgerMappings(shell: HTMLElement, ledgerState: ReturnType<ZhaiZhaiPlugin["imports"]["getLedgerState"]>): void {
    const mappingPanel = shell.createDiv({ cls: "zz-imp-panel" });
    const head = mappingPanel.createDiv({ cls: "zz-imp-panel-head" });
    const title = head.createDiv({ cls: "zz-imp-panel-title" });
    this.icon(title, "library");
    title.createSpan({
      text: t("import.view.ledger.mappingsTitle", { count: ledgerState.bookMappings.length })
    });
    head.createSpan({ cls: "zz-imp-panel-sub", text: t("import.view.ledger.mappingsSub") });
    if (ledgerState.bookMappings.length === 0) {
      mappingPanel.createDiv({ cls: "zz-imp-empty", text: t("import.view.ledger.noMappings") });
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
          titleRow.createEl("strong", {
            text: localizeImportStoredText(mapping.sourceTitle) || t("import.view.ledger.unnamedSourceBook")
          });
          titleRow.createSpan({ cls: "zz-imp-mapping-arrow", text: "→" });
          titleRow.createEl("strong", {
            cls: "zz-imp-mapping-target",
            text: target ? t("common.bookTitle", { name: target.name }) : t("import.view.ledger.bookGone")
          });
          main.createDiv({
            cls: "zz-imp-tombstone-dates",
            text: t("import.view.ledger.authorUpdated", {
              author: mapping.sourceAuthor || t("import.view.unknown"),
              updated: formatIgnoredTime(mapping.updatedAt)
            })
          });
          const actions = row.createDiv({ cls: "zz-imp-tombstone-actions" });
          this.button(actions, t("import.view.ledger.unlink"), {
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
            text: target
              ? t("common.bookTitle", { name: target.name })
              : t("import.view.ledger.bookGoneKey", { key: bookKey })
          });
          this.tagPill(groupHead, t("import.view.ledger.multiSource", { count: mappings.length }), "is-ok");
          const subList = groupBox.createDiv({ cls: "zz-imp-multi-mapping-list" });
          for (const mapping of mappings) {
            const subRow = subList.createDiv({ cls: "zz-imp-multi-mapping-item" });
            const info = subRow.createDiv({ cls: "zz-imp-tombstone-main" });
            const titleRow = info.createDiv({ cls: "zz-imp-tombstone-title" });
            this.tagPill(titleRow, importSourceLabel(mapping.source), sourcePillTone(mapping.source));
            titleRow.createSpan({
              text: localizeImportStoredText(mapping.sourceTitle) || t("import.view.ledger.unnamedSourceBook")
            });
            info.createDiv({
              cls: "zz-imp-tombstone-dates",
              text: t("import.view.ledger.authorUpdatedAt", {
                author: mapping.sourceAuthor || t("import.view.unknown"),
                updated: formatIgnoredTime(mapping.updatedAt)
              })
            });
            this.button(subRow, t("import.view.ledger.unlink"), {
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
    runsTitle.createSpan({ text: t("import.view.ledger.runsTitle") });
    if (ledgerState.runs.length === 0) {
      runsPanel.createDiv({ cls: "zz-imp-empty", text: t("import.view.ledger.noRuns") });
      return;
    }
    const table = runsPanel.createEl("table", { cls: "zz-imp-result-table" });
    const thead = table.createEl("thead");
    const headRow = thead.createEl("tr");
    for (const heading of [
      t("import.view.ledger.colTime"),
      t("import.view.ledger.colSourceFile"),
      t("import.view.ledger.colStats")
    ]) headRow.createEl("th", { text: heading });
    const tbody = table.createEl("tbody");
    for (const run of ledgerState.runs) {
      const tr = tbody.createEl("tr");
      tr.createEl("td", { cls: "zz-imp-run-time", text: run.at });
      const fileCell = tr.createEl("td");
      const pill = this.tagPill(fileCell, importSourceLabel(run.source), sourcePillTone(run.source));
      pill.style.marginRight = "6px";
      fileCell.createSpan({ text: localizeImportStoredText(run.fileLabel) });
      const stat = tr.createEl("td", { cls: "zz-imp-run-stats" });
      stat.appendText(t("import.view.ledger.runAddedPrefix"));
      stat.createEl("strong", { text: String(run.createdCount) });
      stat.appendText(t("import.view.ledger.runStats", {
        merged: (run.mergedCount ?? 0) > 0
          ? t("import.view.ledger.runMerged", { count: run.mergedCount ?? 0 })
          : "",
        books: run.createdBooks > 0 ? t("import.view.ledger.runBooks", { count: run.createdBooks }) : "",
        imported: run.skippedImported,
        ignored: run.skippedIgnored,
        invalid: run.skippedInvalid
      }));
      if (run.failedCount > 0) {
        const failSpan = stat.createEl("span", {
          cls: "zz-imp-danger-text",
          text: t("import.view.ledger.runFailed", { count: run.failedCount })
        });
        failSpan.style.color = "var(--zz-danger)";
      }
    }
  }

  private async restoreIgnoredRecords(sourceIds: string[]): Promise<void> {
    try {
      const removed = await this.host.plugin.imports.restoreIgnored(sourceIds);
      if (removed > 0) new Notice(t("import.view.restore.recordsDone", { count: removed }));
      this.requestRender();
    } catch (error) {
      new Notice(t("import.view.ledger.restoreFail", { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  private openClearIgnoredConfirm(records: ImportIgnoredRecord[], scope: "single" | "filtered"): void {
    if (records.length === 0) return;
    const ids = records.map((record) => record.sourceId);
    const isSingle = scope === "single";
    const message = isSingle
      ? t("import.view.ledger.clearMessageSingle")
      : t("import.view.ledger.clearMessageBatch", { count: records.length });
    const modal = new ImportConfirmModal(this.host.plugin.app, {
      title: isSingle
        ? t("import.view.ledger.clearTitleSingle")
        : t("import.view.ledger.clearTitleBatch", { count: records.length }),
      message,
      confirmLabel: isSingle
        ? t("import.view.ledger.confirmSingle")
        : t("import.view.ledger.confirmBatch", { count: records.length }),
      onConfirm: async () => {
        try {
          const removed = await this.host.plugin.imports.clearIgnored(ids);
          new Notice(t("import.view.ledger.clearDone", { count: removed }));
          this.requestRender();
        } catch (error) {
          new Notice(t("import.view.ledger.clearFail", { error: error instanceof Error ? error.message : String(error) }));
          throw error;
        }
      }
    });
    modal.open();
  }

  private async unlinkMapping(source: ImportSource, sourceBookId: string): Promise<void> {
    try {
      const changed = await this.host.plugin.imports.unlinkBookMapping(source, sourceBookId);
      if (changed) new Notice(t("import.view.ledger.unlinkDone"));
      this.requestRender();
    } catch (error) {
      new Notice(t("import.view.ledger.unlinkFail", { error: error instanceof Error ? error.message : String(error) }));
    }
  }
}

/* ============================ 辅助函数 ============================ */

function sourcePillTone(source: ImportSource): "" | "is-ok" | "is-info" {
  if (source === "apple") return "is-info";
  if (source === "tauriview") return "is-ok";
  return "";
}

function candidateOptionLabel(name: string, author: readonly string[]): string {
  const detail = author.map((entry) => String(entry).trim()).filter(Boolean).join(" / ");
  return detail
    ? t("import.match.candidateWithDetail", { name, detail })
    : t("import.match.candidate", { name });
}

function itemCountText(count: number): string {
  return t(count === 1 ? "import.view.count.itemOne" : "import.view.count.itemMany", { count });
}

function bookCountText(count: number): string {
  return t(count === 1 ? "import.view.count.bookOne" : "import.view.count.bookMany", { count });
}

function metricUnit(count: number, kind: "item" | "book" | "excerpt"): string {
  if (kind === "book") return t(count === 1 ? "import.view.unit.bookOne" : "import.view.unit.bookMany");
  if (kind === "excerpt") return t(count === 1 ? "import.view.unit.excerptOne" : "import.view.unit.excerptMany");
  return t(count === 1 ? "import.view.unit.itemOne" : "import.view.unit.itemMany");
}

function pbookCountText(count: number): string {
  return t(count === 1 ? "import.view.pbook.newCountOne" : "import.view.pbook.newCountMany", { count });
}


function formatIgnoredTime(value: string): string {
  if (!value) return t("import.view.unknown");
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
    if (check.title === t("import.apple.check.scopeInfoTitle")) continue;
    if (seen.has(check.title)) continue;
    seen.add(check.title);
    result.push(check);
  }
  return result;
}
