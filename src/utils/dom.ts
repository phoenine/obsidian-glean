import { setIcon } from "obsidian";

/**
 * DOM 辅助：只负责结构与少量交互反馈，视觉样式全部由 styles.css 的
 * `.zz-*` 类承担（这样明暗主题与视觉调优都在一处维护）。
 */

export function section(parent: HTMLElement, className = ""): HTMLElement {
  return parent.createDiv({ cls: `zz-card ${className}`.trim() });
}

export function row(parent: HTMLElement, className = ""): HTMLElement {
  return parent.createDiv({ cls: `zz-row ${className}`.trim() });
}

export function iconSpan(parent: HTMLElement, icon: string): HTMLSpanElement {
  const span = parent.createSpan({ cls: "zz-icon" });
  setIcon(span, icon);
  return span;
}

export function text(parent: HTMLElement, content: string, className = ""): HTMLElement {
  return parent.createDiv({ text: content, cls: className });
}

export function cardHeader(
  parent: HTMLElement,
  icon: string,
  title: string,
  trailing?: (header: HTMLElement) => void
): HTMLElement {
  const header = row(parent, "zz-card-header");
  if (trailing) {
    const titleRow = row(header, "zz-card-header-title");
    iconSpan(titleRow, icon);
    text(titleRow, title, "zz-card-title");
    trailing(header);
  } else {
    iconSpan(header, icon);
    text(header, title, "zz-card-title");
  }
  return header;
}

export function iconButton(parent: HTMLElement, label: string, icon: string, onClick: (event: MouseEvent) => void): HTMLButtonElement {
  const button = parent.createEl("button", { cls: "zz-icon-btn", attr: { "aria-label": label, title: label } });
  setIcon(button, icon);
  attachPressFeedback(button);
  button.addEventListener("click", (event) => onClick(event));
  return button;
}

export function button(parent: HTMLElement, label: string, onClick: (event: MouseEvent) => void, primary = false): HTMLButtonElement {
  const el = parent.createEl("button", { text: label, cls: primary ? "zz-btn zz-btn-primary" : "zz-btn" });
  attachPressFeedback(el);
  el.addEventListener("click", (event) => onClick(event));
  return el;
}

/** 带前置 Lucide 图标的文字按钮（如「＋ 新建书籍」「推荐类比」）。 */
export function iconTextButton(
  parent: HTMLElement,
  label: string,
  icon: string,
  onClick: (event: MouseEvent) => void,
  options: { primary?: boolean; small?: boolean; className?: string } = {}
): HTMLButtonElement {
  const classes = ["zz-btn"];
  if (options.primary) classes.push("zz-btn-primary");
  if (options.small) classes.push("zz-btn-sm");
  if (options.className) classes.push(options.className);
  const el = parent.createEl("button", { cls: classes.join(" ") });
  const iconEl = el.createSpan({ cls: "zz-btn-icon" });
  setIcon(iconEl, icon);
  el.createSpan({ text: label, cls: "zz-btn-label" });
  attachPressFeedback(el);
  el.addEventListener("click", (event) => onClick(event));
  return el;
}

/** 带图标的行内按钮（存储路径徽标等）。 */
export function inlineIconSpan(parent: HTMLElement, icon: string, className = ""): HTMLSpanElement {
  const span = parent.createSpan({ cls: `zz-inline-icon ${className}`.trim() });
  setIcon(span, icon);
  return span;
}

export function applyActionLayout(el: HTMLElement): void {
  el.addClass("zz-actions");
}

export function setStyles<T extends HTMLElement>(el: T, styles: Partial<CSSStyleDeclaration>): T {
  Object.assign(el.style, styles);
  return el;
}

export function attachPressFeedback(button: HTMLButtonElement): void {
  button.addEventListener("pointerdown", () => {
    if (button.disabled) return;
    setStyles(button, {
      filter: "brightness(0.96)",
      transform: "scale(0.985)"
    });
  });
  const reset = () => {
    if (button.disabled) return;
    setStyles(button, {
      filter: "none",
      transform: "scale(1)"
    });
  };
  button.addEventListener("pointerup", reset);
  button.addEventListener("pointerleave", reset);
  button.addEventListener("click", () => {
    if (button.disabled) return;
    button.animate(
      [
        { transform: "scale(0.985)", filter: "brightness(0.96)" },
        { transform: "scale(1.01)", filter: "brightness(1.04)" },
        { transform: "scale(1)", filter: "brightness(1)" }
      ],
      { duration: 140, easing: "ease-out" }
    );
  });
}
