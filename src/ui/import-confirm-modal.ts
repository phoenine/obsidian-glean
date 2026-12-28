import { App, Modal, setIcon } from "obsidian";
import { t } from "../i18n";

export interface ImportConfirmModalOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
}

/** 导入账本「清除忽略记录」等操作的二次确认弹窗（复用既有删改确认弹窗视觉语言）。 */
export class ImportConfirmModal extends Modal {
  private busy = false;
  private cancelBtn: HTMLButtonElement | null = null;

  constructor(
    app: App,
    private options: ImportConfirmModalOptions
  ) {
    super(app);
  }

  onOpen(): void {
    this.busy = false;
    const { modalEl, titleEl, contentEl } = this;
    modalEl.addClass("zhaizhai-modal", "zz-delete-modal");
    titleEl.empty();
    contentEl.empty();
    contentEl.addClass("zz-delete-modal-content");

    const titleWrap = titleEl.createDiv({ cls: "zz-modal-title-wrap" });
    const iconSpan = titleWrap.createSpan({ cls: "zz-modal-danger-icon" });
    setIcon(iconSpan, "rotate-ccw");
    titleWrap.createSpan({ cls: "zz-modal-title", text: this.options.title });

    const notice = contentEl.createDiv({ cls: "zz-imp-notice-bar is-warn" });
    const noticeIcon = notice.createSpan({ cls: "zz-imp-notice-icon" });
    setIcon(noticeIcon, "alert-triangle");
    notice.createDiv({ text: this.options.message });

    const foot = contentEl.createDiv({ cls: "zz-delete-modal-foot" });
    const cancel = foot.createEl("button", {
      cls: "zz-btn",
      text: t("importConfirm.cancel"),
      attr: { type: "button" }
    });
    const confirm = foot.createEl("button", {
      cls: "zz-btn zz-btn-danger",
      attr: { type: "button" }
    });
    const confirmIcon = confirm.createSpan({ cls: "zz-btn-icon" });
    setIcon(confirmIcon, "trash");
    confirm.createSpan({
      cls: "zz-btn-label",
      text: this.options.confirmLabel ?? t("importConfirm.confirm")
    });

    cancel.addEventListener("click", () => {
      if (!this.busy) this.close();
    });
    confirm.addEventListener("click", () => void this.confirm(confirm));
    modalEl.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.busy) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    });
    this.cancelBtn = cancel;
    window.setTimeout(() => {
      if (this.cancelBtn?.isConnected) this.cancelBtn.focus();
    }, 0);
  }

  private async confirm(button: HTMLButtonElement): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    button.disabled = true;
    try {
      await this.options.onConfirm();
      this.close();
    } catch {
      // 调用方负责给出可读错误提示；失败时保留弹窗以便重试
    } finally {
      this.busy = false;
      if (button.isConnected) button.disabled = false;
    }
  }

  onClose(): void {
    this.cancelBtn = null;
    this.contentEl.empty();
    this.contentEl.removeClass("zz-delete-modal-content");
    this.modalEl.removeClass("zhaizhai-modal", "zz-delete-modal");
  }
}
