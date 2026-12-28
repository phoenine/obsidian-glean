import { App, Modal, Notice, setIcon } from "obsidian";
import type { CardMigrationPlan } from "../services/book-card-migration-service";
import { t } from "../i18n";

export interface BookCardMigrationModalOptions {
  plan: CardMigrationPlan;
  /** 用户点击确认后执行（写入仅在此回调内发生）；完成或失败后弹窗关闭。 */
  onConfirm: () => Promise<void>;
}

/**
 * 旧版摘抄卡片墙转换确认弹窗：
 * - 展示可转换文件数、文件名列表（多时滚动）、跳过数量说明与不可撤销提示；
 * - 确认前不写入任何文件；取消 / Esc 直接关闭；
 * - keydown 与按钮监听在 onClose 中显式移除，避免残留监听。
 */
export class BookCardMigrationModal extends Modal {
  private busy = false;
  private cancelBtn: HTMLButtonElement | null = null;
  private confirmBtn: HTMLButtonElement | null = null;
  private cancelHandler: (() => void) | null = null;
  private confirmHandler: (() => void) | null = null;

  private readonly handleKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || this.busy) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    this.close();
  };

  constructor(
    app: App,
    private options: BookCardMigrationModalOptions
  ) {
    super(app);
  }

  onOpen(): void {
    this.busy = false;
    const { modalEl, titleEl, contentEl } = this;
    const { plan } = this.options;
    const count = plan.convertible.length;

    modalEl.addClass("zhaizhai-modal", "zz-card-migration-modal");
    titleEl.empty();
    contentEl.empty();
    contentEl.addClass("zz-card-migration-content");

    const titleWrap = titleEl.createDiv({ cls: "zz-modal-title-wrap" });
    const iconEl = titleWrap.createSpan({ cls: "zz-card-migration-icon", attr: { "aria-hidden": "true" } });
    setIcon(iconEl, "shuffle");
    titleWrap.createSpan({ cls: "zz-modal-title", text: t("migration.title") });

    const intro = contentEl.createDiv({ cls: "zz-card-migration-intro" });
    intro.createEl("p", {
      cls: "zz-card-migration-summary",
      text: t("migration.summary", { count })
    });
    intro.createEl("p", {
      cls: "zz-card-migration-warning",
      text: t("migration.warning")
    });

    const skipParts = [
      t("migration.skipAlready", { count: plan.alreadyConverted }),
      t("migration.skipCustom", { count: plan.customDataviewjs }),
      t("migration.skipNone", { count: plan.noLegacyBlock })
    ];
    if (plan.readErrors.length > 0) {
      skipParts.push(t("migration.skipReadError", { count: plan.readErrors.length }));
    }
    const skipEl = contentEl.createDiv({ cls: "zz-card-migration-skip" });
    skipEl.createSpan({ cls: "zz-card-migration-skip-label", text: t("migration.skippedLabel") });
    skipEl.createSpan({ text: skipParts.join(" · ") });

    contentEl.createDiv({
      cls: "zz-card-migration-list-title",
      text: t("migration.listTitle", { count })
    });
    const listEl = contentEl.createDiv({
      cls: "zz-card-migration-list",
      attr: { role: "list", "aria-label": t("migration.listAria") }
    });
    for (const target of plan.convertible) {
      const row = listEl.createDiv({
        cls: "zz-card-migration-file",
        attr: { role: "listitem", title: target.path }
      });
      row.createSpan({ cls: "zz-card-migration-file-name", text: target.name || target.basename || target.path });
    }

    const footEl = contentEl.createDiv({ cls: "zz-card-migration-foot" });
    const cancelBtn = footEl.createEl("button", {
      cls: "zz-btn zz-card-migration-cancel",
      text: t("migration.cancel"),
      attr: { type: "button" }
    });
    const confirmBtn = footEl.createEl("button", {
      cls: "zz-btn zz-btn-primary zz-card-migration-confirm",
      text: t("migration.confirm", { count }),
      attr: { type: "button" }
    });

    this.cancelHandler = () => {
      if (!this.busy) this.close();
    };
    this.confirmHandler = () => {
      void this.confirm();
    };
    cancelBtn.addEventListener("click", this.cancelHandler);
    confirmBtn.addEventListener("click", this.confirmHandler);
    modalEl.addEventListener("keydown", this.handleKeydown);

    this.cancelBtn = cancelBtn;
    this.confirmBtn = confirmBtn;
  }

  private async confirm(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    if (this.cancelBtn) this.cancelBtn.disabled = true;
    if (this.confirmBtn) this.confirmBtn.disabled = true;
    try {
      await this.options.onConfirm();
    } catch (error) {
      console.error("拾墨旧版卡片墙转换失败", error);
      new Notice(t("migration.failed", { message: error instanceof Error ? error.message : String(error) }));
    } finally {
      this.busy = false;
      this.close();
    }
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
    this.busy = false;
    this.contentEl.empty();
    this.contentEl.removeClass("zz-card-migration-content");
    this.modalEl.removeClass("zhaizhai-modal", "zz-card-migration-modal");
  }
}
