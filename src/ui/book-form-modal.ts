import { Modal, Notice, Setting } from "obsidian";
import { BOOK_STATUS_OPTIONS } from "../constants";
import type ZhaiZhaiPlugin from "../main";
import type { Book, BookInput } from "../types";
import { todaySlash } from "../utils/date";
import { formPanel, inlineInput, inlineSelect, pairRow, splitList } from "../utils/form";

/** 新建 / 编辑书籍的表单。 */
export class BookFormModal extends Modal {
  private nameEl: HTMLInputElement = document.createElement("input");
  private authorEl: HTMLInputElement = document.createElement("input");
  private descEl: HTMLTextAreaElement = document.createElement("textarea");
  private scoreEl: HTMLInputElement = document.createElement("input");
  private categoryEl: HTMLInputElement = document.createElement("input");
  private sourceEl: HTMLInputElement = document.createElement("input");
  private statusEl: HTMLSelectElement = document.createElement("select");
  private startEl: HTMLInputElement = document.createElement("input");
  private coverEl: HTMLInputElement = document.createElement("input");

  constructor(
    private plugin: ZhaiZhaiPlugin,
    private existing: Book | null = null
  ) {
    super(plugin.app);
    this.titleEl.setText(existing ? "编辑书籍" : "新建书籍");
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass("zhaizhai-modal");
    contentEl.addClass("zz-capture-form");
    const existing = this.existing;
    const panel = formPanel(contentEl);

    new Setting(panel)
      .setName("书名")
      .addText((text) => {
        this.nameEl = text.inputEl;
        text.setValue(existing?.name ?? "").setPlaceholder(existing ? "修改书名不会重命名笔记文件" : "如：认知觉醒");
      });

    new Setting(panel)
      .setName("简介")
      .addTextArea((text) => {
        this.descEl = text.inputEl;
        text.setValue(existing?.description ?? "");
        text.inputEl.rows = 3;
        text.inputEl.addClass("zz-textarea-compact");
        text.inputEl.placeholder = "一句话介绍这本书";
      });

    const authorRow = pairRow(panel);
    this.authorEl = inlineInput(authorRow, "作者", "多位作者用逗号分隔");
    this.authorEl.value = existing?.author.join(",") ?? "";
    this.categoryEl = inlineInput(authorRow, "分类", "如：自我管理");
    this.categoryEl.value = existing?.category ?? "";

    const catalogRow = pairRow(panel);
    this.scoreEl = inlineInput(catalogRow, "评分", "0–5");
    this.scoreEl.type = "number";
    this.scoreEl.min = "0";
    this.scoreEl.max = "5";
    this.scoreEl.step = "0.1";
    this.scoreEl.value = existing?.score !== undefined ? String(existing.score) : "";
    this.statusEl = inlineSelect(catalogRow, "状态");
    for (const option of BOOK_STATUS_OPTIONS) {
      this.statusEl.createEl("option", { text: option, attr: { value: option } });
    }
    this.statusEl.value = existing?.status ?? this.plugin.settings.defaultStatus;

    const readingRow = pairRow(panel);
    this.sourceEl = inlineInput(readingRow, "来源", "如：Kindle");
    this.sourceEl.value = existing?.source.join(",") ?? "";
    this.startEl = inlineInput(readingRow, "开始", "YYYY/MM/DD");
    this.startEl.value = existing?.start ?? todaySlash();

    new Setting(panel)
      .setName("封面")
      .addText((text) => {
        this.coverEl = text.inputEl;
        text.setValue(existing?.cover ?? "").setPlaceholder("https://…");
      });

    const actions = contentEl.createDiv({ cls: "zz-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = actions.createEl("button", { text: existing ? "保存修改" : "创建书籍" });
    save.addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    const input: BookInput = {
      name: this.nameEl.value,
      author: splitList(this.authorEl.value),
      description: this.descEl.value,
      score: this.scoreEl.value,
      category: this.categoryEl.value,
      source: splitList(this.sourceEl.value),
      status: this.statusEl.value,
      start: this.startEl.value,
      cover: this.coverEl.value,
      bookKey: this.existing?.bookKey ?? ""
    };
    if (!input.name.trim()) {
      new Notice("请输入书名");
      return;
    }

    if (this.existing) {
      await this.plugin.books.updateBook(this.existing.file, input);
      new Notice("书籍已更新");
    } else {
      const file = await this.plugin.books.createBook(input);
      if (!file) return;
      new Notice("书籍已创建");
      const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit)
        ?? this.app.workspace.getLeaf(false);
      await leaf.openFile(file);
    }
    this.plugin.refreshViews();
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
