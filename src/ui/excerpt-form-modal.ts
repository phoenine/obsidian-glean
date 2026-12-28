import { Modal, Notice, Setting } from "obsidian";
import type { TFile } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import type { Book, ExcerptInput } from "../types";
import { formPanel, inlineInput, inlineSelect, pairRow } from "../utils/form";
import { matchKeyForBook } from "../utils/book-key";
import {
  collectExcerptEditMoodOptions,
  validateExcerptEditDraft,
  type ExcerptEditField
} from "../utils/excerpt-edit";
import type { ExcerptReturnTo } from "../utils/view-logic";

export interface ExcerptFormModalPreset {
  /** 从心情聚合钻取新建时预填当前浏览的心情。 */
  mood?: string;
  /** 从标签聚合钻取新建时预填当前浏览的标签。 */
  tags?: string[];
  /** 保存后打开摘抄详情时的返回目标（聚合内新建返回聚合钻取态）。 */
  returnTo?: ExcerptReturnTo;
}

/** 新建摘抄的表单：摘抄 + 元数据（思考卡片留待摘抄详情里再填）。 */
export class ExcerptFormModal extends Modal {
  private bookSelect: HTMLSelectElement = document.createElement("select");
  private quoteEl: HTMLTextAreaElement = document.createElement("textarea");
  private chapterEl: HTMLInputElement = document.createElement("input");
  private pageEl: HTMLInputElement = document.createElement("input");
  private insightEl: HTMLTextAreaElement = document.createElement("textarea");
  private tagsEl: HTMLInputElement = document.createElement("input");
  private moodEl: HTMLSelectElement = document.createElement("select");
  private booksByOption = new Map<string, Book>();
  private saving = false;
  private saveButton: HTMLButtonElement | null = null;

  constructor(
    private plugin: ZhaiZhaiPlugin,
    private presetBook: Book | null = null,
    private preset: ExcerptFormModalPreset = {}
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
    this.booksByOption = new Map<string, Book>();
    for (const book of books) {
      const optionKey = matchKeyForBook(book);
      if (!this.booksByOption.has(optionKey)) this.booksByOption.set(optionKey, book);
    }
    const panel = formPanel(contentEl);

    new Setting(panel)
      .setName("书籍")
      .addDropdown((dropdown) => {
        this.bookSelect = dropdown.selectEl;
        if (books.length === 0) {
          dropdown.addOption("", "（请先在拾墨书架新建书籍）");
        } else {
          for (const book of books) {
            dropdown.addOption(matchKeyForBook(book), book.name);
          }
          const initial = this.presetBook ? matchKeyForBook(this.presetBook) : matchKeyForBook(books[0]);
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
    this.chapterEl.type = "text";
    this.chapterEl.inputMode = "numeric";
    this.chapterEl.pattern = "[0-9]*";
    this.pageEl = inlineInput(placeRow, "页码", "23");
    this.pageEl.type = "text";
    this.pageEl.inputMode = "numeric";
    this.pageEl.pattern = "[0-9]*";

    const metaRow = pairRow(panel);
    this.tagsEl = inlineInput(metaRow, "标签", "ADHD, 育儿");
    this.tagsEl.value = (this.preset.tags ?? []).join(", ");
    this.moodEl = inlineSelect(metaRow, "心情");
    this.moodEl.createEl("option", { text: "（无）", attr: { value: "" } });
    const presetMood = (this.preset.mood ?? "").trim();
    const moodOptions = collectExcerptEditMoodOptions(
      this.plugin.settings.moods,
      this.plugin.excerpts.listExcerpts(),
      presetMood
    );
    for (const mood of moodOptions) {
      this.moodEl.createEl("option", { text: mood, attr: { value: mood } });
    }
    this.moodEl.value = presetMood;
    if (this.moodEl.value !== presetMood) this.moodEl.value = "";

    const actions = contentEl.createDiv({ cls: "zz-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = actions.createEl("button", { text: "保存摘抄" });
    this.saveButton = save;
    save.addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    const book = this.booksByOption.get(this.bookSelect.value) ?? null;
    if (!book) {
      new Notice("请先新建书籍，再添加摘抄");
      return;
    }
    const validation = validateExcerptEditDraft({
      quote: this.quoteEl.value,
      insight: this.insightEl.value,
      chapter: this.chapterEl.value,
      page: this.pageEl.value,
      tags: this.tagsEl.value,
      mood: this.moodEl.value
    });
    if (!validation.ok) {
      new Notice(validation.message);
      this.focusField(validation.field);
      return;
    }
    const parsed = validation.value;
    const input: ExcerptInput = {
      book,
      quote: parsed.quote,
      chapter: parsed.chapter === undefined ? "" : String(parsed.chapter),
      page: parsed.page === undefined ? "" : String(parsed.page),
      insight: parsed.insight,
      tags: parsed.tags,
      mood: parsed.mood
    };
    this.saving = true;
    if (this.saveButton) this.saveButton.disabled = true;
    let file: TFile | null = null;
    try {
      file = await this.plugin.excerpts.createExcerpt(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`保存摘抄失败：${message}。表单内容已保留，请检查后重试。`);
      return;
    } finally {
      this.saving = false;
      if (this.saveButton) this.saveButton.disabled = false;
    }
    if (!file) return;
    const savedKey = this.plugin.excerpts.getExcerptByFile(file)?.bookKey ?? book.bookKey;
    new Notice("摘抄已保存");
    this.close();
    try {
      await this.plugin.showExcerptInWorkspace(file.path, {
        returnTo: this.preset.returnTo ?? "book-detail",
        bookKey: savedKey
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`摘抄已保存，但打开摘抄详情失败：${message}`);
    }
  }

  private focusField(field: ExcerptEditField): void {
    const el = field === "quote" ? this.quoteEl : field === "chapter" ? this.chapterEl : this.pageEl;
    el.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
