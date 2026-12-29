/**
 * 旧版摘抄卡片墙迁移纯逻辑：
 * - 识别正文中旧版 dataviewjs 摘抄卡片墙围栏块（必须同时具备卡片墙标记与数据查询特征）；
 * - 已含 ```zhaizhai-book 围栏块视为已转换，保证幂等；
 * - 仅替换匹配的 dataviewjs 围栏块，完整保留 frontmatter、标题、前后空行、其他正文与自定义 dataviewjs 块。
 * 不依赖 Obsidian DOM / 运行时，可在 Node 下直接测试。
 */
import { BOOK_EMBED_LANGUAGE } from "./book-embed-logic";
import { splitFrontmatter } from "./frontmatter";

export const LEGACY_DATAVIEW_LANGUAGE = "dataviewjs";

export type CardBlockConversionStatus =
  | "converted"
  | "already-converted"
  | "no-legacy-block"
  | "custom-dataviewjs";

export interface CardBlockConversionResult {
  status: CardBlockConversionStatus;
  content: string;
  /** 实际替换的旧卡片墙围栏块数量（仅 converted 时提供）。 */
  convertedCount?: number;
  /** 同一文件中保留的自定义 dataviewjs 围栏块数量（仅 converted 时提供）。 */
  preservedCustomCount?: number;
}

interface MarkdownLine {
  text: string;
  start: number;
  /** 行文本结束位置（不含换行符）。 */
  end: number;
  /** 下一行起始位置。 */
  next: number;
  /** 行尾换行符（LF / CRLF / 文件末尾为空字符串）。 */
  eol: "\n" | "\r\n" | "";
}

interface FencedBlock {
  language: string;
  body: string;
  /** 起始围栏行起始偏移（含行首缩进）。 */
  start: number;
  /** 结束围栏行文本末尾偏移（不含该行换行符）。 */
  end: number;
  closed: boolean;
  eol: "\n" | "\r\n" | "";
}

interface OpeningFence {
  char: "`" | "~";
  length: number;
  info: string;
  language: string;
}

const OPENING_FENCE_PATTERN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSING_FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function splitMarkdownLines(content: string): MarkdownLine[] {
  const lines: MarkdownLine[] = [];
  let cursor = 0;
  while (cursor < content.length) {
    const newline = content.indexOf("\n", cursor);
    if (newline === -1) {
      lines.push({ text: content.slice(cursor), start: cursor, end: content.length, next: content.length, eol: "" });
      break;
    }
    const hasCr = newline > cursor && content[newline - 1] === "\r";
    const end = hasCr ? newline - 1 : newline;
    lines.push({
      text: content.slice(cursor, end),
      start: cursor,
      end,
      next: newline + 1,
      eol: hasCr ? "\r\n" : "\n"
    });
    cursor = newline + 1;
  }
  return lines;
}

function parseOpeningFence(text: string): OpeningFence | null {
  const match = OPENING_FENCE_PATTERN.exec(text);
  if (!match) return null;
  const run = match[2];
  const info = match[3] ?? "";
  const char = run[0] === "~" ? "~" : "`";
  // CommonMark：反引号围栏的 info string 不允许再出现反引号。
  if (char === "`" && info.includes("`")) return null;
  const trimmedInfo = info.trim();
  const language = trimmedInfo.split(/\s+/)[0]?.toLowerCase() ?? "";
  return { char, length: run.length, info: trimmedInfo, language };
}

function isClosingFence(text: string, char: "`" | "~", minLength: number): boolean {
  const match = CLOSING_FENCE_PATTERN.exec(text);
  if (!match) return false;
  const run = match[1];
  return run[0] === char && run.length >= minLength;
}

