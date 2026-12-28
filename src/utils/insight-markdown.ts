/**
 * 摘抄个人感悟 / 批注（insight）的轻量安全渲染（纯 DOM API，绝不使用 innerHTML）：
 * - 详情页（renderInsightRich）：完整渲染多行段落、加粗、斜体、粗斜体、删除线、行内代码、
 *   小标题（#..######）、引用块（>）、有序/无序列表、分隔线（---）与来源标记（[来自 ...]）
 * - 列表卡片（renderInsightCompact）：在单块容器内保留加粗/斜体/代码/删除线等行内格式，
 *   同时兼容 CSS `-webkit-line-clamp: 3` 保持卡片高度整洁
 */
import { t } from "../i18n";

/** 纯文本预览（剥离 Markdown 修饰符号，用于测试/无 DOM 摘要场景）。 */
export function formatInsightPreviewText(source: string): string {
  return source
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^-{3,}$/.test(line))
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s?/, "")
        .replace(/^[-+*]\s+/, "• ")
        .replace(/^([0-9]{1,4})[.)]\s+/, "$1. ")
        .replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/~~([^~\n]+)~~/g, "$1")
        .replace(/\*([^*\n]+)\*/g, "$1")
        .replace(/`([^`\n]+)`/g, "$1")
    )
    .join("\n");
}

function appendInline(parent: HTMLElement, text: string): void {
  // 匹配顺序：转义符 > 行内代码 > 粗斜体 > 加粗(** / __) > 删除线 > 斜体(* / 非单词内 _)
  const tokenPattern = /\\([\\`*_~])|`([^`\n]+)`|\*\*\*([^\n]+?)\*\*\*|\*\*([^\n]+?)\*\*|__([^\n]+?)__|~~([^\n]+?)~~|\*([^*\n]+?)\*|(?<![\p{L}\p{N}])_([^_\n]+?)_(?![\p{L}\p{N}])/gu;
  let offset = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const start = match.index ?? 0;
    if (start > offset) {
      parent.appendChild(document.createTextNode(text.slice(offset, start)));
    }
    if (match[1]) {
      parent.appendChild(document.createTextNode(match[1]));
    } else if (match[2] !== undefined) {
      parent.createEl("code", { text: match[2], cls: "zz-insight-code" });
    } else if (match[3] !== undefined) {
      const strong = parent.createEl("strong");
      strong.createEl("em", { text: match[3] });
    } else if (match[4] !== undefined || match[5] !== undefined) {
      const strong = parent.createEl("strong");
      appendInline(strong, match[4] ?? match[5] ?? "");
    } else if (match[6] !== undefined) {
      const del = parent.createEl("del");
      appendInline(del, match[6]);
    } else if (match[7] !== undefined || match[8] !== undefined) {
      const em = parent.createEl("em");
      appendInline(em, match[7] ?? match[8] ?? "");
    }
    offset = start + match[0].length;
  }
  if (offset < text.length) {
    parent.appendChild(document.createTextNode(text.slice(offset)));
  }
}

/**
 * 列表卡片紧凑渲染：保留加粗/斜体/代码/删除线等行内格式，
 * 并渲染在单个块级元素内，确保 CSS `-webkit-line-clamp` 正常生效。
 */
export function renderInsightCompact(
  parent: HTMLElement,
  source: string,
  options: { prefix?: string; prefixClass?: string; cls?: string } = {}
): HTMLElement {
  const wrapper = parent.createDiv({ cls: options.cls ?? "zz-insight-line zz-insight-clamp" });
  const lines = source
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^-{3,}$/.test(line));
  if (lines.length === 0) return wrapper;

  if (options.prefix) {
    wrapper.createSpan({ text: options.prefix, cls: options.prefixClass ?? "zz-insight-prefix" });
  }
  lines.forEach((rawLine, index) => {
    if (index > 0) wrapper.createEl("br");
    const heading = /^#{1,6}\s+(.*)$/.exec(rawLine);
    if (heading) {
      const strong = wrapper.createEl("strong");
      appendInline(strong, heading[1]);
      return;
    }
    const cleaned = rawLine
      .replace(/^>\s?/, "")
      .replace(/^[-+*]\s+/, "• ")
      .replace(/^([0-9]{1,4})[.)]\s+/, "$1. ");
    appendInline(wrapper, cleaned);
  });
  return wrapper;
}

/**
 * 详情页与合并预览的完整渲染：
 * - 单行普通文本与前缀同行展示（避免 flex-column 拆行）；
 * - 多行/带块级语法时可展示顶部轻量标头（如「✦ 感悟与批注」），下方自然排版。
 */
export function renderInsightRich(
  parent: HTMLElement,
  source: string,
  options: { prefix?: string; multiLineHeading?: string; cls?: string } = {}
): HTMLElement {
  const wrapper = parent.createDiv({ cls: options.cls ?? "zz-insight-line zz-insight-rich" });
  const normalized = source.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return wrapper;

  const lines = normalized.split("\n");
  const firstTrimmed = lines[0].trim();
  const isSingleSimpleLine = lines.length === 1
    && !/^#{1,6}\s+/.test(firstTrimmed)
    && !/^>\s?/.test(firstTrimmed)
    && !/^[-+*]\s+/.test(firstTrimmed)
    && !/^[0-9]{1,4}[.)]\s+/.test(firstTrimmed)
    && !/^-{3,}$/.test(firstTrimmed)
    && !/^\[来自\s+[^\]]+\]$/.test(firstTrimmed);

  if (isSingleSimpleLine) {
    const para = wrapper.createDiv({ cls: "zz-insight-para" });
    if (options.prefix) para.createSpan({ text: options.prefix, cls: "zz-insight-prefix" });
    appendInline(para, lines[0]);
    return wrapper;
  }

  let firstBlock = true;
  if (options.prefix && options.multiLineHeading) {
    const heading = wrapper.createDiv({ cls: "zz-insight-heading" });
    heading.createSpan({ text: options.prefix, cls: "zz-insight-prefix" });
    heading.createSpan({ text: options.multiLineHeading });
    firstBlock = false;
  }

  let paragraph: HTMLElement | null = null;
  let quoteBlock: HTMLElement | null = null;
  let list: HTMLElement | null = null;
  let listTag: "ul" | "ol" | null = null;

  const resetBlocks = () => {
    paragraph = null;
    quoteBlock = null;
    list = null;
    listTag = null;
  };

  const attachPrefixIfFirst = (target: HTMLElement) => {
    if (firstBlock && options.prefix) {
      target.createSpan({ text: options.prefix, cls: "zz-insight-prefix" });
    }
    firstBlock = false;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      resetBlocks();
      continue;
    }
    if (/^-{3,}$/.test(trimmed)) {
      resetBlocks();
      wrapper.createEl("hr", { cls: "zz-insight-hr" });
      continue;
    }
    const sourceTagMatch = /^\[来自\s+([^\]]+)\]$/.exec(trimmed);
    if (sourceTagMatch) {
      resetBlocks();
      const badge = wrapper.createDiv({ cls: "zz-insight-source-tag" });
      badge.textContent = `${t("import.insight.sourcePrefix")}${sourceTagMatch[1]}`;
      firstBlock = false;
      continue;
    }
    const headingMatch = /^#{1,6}\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      resetBlocks();
      const subhead = wrapper.createDiv({ cls: "zz-insight-subhead" });
      attachPrefixIfFirst(subhead);
      appendInline(subhead, headingMatch[1]);
      continue;
    }
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      paragraph = null;
      list = null;
      listTag = null;
      if (!quoteBlock) {
        quoteBlock = wrapper.createDiv({ cls: "zz-insight-blockquote" });
      } else {
        quoteBlock.createEl("br");
      }
      appendInline(quoteBlock, quoteMatch[1]);
      firstBlock = false;
      continue;
    }
    const itemMatch = /^ {0,3}(?:([-+*])|([0-9]{1,4})[.)])\s+(.*)$/.exec(rawLine);
    if (itemMatch) {
      paragraph = null;
      quoteBlock = null;
      const tag: "ul" | "ol" = itemMatch[2] ? "ol" : "ul";
      if (!list || listTag !== tag) {
        if (firstBlock && options.prefix) {
          wrapper.createDiv({ text: options.prefix.trim(), cls: "zz-insight-prefix-block" });
          firstBlock = false;
        }
        list = wrapper.createEl(tag, { cls: "zz-insight-list" });
        if (tag === "ol" && itemMatch[2]) list.setAttribute("start", itemMatch[2]);
        listTag = tag;
      }
      const li = list.createEl("li");
      appendInline(li, itemMatch[3]);
      firstBlock = false;
      continue;
    }
    quoteBlock = null;
    list = null;
    listTag = null;
    if (!paragraph) {
      paragraph = wrapper.createDiv({ cls: "zz-insight-para" });
      attachPrefixIfFirst(paragraph);
    } else {
      paragraph.createEl("br");
    }
    appendInline(paragraph, rawLine);
  }
  return wrapper;
}
