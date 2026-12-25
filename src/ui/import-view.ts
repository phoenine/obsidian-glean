/**
 * P3 高亮导入站内全画布视图：
 * 5 步向导（选择来源 → 读取与校验 → 书目匹配 → 数据预览与确认 → 批量进度与结果）
 * + 账本管理视图（已忽略/已删除记录、书目关联与导入历史）。
 * 复用拾墨既有绿系 / 深色 tokens 与三档 Container Query 响应式，不新增左侧边栏。
 */
import { Notice, setIcon } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import { ImportConfirmModal } from "./import-confirm-modal";
import {
  collectIgnoredBookNames,
  filterIgnoredRecords,
  ignoredReasonLabel
} from "../utils/import-ledger";
import { summarizeQuote } from "../utils/import-normalize";
import {
  buildPreviewBookSections,
  describeImportLedgerWork,
  evaluateMatchingNextGate,
  evaluateImportConfirmation
} from "../utils/import-preview";
import {
  importBookDisplayBucket,
  sortImportBookGroupsForDisplay
} from "../utils/book-match";
import type {
  ClassifiedImportItem,
  ImportBookGroup,
  ImportCheck,
  ImportExecutionProgress,
  ImportExecutionResult,
  ImportIgnoredRecord,
  ImportParsedItem,
  ImportParseResult,
  ImportPreview,
  ImportPreviewSummary,
  ImportSkippedRecord,
  ImportSource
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
type ItemFilter = "all" | "new" | "imported" | "ignored" | "skipped";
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
  itemFilter: ItemFilter;
  autoMatchedExpanded: boolean;
  deferredItemsExpanded: boolean;
  skippedGroupsExpanded: boolean;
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
    itemFilter: "all",
    autoMatchedExpanded: false,
    deferredItemsExpanded: false,
    skippedGroupsExpanded: false,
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
    appleReadMode: "auto"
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
    if (!bookKey) return undefined;
    return this.booksCache.find((book) => book.bookKey === bookKey);
  }

  private requestRender(): void {
    this.host.requestRender();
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
    const steps: { num: WizardStep; label: string; sub: string }[] = [
      { num: 1, label: "选择来源", sub: "Kindle / Apple Books" },
      {
        num: 2,
        label: "读取与校验",
        sub: this.state.source === "apple" ? "自动授权读取 / /tmp 手动副本" : "解析剪贴文本"
      },
      { num: 3, label: "书目匹配", sub: "确认归属 · 将新建清单" },
      { num: 4, label: "数据预览与确认", sub: "按书分组预览 · 确认导入" },
      { num: 5, label: "导入结果", sub: "批量建卡与摘要" }
    ];
    const stepper = shell.createDiv({ cls: "zz-imp-stepper", attr: { role: "navigation", "aria-label": "导入步骤" } });
    for (const step of steps) {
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
      const textWrap = button.createSpan({ cls: "zz-imp-step-text" });
      textWrap.createSpan({ cls: "zz-imp-step-label", text: step.label });
      textWrap.createSpan({ cls: "zz-imp-step-sub", text: step.sub });
      if (clickable) {
        button.addEventListener("click", () => {
          this.state.step = step.num;
          this.requestRender();
        });
      }
    }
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
      text: "严格 Local-first：只增不改，重复导入不覆盖 Obsidian 内的笔记修改；已删除卡片自动记入墓碑、不复活。"
    });

    const grid = shell.createDiv({ cls: "zz-imp-source-grid" });
    this.renderSourceCard(grid, "kindle");
    this.renderSourceCard(grid, "apple");

    const notice = shell.createDiv({ cls: "zz-imp-notice-bar" });
    this.icon(notice, "info");
    const noticeBody = notice.createDiv();
    const strong = noticeBody.createEl("strong", { text: "当前版本范围说明：" });
    strong.insertAdjacentText("afterend", "微信读书（WeRead）、Kindle App HTML 与 Readwise CSV 暂缓支持；Apple Books 支持「授权自动读取（按系统设置授予 Apple Books 数据访问权限）」或「手动副本 / 复制命令（无需授权，只读副本）」，仅处理 EPUB 划线与笔记（PDF 高亮、书签与阅读位置自动跳过）。导入卡片严格遵循现有 KnowledgeOS 格式，不新增 frontmatter 来源字段。");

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
        `${summary.lastRun.at} · ${summary.lastRun.source === "apple" ? "Apple Books" : "Kindle"}`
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
    const appleUnsupported = isApple && !this.host.plugin.imports.isAppleImportSupported();
    const card = parent.createDiv({
      cls: `zz-imp-source-card${appleUnsupported ? " is-disabled" : ""}`,
      attr: { role: "button", tabindex: appleUnsupported ? "-1" : "0" }
    });
    const head = card.createDiv({ cls: "zz-imp-source-head" });
    const iconBox = head.createDiv({ cls: `zz-imp-source-icon${isApple ? " is-apple" : ""}` });
    setIcon(iconBox, isApple ? "book-copy" : "file-text");
    const headText = head.createDiv();
    headText.createDiv({
      cls: "zz-imp-source-title",
      text: isApple ? "Apple Books 本地高亮（macOS）" : "Kindle 本地文件（My Clippings.txt）"
    });
    headText.createDiv({
      cls: "zz-imp-source-sub",
      text: isApple
        ? "授权自动读取原库，或手动副本 / 复制命令只读解析 · 仅限 EPUB"
        : "通过 USB 从 Kindle 复制到电脑的剪贴文本"
    });

    const bullets = card.createEl("ul", { cls: "zz-imp-source-bullets" });
    const bulletTexts = isApple
      ? [
          "基于稳定注解 ID 去重，支持划线正文与关联笔记导入",
          "支持授权自动读取：按系统设置授予 Apple Books 数据访问权限（原库只读不改）",
          "也支持手动副本 / 复制命令（无需授权，只读副本；不触发下载或 DRM）"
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
    hint.createEl("code", { text: isApple ? "APPLE" : "Kindle" });
    const action = this.button(foot, isApple ? "选择 Apple Books 导入" : "选择 Kindle 导入", {
      icon: "arrow-right",
      cls: "zz-btn-sm zz-btn-primary",
      disabled: appleUnsupported,
      onClick: () => this.pickSource(source)
    });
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
      this.state.execState = "idle";
      this.state.lastResult = null;
      this.state.execError = null;
      if (source === "apple") {
        this.state.appleReadMode = "auto";
        this.state.appleStatus = null;
      }
    }
    if (source === "apple" && (changed || !this.state.appleStatus)) {
      void this.refreshAppleStatus();
    }
    this.requestRender();
  }

  /* ============================ Step 2：读取与校验 ============================ */

  private renderStep2(shell: HTMLElement): void {
    const isApple = this.state.source === "apple";
    const parseResult = this.state.parseResult;
    const checks = parseResult?.checks ?? this.state.validationChecks;
    const validationError = parseResult?.validationError ?? this.state.validationError;
    const canNext = this.canProceedStep2();

    if (isApple) {
      this.renderAppleStep2(shell, parseResult, checks, validationError, canNext);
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
    this.state.itemFilter = "all";
    this.state.autoMatchedExpanded = false;
    this.state.deferredItemsExpanded = false;
    this.state.skippedGroupsExpanded = false;
    this.state.execState = "idle";
    this.state.lastResult = null;
    this.state.execError = null;
    this.state.step = 2;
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
      this.applyPreview(preview);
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
      const preview = this.host.plugin.imports.buildPreviewWithGroups(parseResult, this.state.groups);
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
    const isApple = parseResult.source === "apple";
    const orderedGroups = sortImportBookGroupsForDisplay(this.state.groups);
    const confirmGroups: ImportBookGroup[] = [];
    const newGroups: ImportBookGroup[] = [];
    const autoGroups: ImportBookGroup[] = [];
    const skippedGroups: ImportBookGroup[] = [];
    for (const group of orderedGroups) {
      const bucket = importBookDisplayBucket(group);
      if (bucket === "matched") autoGroups.push(group);
      else if (bucket === "new") newGroups.push(group);
      else if (group.isUnknownMeta || group.action !== "skip") confirmGroups.push(group);
      else skippedGroups.push(group);
    }

    const top = shell.createDiv({ cls: "zz-imp-step3-top" });
    const source = top.createDiv({ cls: "zz-imp-step3-source" });
    this.icon(source, isApple ? "shield-check" : "file-text");
    source.createSpan({ cls: "zz-imp-step3-source-main", text: isApple ? "校验通过" : "解析完成" });
    source.createSpan({
      cls: "zz-imp-step3-source-meta",
      text: `${isApple ? "Apple Books（EPUB 副本）" : "Kindle My Clippings.txt"} · ${parseResult.fileName}`
    });

    const summaryBar = shell.createDiv({ cls: "zz-imp-step3-summary", attr: { role: "region", "aria-label": "书目匹配摘要" } });
    const stats = summaryBar.createDiv({ cls: "zz-imp-step3-stats" });
    const addBookStat = (label: string, value: number, tone = "") => {
      const span = stats.createSpan({ cls: `zz-imp-step3-stat${tone ? ` ${tone}` : ""}` });
      span.appendText(`${label} `);
      span.createEl("strong", { text: String(value) });
      span.appendText(" 本");
    };
    addBookStat("已自动匹配", autoGroups.length, "is-accent");
    stats.createSpan({ cls: "zz-imp-step3-sep", text: "·" });
    addBookStat("将新建", newGroups.length);
    stats.createSpan({ cls: "zz-imp-step3-sep", text: "·" });
    addBookStat("已跳过", skippedGroups.length, skippedGroups.length > 0 ? "is-muted" : "");
    if (confirmGroups.length > 0) {
      stats.createSpan({ cls: "zz-imp-step3-sep", text: "·" });
      addBookStat("需要确认", confirmGroups.length, "is-warn");
    }

    if (confirmGroups.length > 0) this.renderStep3ConfirmSection(shell, confirmGroups);
    if (autoGroups.length > 0) this.renderStep3AutoMatchedSection(shell, autoGroups);
    if (newGroups.length > 0) this.renderStep3NewBooksSection(shell, newGroups, isApple ? "APPLE" : "Kindle");
    if (skippedGroups.length > 0) this.renderStep3SkippedSection(shell, skippedGroups);

    const footer = shell.createDiv({ cls: "zz-imp-footer-bar" });
    const status = footer.createDiv({ cls: "zz-imp-footer-status" });
    const gate = evaluateMatchingNextGate({
      groups: this.state.groups,
      summaryPendingBooks: summary.pendingBooks,
      previewError: this.state.previewError,
      busy: this.state.busy
    });
    if (gate.pendingBooks > 0) {
      const warn = status.createSpan({ cls: "zz-imp-warn-text" });
      this.icon(warn, "alert-triangle", "zz-icon zz-imp-inline-icon");
      warn.createSpan({ text: `还有 ${gate.pendingBooks} 本书目待确认匹配` });
    } else if (this.state.previewError) {
      const err = status.createSpan({ cls: "zz-imp-danger-text" });
      this.icon(err, "alert-triangle", "zz-icon zz-imp-inline-icon");
      err.createSpan({ text: `预览存在错误：${this.state.previewError}` });
    } else if (this.state.busy) {
      status.createSpan({ cls: "zz-imp-muted-text", text: "正在处理中…" });
    } else {
      const ready = status.createSpan();
      this.icon(ready, "check-circle", "zz-icon zz-imp-inline-icon");
      ready.appendText(`书目匹配完成：已自动匹配 ${autoGroups.length} 本、将新建 ${newGroups.length} 本、已跳过 ${skippedGroups.length} 本`);
      if (confirmGroups.length > 0) ready.appendText(`、缺失元数据/孤儿 ${confirmGroups.length} 本默认跳过`);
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

  private goToStep4(): void {
    const summary = this.state.summary;
    if (!summary) return;
    const gate = evaluateMatchingNextGate({
      groups: this.state.groups,
      summaryPendingBooks: summary.pendingBooks,
      previewError: this.state.previewError,
      busy: this.state.busy
    });
    if (!gate.allowed) return;
    this.state.step = 4;
    this.requestRender();
  }

  private renderStep3SectionHead(
    section: HTMLElement,
    options: {
      title: string;
      count?: number;
      unit?: string;
      format?: "paren" | "plain";
      meta?: string;
      trailing?: string;
      collapsible?: boolean;
      expanded?: boolean;
      onToggle?: () => void;
      controlsId?: string;
    }
  ): void {
    const countUnit = options.unit ?? "本";
    const titleText = options.count === undefined
      ? options.title
      : options.format === "plain"
        ? `${options.title} ${options.count} ${countUnit}`
        : `${options.title}（${options.count} ${countUnit}）`;
    const renderInner = (head: HTMLElement) => {
      if (options.collapsible) {
        const chevron = head.createSpan({ cls: "zz-imp-step3-section-chevron" });
        setIcon(chevron, options.expanded ? "chevron-down" : "chevron-right");
      }
      head.createSpan({ cls: "zz-imp-step3-section-title", text: titleText });
      if (options.meta) head.createSpan({ cls: "zz-imp-step3-section-meta", text: options.meta });
      if (options.trailing) head.createSpan({ cls: "zz-imp-step3-section-trailing", text: options.trailing });
    };
    if (options.collapsible && options.onToggle) {
      const head = section.createEl("button", {
        cls: "zz-imp-step3-section-head is-toggle",
        attr: {
          type: "button",
          "aria-expanded": options.expanded ? "true" : "false",
          ...(options.controlsId ? { "aria-controls": options.controlsId } : {})
        }
      });
      renderInner(head);
      head.addEventListener("click", options.onToggle);
      return;
    }
    const head = section.createDiv({ cls: "zz-imp-step3-section-head" });
    renderInner(head);
  }

  private renderStep3ConfirmSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const section = shell.createDiv({ cls: "zz-imp-step3-section zz-imp-step3-confirm" });
    this.renderStep3SectionHead(section, { title: "需要确认", count: groups.length, format: "paren" });
    const body = section.createDiv({ cls: "zz-imp-step3-section-body" });
    for (const group of groups) {
      const row = body.createDiv({ cls: "zz-imp-match-row is-confirm" });
      const info = row.createDiv({ cls: "zz-imp-match-info" });
      const titleLine = info.createDiv({ cls: "zz-imp-match-title" });
      titleLine.createSpan({ cls: "zz-imp-match-source-title", text: group.sourceTitle || "（缺失书名）" });
      const metaParts = [
        group.sourceAuthor ? `作者：${group.sourceAuthor}` : "作者未提供",
        `${this.groupItemCount(group)} 条摘抄`
      ];
      if (group.isUnknownMeta) {
        metaParts.push(group.isOrphan ? "孤儿标注 · 默认跳过，不创建 Unknown 书" : "缺失元数据 · 默认跳过，不创建 Unknown 书");
      } else if (group.candidates.length > 1) {
        metaParts.push(`命中 ${group.candidates.length} 本同名/相近书目，请确认归属`);
      } else {
        metaParts.push("请选择匹配现有书、新建或跳过");
      }
      info.createDiv({ cls: "zz-imp-match-meta", text: metaParts.join(" · ") });

      const select = row.createEl("select", {
        cls: "zz-select zz-imp-select zz-imp-match-select",
        attr: { "aria-label": `处理《${group.sourceTitle || "缺失书名"}》` }
      });
      if (group.isUnknownMeta) {
        if (group.action === "pending" || group.action === "new" || (group.action === "existing" && !group.targetBookKey)) {
          select.createEl("option", { text: "请选择处理方式…", attr: { value: "" } });
        } else {
          const skipOption = select.createEl("option", {
            text: "跳过（缺失元数据，不建 Unknown 书）",
            attr: { value: "skip" }
          });
          if (group.action === "skip") skipOption.selected = true;
        }
        this.appendBookSelectOptions(select, group);
        select.value = group.action === "skip" ? "skip" : "";
      } else {
        select.createEl("option", { text: "请选择处理方式…", attr: { value: "" } });
        this.appendBookSelectOptions(select, group);
        select.createEl("option", { text: "新建书籍", attr: { value: "new" } });
        select.createEl("option", { text: "跳过此书", attr: { value: "skip" } });
        if (group.action === "existing" && group.targetBookKey) select.value = `book:${group.targetBookKey}`;
        else if (group.action === "new") select.value = "new";
        else if (group.action === "skip") select.value = "skip";
        else select.value = "";
      }
      this.bindGroupSelect(select, group);
    }
  }

  private renderStep3NewBooksSection(
    shell: HTMLElement,
    groups: readonly ImportBookGroup[],
    sourceLabel: string
  ): void {
    const section = shell.createDiv({ cls: "zz-imp-step3-section zz-imp-step3-new" });
    this.renderStep3SectionHead(section, { title: "将新建书籍", count: groups.length, format: "paren" });
    const body = section.createDiv({ cls: "zz-imp-step3-section-body" });
    for (const group of groups) {
      const row = body.createDiv({ cls: `zz-imp-newbook-row${isGroupPending(group) ? " is-pending" : ""}` });
      const main = row.createDiv({ cls: "zz-imp-newbook-main" });
      const fields = main.createDiv({ cls: "zz-imp-newbook-fields" });
      const nameInput = fields.createEl("input", {
        cls: "zz-imp-input zz-imp-newbook-name",
        attr: {
          type: "text",
          placeholder: "书名",
          "aria-label": "新书书名",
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
      const authorInput = fields.createEl("input", {
        cls: "zz-imp-input zz-imp-newbook-author",
        attr: {
          type: "text",
          placeholder: "作者（可选，逗号分隔）",
          "aria-label": "新书作者",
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
      main.createDiv({
        cls: "zz-imp-newbook-meta",
        text: `来源 ${group.newBookDraft.source || sourceLabel} · 默认状态 ${group.newBookDraft.status || this.host.plugin.settings.defaultStatus} · ${this.groupItemCount(group)} 条摘抄`
      });

      const select = row.createEl("select", {
        cls: "zz-select zz-imp-select zz-imp-match-select",
        attr: { "aria-label": `处理《${group.sourceTitle || "未命名书籍"}》` }
      });
      const newOption = select.createEl("option", { text: "新建书籍", attr: { value: "new" } });
      newOption.selected = true;
      this.appendBookSelectOptions(select, group);
      select.createEl("option", { text: "跳过此书", attr: { value: "skip" } });
      select.value = "new";
      this.bindGroupSelect(select, group);
    }
  }

  private renderStep3AutoMatchedSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const expanded = this.state.autoMatchedExpanded;
    const section = shell.createDiv({ cls: "zz-imp-step3-section zz-imp-step3-auto" });
    this.renderStep3SectionHead(section, {
      title: "已自动匹配",
      count: groups.length,
      format: "plain",
      collapsible: true,
      expanded,
      controlsId: "zz-imp-step3-auto-body",
      trailing: expanded ? "收起" : "展开",
      onToggle: () => {
        this.state.autoMatchedExpanded = !this.state.autoMatchedExpanded;
        this.requestRender();
      }
    });
    if (!expanded) return;
    const body = section.createDiv({ cls: "zz-imp-step3-section-body", attr: { id: "zz-imp-step3-auto-body" } });
    for (const group of groups) {
      const row = body.createDiv({ cls: "zz-imp-match-row" });
      const info = row.createDiv({ cls: "zz-imp-match-info" });
      const titleLine = info.createDiv({ cls: "zz-imp-match-title" });
      titleLine.createSpan({ cls: "zz-imp-match-source-title", text: group.sourceTitle || "（缺失书名）" });
      const arrow = titleLine.createSpan({ cls: "zz-imp-match-arrow" });
      setIcon(arrow, "arrow-right");
      titleLine.createSpan({ cls: "zz-imp-match-target-title", text: `《${this.groupTargetName(group)}》` });
      const hint = group.authorHint || (group.matchOrigin === "ledger" ? "账本已记忆映射" : "");
      if (hint) info.createDiv({ cls: "zz-imp-match-meta zz-imp-match-hint", text: hint });

      const select = row.createEl("select", {
        cls: "zz-select zz-imp-select zz-imp-match-select",
        attr: { "aria-label": `更改《${group.sourceTitle || "缺失书名"}》的书目匹配`, title: "更改匹配" }
      });
      this.appendBookSelectOptions(select, group);
      select.createEl("option", { text: "新建书籍", attr: { value: "new" } });
      select.createEl("option", { text: "跳过此书", attr: { value: "skip" } });
      if (group.targetBookKey) select.value = `book:${group.targetBookKey}`;
      this.bindGroupSelect(select, group);
    }
  }

  private renderStep3SkippedSection(shell: HTMLElement, groups: readonly ImportBookGroup[]): void {
    const expanded = this.state.skippedGroupsExpanded;
    const section = shell.createDiv({ cls: "zz-imp-step3-section zz-imp-step3-skipped" });
    this.renderStep3SectionHead(section, {
      title: "已跳过",
      count: groups.length,
      format: "plain",
      collapsible: true,
      expanded,
      controlsId: "zz-imp-step3-skipped-body",
      trailing: expanded ? "收起" : "展开",
      onToggle: () => {
        this.state.skippedGroupsExpanded = !this.state.skippedGroupsExpanded;
        this.requestRender();
      }
    });
    if (!expanded) return;
    const body = section.createDiv({ cls: "zz-imp-step3-section-body", attr: { id: "zz-imp-step3-skipped-body" } });
    for (const group of groups) {
      const row = body.createDiv({ cls: "zz-imp-match-row" });
      const info = row.createDiv({ cls: "zz-imp-match-info" });
      const titleLine = info.createDiv({ cls: "zz-imp-match-title" });
      titleLine.createSpan({ cls: "zz-imp-match-source-title", text: group.sourceTitle || "（缺失书名）" });
      titleLine.createSpan({
        cls: "zz-imp-match-meta",
        text: group.matchOrigin === "remembered-skip" ? " · 已记住跳过" : " · 跳过"
      });
      if (group.sourceAuthor) info.createDiv({ cls: "zz-imp-match-meta", text: `作者：${group.sourceAuthor}` });

      const actions = row.createDiv({ cls: "zz-imp-match-actions" });
      const remember = actions.createEl("label", { cls: "zz-imp-remember-skip" });
      const checkbox = remember.createEl("input", { attr: { type: "checkbox" } });
      checkbox.checked = group.rememberSkip;
      remember.createSpan({ text: "记住跳过" });
      checkbox.addEventListener("change", () => {
        this.updateGroup(group.sourceBookId, (draft) => ({
          ...draft,
          rememberSkip: checkbox.checked
        }));
      });
      const select = actions.createEl("select", {
        cls: "zz-select zz-imp-select zz-imp-match-select",
        attr: { "aria-label": `更改《${group.sourceTitle || "缺失书名"}》的处理方式` }
      });
      const skipOption = select.createEl("option", { text: "保持跳过", attr: { value: "skip" } });
      skipOption.selected = true;
      this.appendBookSelectOptions(select, group);
      select.createEl("option", { text: "新建书籍", attr: { value: "new" } });
      select.value = "skip";
      this.bindGroupSelect(select, group);
    }
  }

  /* ============================ Step 4：数据预览与确认 ============================ */

  private renderStep4(shell: HTMLElement): void {
    const parseResult = this.state.parseResult;
    const summary = this.state.summary;
    if (!parseResult || !summary) {
      shell.createDiv({ cls: "zz-imp-panel", text: "暂无预览数据，请返回上一步重新读取来源文件。" });
      return;
    }
    const isApple = parseResult.source === "apple";
    const skipTotal = summary.importedCount + summary.ignoredCount + summary.skippedCount;

    const top = shell.createDiv({ cls: "zz-imp-step3-top" });
    const source = top.createDiv({ cls: "zz-imp-step3-source" });
    this.icon(source, isApple ? "shield-check" : "file-text");
    source.createSpan({ cls: "zz-imp-step3-source-main", text: isApple ? "校验通过" : "解析完成" });
    source.createSpan({
      cls: "zz-imp-step3-source-meta",
      text: `${isApple ? "Apple Books（EPUB 副本）" : "Kindle My Clippings.txt"} · ${parseResult.fileName}`
    });

    const summaryBar = shell.createDiv({ cls: "zz-imp-step3-summary", attr: { role: "region", "aria-label": "导入数据预览摘要" } });
    const stats = summaryBar.createDiv({ cls: "zz-imp-step3-stats" });
    const addItemStat = (label: string, value: number, suffix: string, tone = "") => {
      const span = stats.createSpan({ cls: `zz-imp-step3-stat${tone ? ` ${tone}` : ""}` });
      span.appendText(`${label} `);
      span.createEl("strong", { text: String(value) });
      span.appendText(` ${suffix}`);
    };
    addItemStat("将新增", summary.newCount, "条摘抄", "is-accent");
    stats.createSpan({ cls: "zz-imp-step3-sep", text: "·" });
    addItemStat("将新建", summary.newBooksCount, "本书籍");
    stats.createSpan({ cls: "zz-imp-step3-sep", text: "·" });
    addItemStat("跳过", skipTotal, "条", skipTotal > 0 ? "is-muted" : "");

    const breakdown = summaryBar.createEl("details", { cls: "zz-imp-step3-breakdown" });
    breakdown.createEl("summary", { text: "明细" });
    const breakdownBody = breakdown.createDiv({ cls: "zz-imp-step3-breakdown-body" });
    breakdownBody.createSpan({ text: `已导入跳过 ${summary.importedCount}` });
    breakdownBody.createSpan({ text: `已删除忽略 ${summary.ignoredCount}` });
    breakdownBody.createSpan({ text: `异常 / 非范围跳过 ${summary.skippedCount}` });

    const sections = buildPreviewBookSections(this.state.groups, this.state.classified);
    if (sections.length === 0) {
      shell.createDiv({ cls: "zz-imp-panel zz-imp-empty", text: "本次没有预计新增的摘抄；跳过 / 忽略 / 异常项可在下方查看。" });
    } else {
      for (const section of sections) this.renderStep4BookSection(shell, section);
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
      previewError: this.state.previewError,
      busy: this.state.busy
    });
    if (pending > 0) {
      const warn = status.createSpan({ cls: "zz-imp-warn-text" });
      this.icon(warn, "alert-triangle", "zz-icon zz-imp-inline-icon");
      warn.createSpan({ text: `还有 ${pending} 本书目待确认匹配，请返回上一步调整` });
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
      ready.appendText(`将新建 ${summary.newBooksCount} 本书籍、${summary.newCount} 条摘抄（跳过 ${skipTotal} 条）`);
      const ledgerWork = describeImportLedgerWork(gate);
      if (ledgerWork) ready.appendText(` · 同时写入账本：${ledgerWork}`);
    }
    const footerActions = footer.createDiv({ cls: "zz-imp-footer-actions" });
    this.button(footerActions, "上一步", {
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

  private renderStep4BookSection(
    shell: HTMLElement,
    section: {
      group: ImportBookGroup;
      bucket: "matched" | "new";
      label: string;
      items: ClassifiedImportItem[];
    }
  ): void {
    const bookSection = shell.createDiv({ cls: "zz-imp-step4-book" });
    const head = bookSection.createDiv({ cls: "zz-imp-step4-book-head" });
    const title = head.createDiv({ cls: "zz-imp-step4-book-title" });
    this.icon(title, "book-open");
    title.createSpan({ cls: "zz-imp-step4-book-name", text: `《${this.step4BookName(section.group)}》` });
    this.tagPill(head, section.label, section.bucket === "matched" ? "is-ok" : "is-info");
    const metaText = section.bucket === "matched"
      ? `来源：${section.group.sourceTitle || "—"} · 新增 ${section.items.length} 条`
      : `作者：${section.group.newBookDraft.author || "未提供"} · 新增 ${section.items.length} 条`;
    head.createSpan({ cls: "zz-imp-step4-book-meta", text: metaText });
    const list = bookSection.createDiv({ cls: "zz-imp-step4-item-list" });
    for (const entry of section.items) this.renderItemCard(list, entry);
  }

  private step4BookName(group: ImportBookGroup): string {
    if (group.action === "existing") return this.groupTargetName(group);
    if (group.action === "new") return group.newBookDraft.name.trim() || group.sourceTitle || "未命名书籍";
    return group.sourceTitle || "未命名书目";
  }

  private renderStep4DeferredSection(shell: HTMLElement, summary: ImportPreviewSummary): void {
    const expanded = this.state.deferredItemsExpanded;
    const deferredCount = summary.importedCount + summary.ignoredCount + summary.skippedCount;
    const section = shell.createDiv({ cls: "zz-imp-step3-section zz-imp-step3-items zz-imp-step4-deferred" });
    this.renderStep3SectionHead(section, {
      title: "跳过 / 忽略 / 异常项",
      count: deferredCount,
      unit: "条",
      format: "paren",
      trailing: expanded ? "收起明细" : "查看明细",
      collapsible: true,
      expanded,
      controlsId: "zz-imp-step4-deferred-body",
      onToggle: () => {
        this.state.deferredItemsExpanded = !this.state.deferredItemsExpanded;
        this.requestRender();
      }
    });
    if (!expanded) return;
    const body = section.createDiv({ cls: "zz-imp-step3-items-body", attr: { id: "zz-imp-step4-deferred-body" } });
    this.renderDeferredItemsBody(body, summary);
  }

  private renderDeferredItemsBody(parent: HTMLElement, summary: ImportPreviewSummary): void {
    const parseResult = this.state.parseResult;
    if (!parseResult) return;
    const activeFilter: Exclude<ItemFilter, "new"> = this.state.itemFilter === "new" ? "all" : this.state.itemFilter;
    const deferredTotal = summary.importedCount + summary.ignoredCount + summary.skippedCount;
    const filtersRow = parent.createDiv({ cls: "zz-imp-filter-pills" });
    const filters: { key: Exclude<ItemFilter, "new">; label: string; count: number }[] = [
      { key: "all", label: "全部跳过", count: deferredTotal },
      { key: "imported", label: "已导入跳过", count: summary.importedCount },
      { key: "ignored", label: "已删除忽略", count: summary.ignoredCount },
      { key: "skipped", label: "异常/非范围跳过", count: summary.skippedCount }
    ];
    for (const filter of filters) {
      const pill = filtersRow.createEl("button", {
        cls: `zz-imp-filter-pill${activeFilter === filter.key ? " is-active" : ""}`,
        attr: { type: "button" }
      });
      pill.createSpan({ text: filter.label });
      pill.createSpan({ cls: "zz-imp-pill-count", text: String(filter.count) });
      pill.addEventListener("click", () => {
        this.state.itemFilter = filter.key;
        this.requestRender();
      });
    }

    const deferredEntries = this.state.classified.filter((entry) => entry.bucket !== "new");
    const entries = activeFilter === "all"
      ? deferredEntries
      : deferredEntries.filter((entry) => entry.bucket === activeFilter);
    const records = activeFilter === "all" || activeFilter === "skipped"
      ? parseResult.skippedRecords
      : [];
    const list = parent.createDiv({ cls: "zz-imp-item-list" });
    if (entries.length === 0 && records.length === 0) {
      list.createDiv({ cls: "zz-imp-panel zz-imp-empty", text: "当前分类下暂无记录" });
      return;
    }
    for (const entry of entries) this.renderItemCard(list, entry);
    for (const record of records) this.renderSkippedRecordCard(list, record);
  }

  private appendBookSelectOptions(select: HTMLSelectElement, group: ImportBookGroup): void {
    const seen = new Set<string>();
    const addOption = (parent: HTMLElement, bookKey: string, name: string, authors: readonly string[]) => {
      if (!bookKey || seen.has(bookKey)) return;
      seen.add(bookKey);
      const option = parent.createEl("option", {
        text: `《${name}》${authors.length > 0 ? `（${authors.join(" / ")}）` : ""}`,
        attr: { value: `book:${bookKey}` }
      });
      if (group.action === "existing" && group.targetBookKey === bookKey) option.selected = true;
    };
    if (group.candidates.length > 0) {
      const groupEl = select.createEl("optgroup", {
        attr: { label: group.candidates.length > 1 ? "候选书目" : "匹配现有书" }
      });
      for (const candidate of group.candidates) {
        addOption(groupEl, candidate.bookKey, candidate.name, candidate.author);
      }
    }
    const others = this.booksCache.filter((book) => book.bookKey && !seen.has(book.bookKey));
    if (others.length > 0) {
      const groupEl = select.createEl("optgroup", {
        attr: { label: group.candidates.length > 0 ? "其他现有书籍" : "匹配现有书" }
      });
      for (const book of others) addOption(groupEl, book.bookKey, book.name, book.author);
    }
    if (group.action === "existing" && group.targetBookKey && !seen.has(group.targetBookKey)) {
      addOption(select, group.targetBookKey, this.groupTargetName(group), []);
    }
  }

  private bindGroupSelect(select: HTMLSelectElement, group: ImportBookGroup): void {
    select.addEventListener("change", () => {
      const value = select.value;
      if (value === "skip") {
        this.setGroupAction(group.sourceBookId, "skip");
        return;
      }
      if (value === "new") {
        this.setGroupAction(group.sourceBookId, "new");
        return;
      }
      if (value.startsWith("book:")) {
        const bookKey = value.slice(5);
        if (!bookKey) return;
        this.updateGroup(group.sourceBookId, (draft) => ({
          ...draft,
          action: "existing",
          targetBookKey: bookKey,
          conflictReason: undefined,
          authorHint: undefined
        }));
      }
    });
  }

  private groupItemCount(group: ImportBookGroup): number {
    return this.state.classified.filter((entry) => entry.group?.sourceBookId === group.sourceBookId).length;
  }

  private groupTargetName(group: ImportBookGroup): string {
    const candidate = group.candidates.find((entry) => entry.bookKey === group.targetBookKey);
    return candidate?.name ?? this.bookByKey(group.targetBookKey)?.name ?? group.targetBookKey;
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
      return updater(draft);
    });
    this.state.groups = groups;
    this.recomputePreview();
    this.requestRender();
  }

  private setGroupAction(sourceBookId: string, action: "existing" | "new" | "skip"): void {
    this.updateGroup(sourceBookId, (draft) => {
      if (action === "skip") {
        return { ...draft, action, targetBookKey: "", rememberSkip: draft.rememberSkip };
      }
      if (action === "new") {
        const name = draft.newBookDraft.name.trim() || (draft.isUnknownMeta ? "" : draft.sourceTitle);
        return {
          ...draft,
          action,
          newBookDraft: {
            ...draft.newBookDraft,
            name,
            author: draft.newBookDraft.author,
            status: draft.newBookDraft.status || this.host.plugin.settings.defaultStatus,
            source: draft.source === "apple" ? "APPLE" : "Kindle"
          }
        };
      }
      return { ...draft, action, targetBookKey: draft.targetBookKey };
    });
  }

  private targetBookLabel(group: ImportBookGroup | undefined): string {
    if (!group) return "未匹配书目";
    if (group.action === "existing") {
      const book = this.bookByKey(group.targetBookKey);
      const candidate = group.candidates.find((entry) => entry.bookKey === group.targetBookKey);
      const name = book?.name ?? candidate?.name;
      return name ? `《${name}》` : "请选择现有书籍";
    }
    if (group.action === "new") {
      const name = group.newBookDraft.name.trim() || group.sourceTitle;
      return name ? `《${name}》（将新建）` : "请填写新书书名";
    }
    if (group.action === "skip") return `${group.sourceTitle}（已跳过）`;
    return `${group.sourceTitle}（待确认）`;
  }

  private renderItemCard(parent: HTMLElement, entry: ClassifiedImportItem): void {
    const item = entry.item;
    const isMuted = entry.bucket !== "new";
    const card = parent.createDiv({ cls: `zz-imp-item-card${isMuted ? " is-muted-item" : ""}` });
    const top = card.createDiv({ cls: "zz-imp-item-top" });
    const book = top.createDiv({ cls: "zz-imp-item-book" });
    this.icon(book, "book-open", "zz-icon zz-imp-inline-icon");
    book.createSpan({ text: this.targetBookLabel(entry.group) });
    const statusTone = entry.bucket === "new" ? "is-ok" : entry.bucket === "ignored" ? "is-warn" : entry.bucket === "skipped" ? "is-danger" : "";
    this.tagPill(book, entry.label, statusTone);
    if (item.unstableId) this.tagPill(book, "不稳定 ID", "is-warn");

    const meta = top.createDiv({ cls: "zz-imp-item-meta" });
    if (item.page !== undefined) {
      meta.createSpan({ text: `第 ${item.page} 页` });
      meta.createSpan({ text: "·" });
    }
    const locationLabel = typeof item.extra.locationLabel === "string" ? item.extra.locationLabel : "";
    if (locationLabel) {
      meta.createSpan({ text: locationLabel });
      meta.createSpan({ text: "·" });
    }
    meta.createSpan({ text: item.createdText });

    card.createDiv({ cls: "zz-imp-quote", text: item.quote || "（无划线正文）" });
    if (item.insight) {
      const insight = card.createDiv({ cls: "zz-imp-insight" });
      insight.createEl("strong", { text: "感悟 / 关联笔记：" });
      insight.appendText(item.insight);
    }

    const foot = card.createDiv({ cls: "zz-imp-item-foot" });
    const badges = foot.createDiv({ cls: "zz-imp-item-badges" });
    for (const badge of this.itemBadges(item)) {
      badges.createSpan({ cls: "zz-mini-badge is-done", text: badge });
    }
    if (entry.bucket === "new") {
      const planned = this.state.plannedPaths[item.sourceId];
      const fileName = planned ? planned.split("/").pop() : `文章摘要_${item.filenameStamp}.md`;
      badges.createSpan({ cls: "zz-mini-badge", text: `文件名：${fileName}` });
    }
    if (entry.bucket === "ignored" && entry.ignored) {
      this.button(foot, "恢复本次导入", {
        icon: "rotate-ccw",
        cls: "zz-btn-sm",
        title: "取消忽略：下次导入时重新创建此卡片",
        onClick: () => void this.restoreIgnoredInline(entry.item.sourceId)
      });
    }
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
    } else {
      if (item.insight) badges.push("含 Apple 笔记");
      if (item.extra.representativeFallback === true) badges.push("已回退 representativeText");
      badges.push("页码/章节留空");
      if (item.unstableId) badges.push("UUID 缺失 · 回退本机 PK");
    }
    if (item.dateFallback) badges.push("来源时间缺失 · 回退导入日");
    return badges;
  }

  private renderSkippedRecordCard(parent: HTMLElement, record: ImportSkippedRecord): void {
    const card = parent.createDiv({ cls: "zz-imp-item-card is-muted-item" });
    const top = card.createDiv({ cls: "zz-imp-item-top" });
    const book = top.createDiv({ cls: "zz-imp-item-book" });
    this.icon(book, "book-open", "zz-icon zz-imp-inline-icon");
    book.createSpan({ text: record.bookTitle || "（非范围 / 异常条目）" });
    this.tagPill(book, record.label, "is-danger");
    const meta = top.createDiv({ cls: "zz-imp-item-meta" });
    meta.createSpan({ text: record.source === "apple" ? "Apple Books" : "Kindle" });
    if (record.count > 1) meta.createSpan({ text: `· ${record.count} 条` });
    if (record.sourceDate) meta.createSpan({ text: `· ${record.sourceDate}` });
    if (record.quotePreview) {
      card.createDiv({ cls: "zz-imp-quote", text: record.quotePreview });
    }
    const foot = card.createDiv({ cls: "zz-imp-item-foot" });
    foot.createSpan({ text: "异常 / 非范围跳过：不计入新建卡片" });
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
      total: gate.newItemCount,
      currentLabel: gate.action === "ledger-only" ? "正在写入账本确认结果…" : "准备写入 读书卡片/ …",
      recentLogs: []
    };
    this.lastProgressRenderAt = 0;
    this.requestRender();
    const groups = this.state.groups;
    void this.host.plugin.imports
      .executeImport({
        parseResult,
        groups,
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
        onClick: () => {
          this.state.step = 4;
          this.requestRender();
        }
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
    headText.createDiv({ cls: "zz-imp-progress-sub", text: progress.currentLabel || "准备写入 读书卡片/ …" });
    head.createDiv({ cls: "zz-imp-progress-count", text: `${progress.done} / ${progress.total}（${pct}%）` });
    const track = card.createDiv({ cls: "zz-imp-progress-track" });
    const fill = track.createDiv({ cls: "zz-imp-progress-fill" });
    fill.style.width = `${pct}%`;

    const logBox = card.createDiv({ cls: "zz-imp-progress-logs" });
    const logs = progress.recentLogs.length > 0
      ? progress.recentLogs
      : [{ ok: true, text: progress.currentLabel || "正在准备写入 读书卡片/ …" }];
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
    const parseResult = this.state.parseResult;
    if (!parseResult) {
      this.state.step = 1;
      this.requestRender();
      return;
    }
    this.state.busy = true;
    this.requestRender();
    try {
      const preview = await this.host.plugin.imports.prepareImport(parseResult);
      this.applyPreview(preview);
      this.state.step = 4;
      this.state.execState = "idle";
      this.state.execError = null;
    } catch (error) {
      this.state.previewError = error instanceof Error ? error.message : String(error);
      this.state.step = 4;
    } finally {
      this.state.busy = false;
      this.requestRender();
    }
  }

  private renderResult(shell: HTMLElement, result: ImportExecutionResult): void {
    const hasFail = result.failedItems.length > 0;
    const heroTitle = result.wasCancelled
      ? `已取消剩余导入 · 已新建 ${result.createdCount} 条摘抄`
      : hasFail
        ? `导入完成（${result.failedItems.length} 条写入失败可重试）`
        : result.createdCount === 0
          ? "已确认并写入账本 · 无新增摘抄"
          : `导入完成 · 新增 ${result.createdCount} 条摘抄${result.createdBooksCount > 0 ? `、${result.createdBooksCount} 本书籍` : ""}`;
    const hero = shell.createDiv({ cls: "zz-imp-result-hero" });
    const left = hero.createDiv({ cls: "zz-imp-result-hero-left" });
    const iconBox = left.createDiv({ cls: `zz-imp-result-icon${hasFail || result.wasCancelled ? " is-warn" : ""}` });
    setIcon(iconBox, hasFail || result.wasCancelled ? "alert-triangle" : "check-circle");
    const textCol = left.createDiv();
    textCol.createEl("h2", { text: heroTitle });
    const sub = textCol.createDiv({ cls: "zz-imp-result-sub" });
    sub.appendText(`来源：${result.source === "apple" ? "Apple Books 副本" : "Kindle My Clippings.txt"}（${result.fileName}）· 导入记录已写入插件目录 `);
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
        this.state.execState = "idle";
        this.state.lastResult = null;
        this.state.execError = null;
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
    perTitle.createSpan({ text: "分书目导入明细" });
    perHead.createSpan({ cls: "zz-imp-panel-sub", text: "点击「查看该书」可在拾墨内直达书籍详情" });
    const table = perPanel.createEl("table", { cls: "zz-imp-result-table" });
    const thead = table.createEl("thead");
    const headRow = thead.createEl("tr");
    for (const heading of ["书目", "新建卡片", "跳过与忽略原因", "操作"]) headRow.createEl("th", { text: heading });
    const tbody = table.createEl("tbody");
    for (const row of result.perBook) {
      const tr = tbody.createEl("tr");
      const bookCell = tr.createEl("td");
      const bookWrap = bookCell.createDiv({ cls: "zz-imp-result-book" });
      const name = row.isSkippedBook ? row.title : `《${row.title}》`;
      bookWrap.createEl("strong", { text: name });
      if (row.isNewBook) this.tagPill(bookWrap, "新建书籍", "is-ok");
      if (row.isSkippedBook) this.tagPill(bookWrap, "已跳过");
      const createdCell = tr.createEl("td");
      createdCell.createEl("strong", {
        text: `+${row.created}`,
        cls: row.created > 0 ? "zz-imp-created-count" : "zz-imp-created-zero"
      });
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
      { key: "apple", label: "Apple Books", count: ignored.filter((entry) => entry.source === "apple").length }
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
      this.tagPill(titleRow, record.source === "apple" ? "Apple Books" : "Kindle", record.source === "apple" ? "is-info" : "");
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
      for (const mapping of ledgerState.bookMappings) {
        const row = mappingPanel.createDiv({ cls: "zz-imp-tombstone-row" });
        const main = row.createDiv({ cls: "zz-imp-tombstone-main" });
        const titleRow = main.createDiv({ cls: "zz-imp-tombstone-title" });
        this.tagPill(titleRow, mapping.source === "apple" ? "Apple Books" : "Kindle", mapping.source === "apple" ? "is-info" : "");
        titleRow.createEl("strong", { text: mapping.sourceTitle || "（未命名来源书目）" });
        titleRow.createSpan({ cls: "zz-imp-mapping-arrow", text: "→" });
        const target = this.bookByKey(mapping.bookKey);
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
      const pill = this.tagPill(fileCell, run.source === "apple" ? "Apple Books" : "Kindle", run.source === "apple" ? "is-info" : "");
      pill.style.marginRight = "6px";
      fileCell.createSpan({ text: run.fileLabel });
      const stat = tr.createEl("td", { cls: "zz-imp-run-stats" });
      stat.appendText("新增 ");
      stat.createEl("strong", { text: String(run.createdCount) });
      stat.appendText(` 条${run.createdBooks > 0 ? `（新书 ${run.createdBooks}）` : ""} · 已导入跳过 ${run.skippedImported} · 忽略 ${run.skippedIgnored} · 异常跳过 ${run.skippedInvalid}`);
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
      ? `清除后，该条忽略记录将从插件目录 import-state.json 中移除。下次导入对应的 Kindle 或 Apple Books 副本时，系统会重新创建对应摘抄卡片。`
      : `清除后，这 ${records.length} 条忽略记录将从插件目录 import-state.json 中移除。下次导入对应的 Kindle 或 Apple Books 副本时，系统会重新创建对应摘抄卡片。`;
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

function isGroupPending(group: ImportBookGroup): boolean {
  if (group.action === "pending") return true;
  if (group.action === "existing" && !group.targetBookKey.trim()) return true;
  if (group.action === "new" && !group.newBookDraft.name.trim()) return true;
  return false;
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
