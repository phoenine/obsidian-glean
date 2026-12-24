import { Modal, setIcon } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import type { Book, Excerpt } from "../types";
import type { CoachReview } from "../utils/coach-review";
import type { ThinkingCard } from "../utils/thinking-card";
import { collectExcerptAttachments, excerptPlaceLabel, summarizeExcerptQuote } from "../utils/view-logic";

export interface DeleteExcerptModalOptions {
  excerpt: Excerpt;
  book: Book | null;
  thinking: ThinkingCard | null;
  review: CoachReview | null;
  /** 返回 true 表示删除成功并关闭弹窗；false 保留弹窗以便重试。 */
  onConfirm: () => Promise<boolean>;
}

/**
 * 摘抄卡片删除二次确认弹窗（列表卡、Master-Detail 详情头部与独立摘抄详情共用）。
 * 仅包含标题、书籍与位置/日期、摘抄摘要、已含关联内容提示与「取消 / 删除」按钮。
 */
export class DeleteExcerptModal extends Modal {
  private busy = false;
  private cancelBtn: HTMLButtonElement | null = null;

  constructor(
    private plugin: ZhaiZhaiPlugin,
    private options: DeleteExcerptModalOptions
  ) {
    super(plugin.app);
  }

  onOpen(): void {
    this.busy = false;
    const { modalEl, titleEl, contentEl } = this;
    modalEl.addClass("zhaizhai-modal", "zz-delete-modal");
    titleEl.empty();
    contentEl.empty();
    contentEl.addClass("zz-delete-modal-content");

    const titleWrap = titleEl.createDiv({ cls: "zz-modal-title-wrap" });
    const dangerIcon = titleWrap.createSpan({ cls: "zz-modal-danger-icon" });
    setIcon(dangerIcon, "trash");
    titleWrap.createSpan({ cls: "zz-modal-title", text: "确认删除这条摘抄？" });

    const { excerpt, book, thinking, review } = this.options;
    const summary = contentEl.createDiv({ cls: "zz-delete-summary-card" });
    const sourceRow = summary.createDiv({ cls: "zz-delete-source-row" });
    const bookLabel = formatBookLabel(book);
    const bookName = sourceRow.createDiv({ cls: "zz-delete-book-name", attr: { title: bookLabel } });
    const bookIcon = bookName.createSpan();
    setIcon(bookIcon, "book-open");
    bookName.createSpan({ text: bookLabel });

    const meta = [excerptPlaceLabel(excerpt), excerpt.created].filter(Boolean).join(" · ");
    if (meta) {
      sourceRow.createSpan({ cls: "zz-delete-meta-text", text: meta });
    }

    const quote = excerpt.quote ?? "";
    summary.createDiv({
      cls: "zz-delete-quote-preview",
      text: summarizeExcerptQuote(quote),
      attr: { title: quote }
    });

    const attached = collectExcerptAttachments(excerpt, thinking, review);
    if (attached.length > 0) {
      const attachedRow = summary.createDiv({ cls: "zz-delete-attached-row" });
      attachedRow.createSpan({ text: "同时包含：" });
      for (const item of attached) {
        attachedRow.createSpan({ cls: "zz-mini-badge", text: item });
      }
    }

    const foot = contentEl.createDiv({ cls: "zz-delete-modal-foot" });
    const cancel = foot.createEl("button", {
      cls: "zz-btn",
      text: "取消",
      attr: { type: "button" }
    });
    const confirm = foot.createEl("button", {
      cls: "zz-btn zz-btn-danger",
      attr: { type: "button" }
    });
    const confirmIcon = confirm.createSpan({ cls: "zz-btn-icon" });
    setIcon(confirmIcon, "trash");
    confirm.createSpan({ cls: "zz-btn-label", text: "删除" });

    cancel.addEventListener("click", () => this.close());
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
      const deleted = await this.options.onConfirm();
      if (deleted) {
        this.close();
        return;
      }
    } catch {
      // onConfirm 已在视图层给出失败提示，保留弹窗以便重试
    } finally {
      this.busy = false;
      if (button.isConnected) button.disabled = false;
    }
  }

  onClose(): void {
    this.cancelBtn = null;
    this.contentEl.empty();
    this.contentEl.removeClass("zz-delete-modal-content");
    this.modalEl.removeClass("zz-delete-modal");
  }
}

function formatBookLabel(book: Book | null): string {
  if (!book) return "未关联书籍";
  const name = book.name.trim();
  if (!name) return "未关联书籍";
  return name.startsWith("《") && name.endsWith("》") ? name : `《${name}》`;
}
