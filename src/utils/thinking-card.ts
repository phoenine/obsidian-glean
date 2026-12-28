/**
 * 思考卡片（摘抄正文中的六个 callout）的解析、序列化与替换。
 *
 * 格式与 Template/Flashcard.md 及摘抄笔记（`摘抄_*.md`，兼容旧「文章摘要_*.md」）一致：
 *
 *   ## 思考卡片
 *
 *   ---
 *
 *   > [!note] Topic
 *   > 内容…
 *
 *   > [!abstract] Initial Understanding
 *   > 内容…
 *
 *   …（Explanation for a kid / Knowledge Gap / Analogy / Final Explanation）
 *
 *   ---
 */

export interface ThinkingCard {
  topic: string;
  initial: string;
  kid: string;
  gap: string;
  analogy: string;
  final: string;
}

export const EMPTY_THINKING_CARD: ThinkingCard = {
  topic: "",
  initial: "",
  kid: "",
  gap: "",
  analogy: "",
  final: ""
};

export interface ThinkingField {
  key: keyof ThinkingCard;
  calloutType: string;
  title: string;
  /** 中文短标签（展示态路径 / 编辑态双语标题共用）。 */
  label: string;
  hint: string;
}

/** 六个思考区块的定义（顺序即写入顺序）。 */
export const THINKING_FIELDS: ThinkingField[] = [
  { key: "topic", calloutType: "note", title: "Topic", label: "主题", hint: "这段话在讲什么主题？试着用一句话概括。" },
  { key: "initial", calloutType: "abstract", title: "Initial Understanding", label: "初理解", hint: "我最初是怎么理解的？写下意识里的第一反应。" },
  { key: "kid", calloutType: "tip", title: "Explanation for a kid", label: "讲给孩子", hint: "怎么给一个 10 岁的孩子讲明白这件事？" },
  { key: "gap", calloutType: "warning", title: "Knowledge Gap", label: "知识缺口", hint: "我还有哪些不懂的地方？把疑问写下来。" },
  { key: "analogy", calloutType: "example", title: "Analogy", label: "类比", hint: "能类比成什么？用一个熟悉的东西打比方。" },
  { key: "final", calloutType: "success", title: "Final Explanation", label: "最终解释", hint: "现在，我能怎么完整地解释这一段？" }
];

const CALLOUT_TITLE_TO_KEY: Record<string, keyof ThinkingCard> = {};
for (const field of THINKING_FIELDS) {
  CALLOUT_TITLE_TO_KEY[field.title] = field.key;
}

/** 从笔记正文中解析思考卡片；未找到任何区块返回 null。 */
export function parseThinkingCard(content: string): ThinkingCard | null {
  const lines = content.split("\n");
  const card: ThinkingCard = { ...EMPTY_THINKING_CARD };
  let found = false;
  let currentKey: keyof ThinkingCard | null = null;
  const buffer: string[] = [];

  const flush = () => {
    if (currentKey && buffer.length > 0) {
      card[currentKey] = trimBlock(buffer);
      buffer.length = 0;
    }
  };

  for (const line of lines) {
    const calloutMatch = /^>\s*\[!(\w+)\]\s*(.*)$/.exec(line);
    if (calloutMatch) {
      flush();
      const title = calloutMatch[2].trim();
      if (title in CALLOUT_TITLE_TO_KEY) {
        currentKey = CALLOUT_TITLE_TO_KEY[title];
        found = true;
      } else {
        currentKey = null;
      }
      continue;
    }
    if (currentKey) {
      const quoteMatch = /^>\s?(.*)$/.exec(line);
      if (quoteMatch) {
        buffer.push(quoteMatch[1]);
      } else if (line.trim() === "") {
        buffer.push("");
      } else {
        flush();
        currentKey = null;
      }
    }
  }
  flush();
  return found ? card : null;
}

/** 把思考卡片序列化为「## 思考卡片 … ---」整块（含标题与结尾分隔线）。 */
export function serializeThinkingCard(card: ThinkingCard): string {
  const blocks: string[] = [];
  for (const field of THINKING_FIELDS) {
    const value = card[field.key].trim();
    const quoteLines = value
      ? value.split("\n").map((line) => (line.trim() ? `> ${line}` : "> "))
      : ["> "];
    blocks.push(`> [!${field.calloutType}] ${field.title}\n${quoteLines.join("\n")}`);
  }
  return `## 思考卡片\n\n---\n\n${blocks.join("\n\n")}\n\n---`;
}

