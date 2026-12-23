import { Modal, Notice, Setting } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import type { Book, ExcerptInput } from "../types";
import { formPanel, inlineInput, inlineSelect, pairRow, splitList } from "../utils/form";

/** 新建摘抄的表单：摘抄 + 元数据（思考卡片留待摘抄详情里再填）。 */
export class ExcerptFormModal extends Modal {
  private bookSelect: HTMLSelectElement = document.createElement("select");
  private quoteEl: HTMLTextAreaElement = document.createElement("textarea");
  private chapterEl: HTMLInputElement = document.createElement("input");
  private pageEl: HTMLInputElement = document.createElement("input");
  private insightEl: HTMLTextAreaElement = document.createElement("textarea");
  private tagsEl: HTMLInputElement = document.createElement("input");
  private moodEl: HTMLSelectElement = document.createElement("select");

  constructor(
    private plugin: ZhaiZhaiPlugin,
    private presetBook: Book | null = null
  ) {
    super(plugin.app);
    this.titleEl.setText("新建摘抄");
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass("zhaizhai-modal");
    contentEl.addClass("zz-capture-form");
    const books = this.plugin.books.listBooks();
    const panel = formPanel(contentEl);

    new Setting(panel)
      .setName("书籍")
      .addDropdown((dropdown) => {
        this.bookSelect = dropdown.selectEl;
        if (books.length === 0) {
          dropdown.addOption("", "（请先在侧边栏新建书籍）");
        } else {
          for (const book of books) {
            dropdown.addOption(book.bookKey, book.name);
          }
          const initial = this.presetBook?.bookKey ?? books[0].bookKey;
          dropdown.setValue(initial);
        }
      });

    new Setting(panel)
      .setName("摘抄内容")
      .addTextArea((text) => {
        this.quoteEl = text.inputEl;
        text.inputEl.rows = 4;
        text.inputEl.placeholder = "把书中最打动你的那句话摘抄到这里…";
      });

    new Setting(panel)
      .setName("个人感悟")
      .addTextArea((text) => {
        this.insightEl = text.inputEl;
        text.inputEl.rows = 2;
        text.inputEl.addClass("zz-textarea-compact");
        text.inputEl.placeholder = "可选，写下你的第一反应";
      });

    const placeRow = pairRow(panel);
    this.chapterEl = inlineInput(placeRow, "章节", "4");
    this.chapterEl.type = "number";
    this.chapterEl.min = "0";
    this.pageEl = inlineInput(placeRow, "页码", "23");
    this.pageEl.type = "number";
    this.pageEl.min = "0";

    const metaRow = pairRow(panel);
    this.tagsEl = inlineInput(metaRow, "标签", "ADHD, 育儿");
    this.moodEl = inlineSelect(metaRow, "心情");
    this.moodEl.createEl("option", { text: "（无）", attr: { value: "" } });
    for (const mood of this.plugin.settings.moods) {
      this.moodEl.createEl("option", { text: mood, attr: { value: mood } });
    }

    const actions = contentEl.createDiv({ cls: "zz-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = actions.createEl("button", { text: "保存摘抄" });
    save.addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    const book = this.plugin.books.getBookByKey(this.bookSelect.value);
    if (!book) {
      new Notice("请先新建书籍，再添加摘抄");
      return;
    }
    const quote = this.quoteEl.value.trim();
    if (!quote) {
      new Notice("摘抄内容不能为空");
      return;
    }
    const input: ExcerptInput = {
      book,
      quote,
      chapter: this.chapterEl.value,
      page: this.pageEl.value,
      insight: this.insightEl.value,
      tags: splitList(this.tagsEl.value),
      mood: this.moodEl.value
    };
    const file = await this.plugin.excerpts.createExcerpt(input);
    new Notice("摘抄已保存");
    const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit)
      ?? this.app.workspace.getLeaf(false);
    await leaf.openFile(file);
    this.plugin.refreshViews();
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
