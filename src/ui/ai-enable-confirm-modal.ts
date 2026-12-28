import { App, Modal, setIcon } from "obsidian";

export interface AiEnableConfirmModalOptions {
  /** 将要启用的服务商白话名称（如「OpenAI 兼容」「Ollama（本地）」）。 */
  runtimeLabel: string;
  /** 用户点击「同意并启用」后执行（保存 runtime 与联动 UI）。 */
  onConfirm: () => void | Promise<void>;
  /** 取消 / Esc / 关闭弹窗时执行（保持关闭、恢复下拉显示，不产生持久化改动）。 */
  onCancel: () => void;
}

/**
 * 启用 AI 服务商前的隐私确认弹窗：
 * - 说明点击 AI 点评 / 推荐类比会把摘抄原文与思考内容发送到所配置的 API 地址；
 * - 说明 API Key 明文保存在本地 data.json；
 * - 取消 / Esc / 关闭均视为取消，不修改任何设置。
 */
export class AiEnableConfirmModal extends Modal {
  private settled = false;
  private cancelBtn: HTMLButtonElement | null = null;
  private cancelHandler: (() => void) | null = null;
  private confirmHandler: (() => void) | null = null;
  private confirmBtn: HTMLButtonElement | null = null;

  private readonly handleKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || this.settled) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    this.close();
  };

  constructor(
    app: App,
    private options: AiEnableConfirmModalOptions
  ) {
    super(app);
  }

  onOpen(): void {
    this.settled = false;
    const { modalEl, titleEl, contentEl } = this;
    modalEl.addClass("zhaizhai-modal", "zz-delete-modal", "zz-ai-enable-modal");
    titleEl.empty();
    contentEl.empty();
    contentEl.addClass("zz-delete-modal-content");

    const titleWrap = titleEl.createDiv({ cls: "zz-modal-title-wrap" });
    const iconEl = titleWrap.createSpan({ cls: "zz-ai-enable-icon", attr: { "aria-hidden": "true" } });
    setIcon(iconEl, "shield-alert");
    titleWrap.createSpan({ cls: "zz-modal-title", text: "启用 AI 服务商？" });

    contentEl.createEl("p", {
      cls: "zz-ai-enable-intro",
      text: `即将启用「${this.options.runtimeLabel}」。启用前请确认了解以下事项：`
    });

    const points = contentEl.createEl("ul", {
      cls: "zz-ai-enable-points",
      attr: { "aria-label": "启用前隐私说明" }
    });
    const items = [
      "启用后，点击「AI 点评」或「推荐类比」时，会把摘抄原文、思考卡内容等发送到你填写的 API 地址（可能是第三方服务，也可能是本地服务）；不使用 AI 时不会发送任何数据。",
      "API Key 仅保存在本地插件配置 data.json，未加密；请勿在共享设备保存敏感 Key。",
      "可以随时在设置中切回「关闭」。"
    ];
    for (const item of items) {
      points.createEl("li", { text: item });
    }

    const foot = contentEl.createDiv({ cls: "zz-delete-modal-foot" });
    const cancel = foot.createEl("button", {
      cls: "zz-btn zz-ai-enable-cancel",
      text: "取消",
      attr: { type: "button" }
    });
    const confirm = foot.createEl("button", {
      cls: "zz-btn zz-btn-primary zz-ai-enable-confirm",
      text: "同意并启用",
      attr: { type: "button" }
    });

    this.cancelHandler = () => {
      if (!this.settled) this.close();
    };
    this.confirmHandler = () => {
      if (this.settled) return;
      this.settled = true;
      const result = this.options.onConfirm();
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => undefined);
      }
      this.close();
    };
    cancel.addEventListener("click", this.cancelHandler);
    confirm.addEventListener("click", this.confirmHandler);
    modalEl.addEventListener("keydown", this.handleKeydown);

    this.cancelBtn = cancel;
    this.confirmBtn = confirm;
    setTimeout(() => {
      if (this.cancelBtn?.isConnected) this.cancelBtn.focus();
    }, 0);
  }

  onClose(): void {
    if (this.cancelBtn && this.cancelHandler) {
      this.cancelBtn.removeEventListener("click", this.cancelHandler);
    }
    if (this.confirmBtn && this.confirmHandler) {
      this.confirmBtn.removeEventListener("click", this.confirmHandler);
    }
    this.modalEl.removeEventListener("keydown", this.handleKeydown);
    this.cancelBtn = null;
    this.confirmBtn = null;
    this.cancelHandler = null;
    this.confirmHandler = null;
    this.contentEl.empty();
    this.contentEl.removeClass("zz-delete-modal-content");
    this.modalEl.removeClass("zhaizhai-modal", "zz-delete-modal", "zz-ai-enable-modal");
    if (!this.settled) {
      this.settled = true;
      this.options.onCancel();
    }
  }
}
