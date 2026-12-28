import { Modal, Notice, Setting } from "obsidian";
import type ZhaiZhaiPlugin from "../main";
import type { Book, BookInput } from "../types";
import { todaySlash } from "../utils/date";
import { formPanel, inlineInput, inlineSelect, pairRow, splitList } from "../utils/form";
import { t } from "../i18n";
import { statusOptions } from "../i18n/labels";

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
  private saving = false;
  private saveButton: HTMLButtonElement | null = null;

  constructor(
    private plugin: ZhaiZhaiPlugin,
    private existing: Book | null = null
  ) {
    super(plugin.app);
    this.titleEl.setText(existing ? t("bookForm.title.edit") : t("bookForm.title.new"));
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.addClass("zhaizhai-modal");
    contentEl.addClass("zz-capture-form");
    const existing = this.existing;
    const panel = formPanel(contentEl);

    new Setting(panel)
      .setName(t("bookForm.name"))
      .addText((text) => {
        this.nameEl = text.inputEl;
        text.setValue(existing?.name ?? "").setPlaceholder(
          existing ? t("bookForm.name.placeholderEdit") : t("bookForm.name.placeholderNew")
        );
      });

    new Setting(panel)
      .setName(t("bookForm.desc"))
      .addTextArea((text) => {
        this.descEl = text.inputEl;
        text.setValue(existing?.description ?? "");
        text.inputEl.rows = 3;
        text.inputEl.addClass("zz-textarea-compact");
        text.inputEl.placeholder = t("bookForm.desc.placeholder");
      });

    const authorRow = pairRow(panel);
    this.authorEl = inlineInput(authorRow, t("bookForm.author"), t("bookForm.author.placeholder"));
    this.authorEl.value = existing?.author.join(",") ?? "";
    this.categoryEl = inlineInput(authorRow, t("bookForm.category"), t("bookForm.category.placeholder"));
    this.categoryEl.value = existing?.category ?? "";

    const catalogRow = pairRow(panel);
    this.scoreEl = inlineInput(catalogRow, t("bookForm.score"), t("bookForm.score.placeholder"));
    this.scoreEl.type = "number";
    this.scoreEl.min = "0";
    this.scoreEl.max = "5";
    this.scoreEl.step = "0.1";
    this.scoreEl.value = existing?.score !== undefined ? String(existing.score) : "";
    this.statusEl = inlineSelect(catalogRow, t("bookForm.status"));
    for (const option of statusOptions()) {
      this.statusEl.createEl("option", { text: option.label, attr: { value: option.value } });
    }
    this.statusEl.value = existing?.status ?? this.plugin.settings.defaultStatus;

    const readingRow = pairRow(panel);
    this.sourceEl = inlineInput(readingRow, t("bookForm.source"), t("bookForm.source.placeholder"));
    this.sourceEl.value = existing?.source.join(",") ?? "";
    this.startEl = inlineInput(readingRow, t("bookForm.start"), t("bookForm.start.placeholder"));
    this.startEl.value = existing?.start ?? todaySlash();

    new Setting(panel)
      .setName(t("bookForm.cover"))
      .addText((text) => {
        this.coverEl = text.inputEl;
        text.setValue(existing?.cover ?? "").setPlaceholder("https://…");
      });

    if (existing) {
      const existingKey = existing.bookKey.trim();
      const keySetting = new Setting(panel).setName("book_key");
      if (existingKey) {
        keySetting
          .setDesc(t("bookForm.bookKey.descExisting"))
          .addText((text) => {
            text.setValue(existingKey).setDisabled(true);
          });
      } else {
        keySetting.setDesc(t("bookForm.bookKey.descMissing"));
      }
    }

    const actions = contentEl.createDiv({ cls: "zz-modal-actions" });
    const cancel = actions.createEl("button", { text: t("bookForm.cancel") });
    cancel.addEventListener("click", () => this.close());
    const save = actions.createEl("button", {
      text: existing ? t("bookForm.saveEdit") : t("bookForm.create")
    });
    this.saveButton = save;
    save.addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    if (this.saving) return;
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
      new Notice(t("bookForm.notice.nameRequired"));
      return;
    }

    this.saving = true;
    if (this.saveButton) this.saveButton.disabled = true;
    let updated: { bookKey: string; generated: boolean; file: import("obsidian").TFile } | null = null;
    let created: import("obsidian").TFile | null = null;
    try {
      if (this.existing) {
        updated = await this.plugin.books.updateBook(this.existing.file, input);
      } else {
        created = await this.plugin.books.createBook(input);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(t("bookForm.notice.saveFailed", { message }));
      return;
    } finally {
      this.saving = false;
      if (this.saveButton) this.saveButton.disabled = false;
    }
    if (updated) {
      new Notice(updated.generated ? t("bookForm.notice.updatedWithKey") : t("bookForm.notice.updated"));
      this.close();
      await this.openBookAfterSave({ key: updated.bookKey, path: updated.file.path });
      return;
    }
    if (created) {
      new Notice(t("bookForm.notice.created"));
      this.close();
      await this.openBookAfterSave({ path: created.path });
    }
  }

  private async openBookAfterSave(target: { key?: string; path: string }): Promise<void> {
    try {
      await this.plugin.showBookInWorkspace(target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(t("bookForm.notice.openFailed", { message }));
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
