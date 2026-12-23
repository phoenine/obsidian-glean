/** 表单共用：卡片容器、逗号分隔列表、两列短字段。 */

export function splitList(value: string): string[] {
  return value.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
}

export function formPanel(parent: HTMLElement): HTMLElement {
  return parent.createDiv({ cls: "zz-form-section" });
}

export function pairRow(parent: HTMLElement): HTMLElement {
  return parent.createDiv({ cls: "zz-form-pair" });
}

export function inlineInput(parent: HTMLElement, label: string, placeholder: string): HTMLInputElement {
  const wrap = parent.createDiv({ cls: "zz-form-inline" });
  wrap.createEl("span", { text: label, cls: "zz-form-inline-label" });
  const input = wrap.createEl("input");
  input.placeholder = placeholder;
  return input;
}

export function inlineSelect(parent: HTMLElement, label: string): HTMLSelectElement {
  const wrap = parent.createDiv({ cls: "zz-form-inline" });
  wrap.createEl("span", { text: label, cls: "zz-form-inline-label" });
  return wrap.createEl("select");
}