/** 文末「教练点评」callout 的起始下标，避免替换思考卡片时把它吃掉。 */
function findCoachReviewIndex(content: string): number {
  const lines = content.split("\n");
  let offset = 0;
  for (const line of lines) {
    if (/^>\s*\[!\w+\]\s*教练点评/.test(line)) return offset;
    offset += line.length + 1;
  }
  return -1;
}

interface ScannedLine {
  start: number;
  contentEnd: number;
  text: string;
}

function scanContentLines(content: string): ScannedLine[] {
  const lines: ScannedLine[] = [];
  if (content.length === 0) return lines;
  let start = 0;
  while (start < content.length) {
    const newlineIndex = content.indexOf("\n", start);
    if (newlineIndex === -1) {
      const hasCr = content.endsWith("\r");
      const contentEnd = hasCr ? content.length - 1 : content.length;
      lines.push({ start, contentEnd, text: content.slice(start, contentEnd) });
      break;
    }
    const hasCr = newlineIndex > start && content[newlineIndex - 1] === "\r";
    const contentEnd = hasCr ? newlineIndex - 1 : newlineIndex;
    lines.push({ start, contentEnd, text: content.slice(start, contentEnd) });
    start = newlineIndex + 1;
  }
  return lines;
}

function isHorizontalRule(text: string): boolean {
  return /^---[ \t]*$/.test(text);
}

function isThinkingCalloutLine(text: string): boolean | null {
  const match = /^>\s*\[!(\w+)\]\s*(.*)$/.exec(text);
  if (!match) return null;
  return match[2].trim() in CALLOUT_TITLE_TO_KEY;
}

/**
 * 查找思考卡片区块的结束偏移（不含该行换行符）：
 * - 优先匹配标题后的成对 `---` 分隔线（闭分隔线结束即区块结束）；
 * - 缺少分隔线时，回退到最后一个思考 callout 内容行，绝不吞掉其后的教练点评 / 自定义正文。
 */
function findThinkingBlockEnd(lines: ScannedLine[], headingLineIndex: number): number {
  const headingEnd = lines[headingLineIndex].contentEnd;
  let delimiterSeen = false;
  let started = false;
  let lastContentEnd = headingEnd;
  for (let i = headingLineIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    const text = line.text;
    if (isHorizontalRule(text)) {
      if (delimiterSeen || started) return line.contentEnd;
      delimiterSeen = true;
      lastContentEnd = line.contentEnd;
      continue;
    }
    const thinkingCallout = isThinkingCalloutLine(text);
    if (thinkingCallout === true) {
      started = true;
      lastContentEnd = line.contentEnd;
      continue;
    }
    if (thinkingCallout === false) {
      break;
    }
    if (/^>\s?/.test(text)) {
      if (!started) break;
      lastContentEnd = line.contentEnd;
      continue;
    }
    if (text.trim() === "") continue;
    break;
  }
  return lastContentEnd;
}

/**
 * 替换正文中的思考卡片区块；仅替换思考卡片区域，
 * 其之前的正文、其后的教练点评 / dataviewjs / 自定义说明与尾部内容全部原样保留。
 */
export function replaceThinkingCard(content: string, card: ThinkingCard): string {
  const newBlock = serializeThinkingCard(card);
  const lines = scanContentLines(content);
  const headingLineIndex = lines.findIndex((line) => /^## 思考卡片[ \t]*$/.test(line.text));
  const reviewIndex = findCoachReviewIndex(content);

  if (headingLineIndex === -1) {
    if (reviewIndex !== -1) {
      const before = content.slice(0, reviewIndex);
      const after = content.slice(reviewIndex);
      const separatorBefore = before === ""
        ? ""
        : before.endsWith("\n\n")
          ? ""
          : before.endsWith("\n")
            ? "\n"
            : "\n\n";
      const separatorAfter = after.startsWith("\n") ? "" : "\n\n";
      return before + separatorBefore + newBlock + separatorAfter + after;
    }
    const separator = content === ""
      ? ""
      : content.endsWith("\n\n")
        ? ""
        : content.endsWith("\n")
          ? "\n"
          : "\n\n";
    return content + separator + newBlock + "\n";
  }

  const headingStart = lines[headingLineIndex].start;
  const blockEnd = findThinkingBlockEnd(lines, headingLineIndex);
  const prefix = content.slice(0, headingStart);
  const suffix = content.slice(blockEnd);
  return prefix + newBlock + (suffix.length > 0 ? suffix : "\n");
}

function trimBlock(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end).join("\n");
}