function parseFencedBlocks(content: string): FencedBlock[] {
  const lines = splitMarkdownLines(content);
  const blocks: FencedBlock[] = [];
  // YAML block scalars may contain indented Markdown fence examples. They
  // are metadata, not executable card walls; keep all header bytes untouched.
  // Use the line index rather than slicing so replacement offsets stay exact.
  const frontmatter = splitFrontmatter(content.startsWith("\uFEFF") ? content.slice(1) : content);
  if (frontmatter.hasOpeningDelimiter && !frontmatter.ok) return [];
  let lineIndex = frontmatter.ok ? frontmatter.closingIndex + 1 : 0;
  while (lineIndex < lines.length) {
    const openingLine = lines[lineIndex];
    const opening = parseOpeningFence(openingLine.text);
    if (!opening) {
      lineIndex += 1;
      continue;
    }
    let closingIndex = -1;
    for (let probe = lineIndex + 1; probe < lines.length; probe += 1) {
      if (isClosingFence(lines[probe].text, opening.char, opening.length)) {
        closingIndex = probe;
        break;
      }
    }
    if (closingIndex === -1) {
      blocks.push({
        language: opening.language,
        body: content.slice(openingLine.next),
        start: openingLine.start,
        end: content.length,
        closed: false,
        eol: openingLine.eol
      });
      break;
    }
    const closingLine = lines[closingIndex];
    blocks.push({
      language: opening.language,
      body: content.slice(openingLine.next, closingLine.start),
      start: openingLine.start,
      end: closingLine.end,
      closed: true,
      eol: openingLine.eol
    });
    lineIndex = closingIndex + 1;
  }
  return blocks;
}

/** 判断一段 dataviewjs 源码是否为旧版摘抄卡片墙模板（兼容旧/新模板细微差异）。 */
function isLegacyCardWallSource(body: string): boolean {
  const hasCardMarkers = body.includes("x-card") || body.includes("x-card-grid");
  if (!hasCardMarkers) return false;
  const hasDvPages = /\bdv\s*\.\s*pages\b/.test(body);
  const hasDvCurrent = /\bdv\s*\.\s*current\b/.test(body);
  const hasBookKey = body.includes("book_key");
  return hasDvPages || (hasDvCurrent && hasBookKey);
}

function buildReplacementBlock(eol: "\n" | "\r\n" | ""): string {
  const newline = eol === "\r\n" ? "\r\n" : "\n";
  return ["```" + BOOK_EMBED_LANGUAGE, "sort: random", "```"].join(newline);
}

/** 正文中是否存在可识别的旧版 dataviewjs 摘抄卡片墙围栏块。 */
export function detectLegacyCardBlock(content: string): boolean {
  if (typeof content !== "string" || !content) return false;
  return parseFencedBlocks(content).some(
    (block) => block.closed && block.language === LEGACY_DATAVIEW_LANGUAGE && isLegacyCardWallSource(block.body)
  );
}

/** 正文中是否已有拾墨内置 ```zhaizhai-book 围栏块（视为已转换）。 */
export function isAlreadyConverted(content: string): boolean {
  if (typeof content !== "string" || !content) return false;
  return parseFencedBlocks(content).some((block) => block.language === BOOK_EMBED_LANGUAGE);
}

/**
 * 将正文中所有旧版 dataviewjs 摘抄卡片墙围栏块替换为 ```zhaizhai-book（sort: random）：
 * - 已有 zhaizhai-book 围栏块时原样返回 already-converted；
 * - 仅替换匹配块，保留 frontmatter / 标题 / 空行 / 其他正文与自定义 dataviewjs 块；
 * - 多个匹配块全部替换；无匹配时区分 custom-dataviewjs 与 no-legacy-block。
 */
export function convertLegacyCardBlock(content: string): CardBlockConversionResult {
  const source = typeof content === "string" ? content : "";
  if (isAlreadyConverted(source)) {
    return { status: "already-converted", content: source };
  }
  const blocks = parseFencedBlocks(source);
  const dataviewBlocks = blocks.filter((block) => block.language === LEGACY_DATAVIEW_LANGUAGE);
  const legacyBlocks: FencedBlock[] = [];
  let customDataviewCount = 0;
  for (const block of dataviewBlocks) {
    if (block.closed && isLegacyCardWallSource(block.body)) {
      legacyBlocks.push(block);
    } else {
      customDataviewCount += 1;
    }
  }
  if (legacyBlocks.length === 0) {
    return {
      status: customDataviewCount > 0 ? "custom-dataviewjs" : "no-legacy-block",
      content: source
    };
  }
  let next = source;
  for (let index = legacyBlocks.length - 1; index >= 0; index -= 1) {
    const block = legacyBlocks[index];
    const replacement = buildReplacementBlock(block.eol);
    next = `${next.slice(0, block.start)}${replacement}${next.slice(block.end)}`;
  }
  return {
    status: "converted",
    content: next,
    convertedCount: legacyBlocks.length,
    preservedCustomCount: customDataviewCount
  };
}
