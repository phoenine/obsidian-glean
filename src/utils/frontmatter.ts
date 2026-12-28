/**
 * Frontmatter (YAML) 解析与序列化辅助：
 * - 序列化保持 KnowledgeOS 现有风格（普通标量裸写、需要时双引号、数组块列表、空值 `key:`）；
 * - 对歧义标量（注释、数字样字符串、关键字、缩进空白）安全引用；
 * - 支持嵌套映射 / 对象数组等复杂 YAML 节点；
 * - 解析使用严格 YAML 解析器（唯一键、严格类型/多行/引号键/列首序列），同时保留每个顶层字段的原始行，
 *   以便编辑摘抄时原样保留未修改的旧值/未知结构。
 */
import { isMap, isScalar, parseDocument } from "yaml";

export interface FrontmatterEntry {
  key: string;
  /** 首行冒号后的文本（保留原字段，便于兼容既有调用）。 */
  inlineValue: string;
  /** 严格 YAML 解析后的类型化值（string / number / boolean / null / array / object）。 */
  value: unknown;
  /** 该字段的 key 行与续行（含嵌套块/块标量，原样保留）。 */
  rawLines: string[];
  /** 紧随字段后的顶层空行/注释（原样保留）。 */
  trailingLines: string[];
}

export interface ParsedFrontmatterEntries {
  ok: boolean;
  error?: string;
  /** 顶层映射的统一缩进（列首空白）；默认无缩进为空字符串。 */
  topIndent: string;
  leadingTrivia: string[];
  entries: FrontmatterEntry[];
}

export interface SplitFrontmatterResult {
  ok: boolean;
  error?: string;
  hasOpeningDelimiter: boolean;
  lines: string[];
  innerLines: string[];
  innerText: string;
  closingIndex: number;
  /** 原始内容偏移：innerText 起点（开分隔线行尾之后）、终点（结束分隔线行首）。 */
  innerStart: number;
  innerEnd: number;
  /** 结束分隔线行尾之后的正文起点；正文按原始偏移/换行原样保留。 */
  closingLineEnd: number;
  closingLineEnding: string;
  newline: string;
  body: string;
}

/** Serialize a frontmatter record into the full `---` fenced block. */
export function serializeFrontmatter(fields: Record<string, unknown>): string {
  const lines: string[] = ["---"];
  for (const [key, value] of Object.entries(fields)) {
    lines.push(...serializeFrontmatterField(key, value));
  }
  lines.push("---");
  return lines.join("\n");
}

/** Serialize a single top-level frontmatter field into its YAML lines. */
export function serializeFrontmatterField(key: string, value: unknown): string[] {
  if (value === undefined || value === null || value === "") return [`${key}:`];
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${key}:`];
    const lines = [`${key}:`];
    for (const item of value) appendSequenceItem(lines, item, 1);
    return lines;
  }
  if (isPlainRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return [`${key}: {}`];
    const lines = [`${key}:`];
    appendMapping(lines, entries, 1);
    return lines;
  }
  return [`${key}: ${formatScalar(value)}`];
}

/**
 * Split a markdown document into frontmatter inner text and lines.
 * 分隔线必须从原文列首开始，允许行尾水平空白；块文本内缩进的 `---` 不会误判为结束符。
 * innerText/body 都按原文偏移截取，保留原始换行与末尾换行（如 `|+` 需要的尾换行）。
 */
export function splitFrontmatter(content: string): SplitFrontmatterResult {
  const sourceLines = scanSourceLines(content);
  const lines = content.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const empty: SplitFrontmatterResult = {
    ok: false,
    hasOpeningDelimiter: false,
    lines,
    innerLines: [],
    innerText: "",
    closingIndex: -1,
    innerStart: 0,
    innerEnd: 0,
    closingLineEnd: 0,
    closingLineEnding: "",
    newline: "\n",
    body: content
  };
  if (sourceLines.length === 0 || !isFrontmatterDelimiter(sourceLines[0].text)) {
    return { ...empty, error: "缺少 frontmatter 起始分隔符" };
  }
  let closingIndex = -1;
  for (let i = 1; i < sourceLines.length; i++) {
    if (isFrontmatterDelimiter(sourceLines[i].text)) {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) {
    return { ...empty, hasOpeningDelimiter: true, error: "frontmatter 缺少结束分隔符" };
  }
  const opening = sourceLines[0];
  const closing = sourceLines[closingIndex];
  const innerStart = opening.end;
  const innerEnd = closing.start;
  const innerText = content.slice(innerStart, innerEnd);
  const newline = opening.ending || closing.ending || "\n";
  return {
    ok: true,
    hasOpeningDelimiter: true,
    lines,
    innerLines: innerTextToLines(innerText),
    innerText,
    closingIndex,
    innerStart,
    innerEnd,
    closingLineEnd: closing.end,
    closingLineEnding: closing.ending,
    newline,
    body: content.slice(closing.end)
  };
}

interface SourceLine {
  start: number;
  contentEnd: number;
  end: number;
  text: string;
  ending: string;
}

function scanSourceLines(content: string): SourceLine[] {
  const lines: SourceLine[] = [];
  if (content.length === 0) return lines;
  let start = 0;
  while (start < content.length) {
    const newlineIndex = content.indexOf("\n", start);
    if (newlineIndex === -1) {
      const cr = content.endsWith("\r");
      const contentEnd = cr ? content.length - 1 : content.length;
      lines.push({
        start,
        contentEnd,
        end: content.length,
        text: content.slice(start, contentEnd),
        ending: cr ? "\r" : ""
      });
      break;
    }
    const hasCr = newlineIndex > start && content[newlineIndex - 1] === "\r";
    const contentEnd = hasCr ? newlineIndex - 1 : newlineIndex;
    lines.push({
      start,
      contentEnd,
      end: newlineIndex + 1,
      text: content.slice(start, contentEnd),
      ending: hasCr ? "\r\n" : "\n"
    });
    start = newlineIndex + 1;
  }
  return lines;
}

function isFrontmatterDelimiter(lineText: string): boolean {
  return /^---[ \t]*$/.test(lineText);
}

function innerTextToLines(innerText: string): string[] {
  if (innerText === "") return [];
  const normalized = innerText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const parts = normalized.split("\n");
  if (normalized.endsWith("\n")) parts.pop();
  return parts;
}

/**
 * Replace the frontmatter block at the top of a markdown file, keeping the
 * rest of the body untouched. Returns the full new file content.
 */
export function replaceFrontmatter(content: string, newFrontmatter: string): string {
  const block = splitFrontmatter(content);
  if (!block.ok) {
    if (block.hasOpeningDelimiter) {
      throw new Error(`无法切分现有 frontmatter：${block.error ?? "格式错误"}，已拒绝写入`);
    }
    return `${newFrontmatter}\n${content}`;
  }
  const newline = block.newline || "\n";
  const header = newFrontmatter.replace(/\r\n|\r|\n/g, newline);
  return `${header}${block.closingLineEnding}${block.body}`;
}

/** Extract body after the closing delimiter with legacy LF-leading-blank trimming. */
export function stripFrontmatter(content: string): string {
  const block = splitFrontmatter(content);
  if (!block.ok) return content;
  return block.body.replace(/^\n+/, "");
}

/** Normalize a legacy/unknown value into a string list (or null). */
export function toStringList(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter(Boolean);
    return items.length > 0 ? items : null;
  }
  const text = String(value).trim();
  return text ? [text] : null;
}

/**
 * Parse top-level frontmatter entries using strict YAML validation
 * (unique keys, strict scalar/multi-line/block handling, quoted keys, column-0 sequences).
 * Unknown nested structures are preserved as raw lines for untouched fields.
 */
export function parseFrontmatterEntries(content: string): ParsedFrontmatterEntries {
  const block = splitFrontmatter(content);
  if (!block.ok) {
    return { ok: false, error: block.error, topIndent: "", leadingTrivia: [], entries: [] };
  }
  const doc = parseDocument(block.innerText, { uniqueKeys: true, prettyErrors: false, strict: true });
  const issue = doc.errors[0] ?? doc.warnings[0] ?? null;
  if (issue) {
    return {
      ok: false,
      error: formatYamlIssue(issue, block.innerText),
      topIndent: "",
      leadingTrivia: [],
      entries: []
    };
  }
  const contents = doc.contents;
  if (contents === null || contents === undefined) {
    return { ok: true, topIndent: "", leadingTrivia: [...block.innerLines], entries: [] };
  }
  if (!isMap(contents) || (contents as { flow?: boolean }).flow === true) {
    return {
      ok: false,
      error: "frontmatter 顶层必须是块状键值映射",
      topIndent: "",
      leadingTrivia: [],
      entries: []
    };
  }
  const lineStarts = computeLineStarts(block.innerText);
  const drafts: Array<{ key: string; value: unknown; startLine: number; endLine: number }> = [];
  for (const pair of contents.items) {
    const keyNode = pair.key as { value?: unknown; range?: [number, number, number] } | null;
    if (!isScalar(keyNode) || typeof keyNode.value !== "string") {
      return { ok: false, error: "frontmatter 顶层键必须为字符串", topIndent: "", leadingTrivia: [], entries: [] };
    }
    const keyRange = keyNode.range;
    if (!keyRange) {
      return { ok: false, error: `frontmatter 字段 ${keyNode.value} 缺少位置信息`, topIndent: "", leadingTrivia: [], entries: [] };
    }
    const startLine = offsetToLine(lineStarts, keyRange[0]);
    let value: unknown = null;
    try {
      const valueNode = pair.value as { toJS?: (doc: unknown) => unknown } | null;
      value = valueNode && typeof valueNode.toJS === "function" ? valueNode.toJS(doc) : null;
    } catch {
      return { ok: false, error: `frontmatter 字段 ${keyNode.value} 解析失败`, topIndent: "", leadingTrivia: [], entries: [] };
    }
    let endLine = startLine;
    const valueRange = (pair.value as { range?: [number, number, number] } | null)?.range;
    if (valueRange && valueRange[1] > valueRange[0]) {
      endLine = offsetToLine(lineStarts, valueRange[1] - 1);
    }
    if (endLine < startLine) endLine = startLine;
    const previous = drafts[drafts.length - 1];
    if (previous && startLine <= previous.startLine) {
      return {
        ok: false,
        error: `frontmatter 字段 ${keyNode.value} 与前一字段位于同一行，无法安全编辑`,
        topIndent: "",
        leadingTrivia: [],
        entries: []
      };
    }
    drafts.push({ key: keyNode.value, value, startLine, endLine });
  }
  if (drafts.length === 0) {
    return { ok: true, topIndent: "", leadingTrivia: [...block.innerLines], entries: [] };
  }
  const leadingTrivia = block.innerLines.slice(0, drafts[0].startLine);
  const entries: FrontmatterEntry[] = drafts.map((draft, index) => {
    const nextStart = index + 1 < drafts.length ? drafts[index + 1].startLine : block.innerLines.length;
    const coreEnd = Math.min(draft.endLine + 1, nextStart);
    return {
      key: draft.key,
      inlineValue: extractInlineValue(block.innerLines[draft.startLine] ?? ""),
      value: draft.value,
      rawLines: block.innerLines.slice(draft.startLine, coreEnd),
      trailingLines: block.innerLines.slice(coreEnd, nextStart)
    };
  });
  const topIndentMatch = /^[ \t]*/.exec(entries[0].rawLines[0] ?? "");
  const topIndent = topIndentMatch ? topIndentMatch[0] : "";
  if (topIndent.includes("\t")) {
    return { ok: false, error: "frontmatter 顶层缩进包含制表符，无法可靠处理", topIndent: "", leadingTrivia: [], entries: [] };
  }
  for (const entry of entries) {
    const leading = /^[ \t]*/.exec(entry.rawLines[0] ?? "");
    if ((leading ? leading[0] : "") !== topIndent) {
      return {
        ok: false,
        error: `frontmatter 顶层字段 ${entry.key} 缩进不一致，无法可靠处理`,
        topIndent: "",
        leadingTrivia: [],
        entries: []
      };
    }
  }
  return { ok: true, topIndent, leadingTrivia, entries };
}

function extractInlineValue(line: string): string {
  const colonIndex = line.indexOf(":");
  return colonIndex >= 0 ? line.slice(colonIndex + 1).trim() : "";
}

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function offsetToLine(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  let result = 0;
  const target = Math.max(0, offset);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (lineStarts[mid] <= target) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

function formatYamlIssue(issue: { message: string; pos?: [number, number] }, innerText: string): string {
  const message = /Map keys must be unique/i.test(issue.message)
    ? `存在重复键（${issue.message}）`
    : issue.message;
  if (issue.pos) {
    const line = innerText.slice(0, Math.max(0, issue.pos[0])).split("\n").length;
    return `frontmatter 第 ${line} 行：${message}`;
  }
  return `frontmatter 解析失败：${message}`;
}

export interface YamlScalarParseResult {
  ok: boolean;
  value?: string | null;
  error?: string;
}

/** Parse a standalone scalar text with strict YAML rules. */
export function parseYamlScalarValue(text: string): YamlScalarParseResult {
  const doc = parseDocument(`value: ${text}`, { uniqueKeys: true, prettyErrors: false, strict: true });
  const issue = doc.errors[0] ?? doc.warnings[0] ?? null;
  if (issue) return { ok: false, error: issue.message };
  if (!isMap(doc.contents)) return { ok: false, error: "不是标量" };
  const pair = doc.contents.items[0];
  const node = pair?.value as { toJS?: (doc: unknown) => unknown } | null;
  const value = node && typeof node.toJS === "function" ? node.toJS(doc) : null;
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return { ok: true, value: String(value) };
  }
  return { ok: false, error: "不是标量" };
}

/** Convert a parsed scalar entry to string/null (objects/arrays are rejected as non-scalar). */
export function parseYamlScalarFromEntry(entry: FrontmatterEntry): YamlScalarParseResult {
  const value = entry.value;
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return { ok: true, value: String(value) };
  }
  return { ok: false, error: `字段 ${entry.key} 不是标量` };
}

export interface YamlStringListParseResult {
  ok: boolean;
  values?: string[];
  error?: string;
}

/** Convert a parsed string list entry (block/flow/legacy scalar) to string values. */
export function parseYamlStringListFromEntry(entry: FrontmatterEntry): YamlStringListParseResult {
  const value = entry.value;
  if (value === null || value === undefined) return { ok: true, values: [] };
  if (Array.isArray(value)) {
    const values: string[] = [];
    for (const item of value) {
      if (item === null || item === undefined) continue;
      if (typeof item === "object") {
        return { ok: false, error: `${entry.key} 含复杂列表项，无法作为标签解析` };
      }
      const text = String(item).trim();
      if (text !== "") values.push(text);
    }
    return { ok: true, values };
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    const text = String(value).trim();
    return { ok: true, values: text === "" ? [] : [text] };
  }
  return { ok: false, error: `${entry.key} 不是字符串列表` };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : yamlScalar(String(value));
  }
  if (typeof value === "string") return yamlScalar(value);
  return yamlScalar(String(value));
}

function appendMapping(lines: string[], entries: Array<[string, unknown]>, level: number): void {
  const pad = "  ".repeat(level);
  for (const [key, value] of entries) {
    if (Array.isArray(value)) {
      if (value.length === 0) lines.push(`${pad}${key}: []`);
      else {
        lines.push(`${pad}${key}:`);
        for (const item of value) appendSequenceItem(lines, item, level + 1);
      }
    } else if (isPlainRecord(value)) {
      const subEntries = Object.entries(value);
      if (subEntries.length === 0) lines.push(`${pad}${key}: {}`);
      else {
        lines.push(`${pad}${key}:`);
        appendMapping(lines, subEntries, level + 1);
      }
    } else if (value === null || value === undefined) {
      lines.push(`${pad}${key}: null`);
    } else {
      lines.push(`${pad}${key}: ${formatScalar(value)}`);
    }
  }
}

function appendSequenceItem(lines: string[], item: unknown, level: number): void {
  const pad = "  ".repeat(level);
  if (Array.isArray(item)) {
    if (item.length === 0) {
      lines.push(`${pad}- []`);
      return;
    }
    lines.push(`${pad}-`);
    for (const sub of item) appendSequenceItem(lines, sub, level + 1);
    return;
  }
  if (isPlainRecord(item)) {
    const entries = Object.entries(item);
    if (entries.length === 0) {
      lines.push(`${pad}- {}`);
      return;
    }
    lines.push(`${pad}-`);
    appendMapping(lines, entries, level + 1);
    return;
  }
  lines.push(`${pad}- ${formatScalar(item)}`);
}

function yamlScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") return '""';
  if (trimmed !== value) return JSON.stringify(value);
  // Bare booleans/null-like words would be parsed as typed scalars.
  if (/^(?:true|false|null|yes|no|on|off|~)$/i.test(trimmed)) return JSON.stringify(value);
  // Numeric-looking strings (including leading zeros like "001") must stay strings.
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return JSON.stringify(value);
  if (/^0[xX][0-9a-fA-F]+$|^0[oO][0-7]+$|^0[bB][01]+$/.test(trimmed)) return JSON.stringify(value);
  if (/^[+-]?(?:\.inf|\.nan)$/i.test(trimmed)) return JSON.stringify(value);
  if (/^\d{4}-\d{2}-\d{2}(?:[Tt ]|$)/.test(trimmed)) return JSON.stringify(value);
  // Multi-line / control characters must be quoted (JSON escaping keeps \n).
  if (/[\n\r\t]/.test(trimmed)) return JSON.stringify(value);
  // YAML comments / colon-space / leading indicators.
  if (trimmed.startsWith("#") || trimmed.includes(" #")) return JSON.stringify(value);
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(trimmed)) return JSON.stringify(value);
  if (/:(\s|$)/.test(trimmed)) return JSON.stringify(value);
  // Plain scalar: starts with a letter/digit and only letters/digits/CJK +
  // punctuation/space.
  if (/^[\p{L}\p{N}][\p{L}\p{N}\p{P}\p{Zs}]*$/u.test(trimmed)) return trimmed;
  return JSON.stringify(value);
}

/**
 * 安全向书籍笔记 frontmatter 的 `source` 字段追加来源标记（保留其他字段、注释与正文原样）。
 * 若已有相同来源（忽略大小写）则不修改并返回 changed=false。
 */
export function appendFrontmatterSource(content: string, sourceTag: string): { content: string; changed: boolean } {
  const tag = sourceTag.trim();
  if (!tag) return { content, changed: false };
  const split = splitFrontmatter(content);
  if (!split.ok) return { content, changed: false };
  const parsed = parseFrontmatterEntries(content);
  if (!parsed.ok) return { content, changed: false };

  const nl = split.newline || "\n";
  const tagKey = tag.toLowerCase();
  const existingEntry = parsed.entries.find((entry) => entry.key === "source");

  const nextEntries = parsed.entries.map((entry) => ({
    ...entry,
    rawLines: [...entry.rawLines],
    trailingLines: [...entry.trailingLines]
  }));

  if (existingEntry) {
    const currentList = toStringList(existingEntry.value) ?? [];
    if (currentList.some((item) => item.trim().toLowerCase() === tagKey)) {
      return { content, changed: false };
    }
    const merged = [...currentList, tag];
    const target = nextEntries.find((entry) => entry.key === "source")!;
    target.rawLines = serializeFrontmatterField("source", merged).map((line) => `${parsed.topIndent}${line}`);
  } else {
    nextEntries.push({
      key: "source",
      inlineValue: "",
      value: [tag],
      rawLines: serializeFrontmatterField("source", [tag]).map((line) => `${parsed.topIndent}${line}`),
      trailingLines: []
    });
  }

  const outLines: string[] = [split.lines[0]];
  for (const line of parsed.leadingTrivia) outLines.push(line);
  for (const entry of nextEntries) {
    for (const line of entry.rawLines) outLines.push(line);
    for (const line of entry.trailingLines) outLines.push(line);
  }
  outLines.push(split.lines[split.closingIndex]);
  const rebuiltFrontmatter = outLines.join(nl);
  const rest = content.slice(split.closingLineEnd);
  return {
    content: `${rebuiltFrontmatter}${split.closingLineEnding}${rest}`,
    changed: true
  };
}

/**
 * 更新已知顶层字段并保留其余 frontmatter 原始内容：
 * - `orderedKeys` 中的字段按给定顺序输出；更新字段重新序列化，未更新字段保留原始 YAML 行与注释；
 * - 未知顶层字段（含嵌套映射 / 对象数组）保持原始行、原始相对顺序；
 * - 正文按原始字节保留（不重写换行符 / 尾部空白）。
 * 解析失败（含重复键、损坏 YAML）时抛出错误，拒绝写入以免丢数据。
 */
export function updateFrontmatterFields(
  content: string,
  orderedKeys: readonly string[],
  fields: Record<string, unknown>
): string {
  const split = splitFrontmatter(content);
  if (!split.ok) {
    if (split.hasOpeningDelimiter) {
      throw new Error(`无法解析现有 frontmatter：${split.error ?? "格式错误"}，已拒绝写入`);
    }
    const ordered: Record<string, unknown> = {};
    for (const key of orderedKeys) {
      if (hasOwn(fields, key)) ordered[key] = fields[key];
    }
    for (const [key, value] of Object.entries(fields)) {
      if (!hasOwn(ordered, key)) ordered[key] = value;
    }
    return `${serializeFrontmatter(ordered)}\n${content}`;
  }
  const parsed = parseFrontmatterEntries(content);
  if (!parsed.ok) {
    throw new Error(`无法解析现有 frontmatter：${parsed.error ?? "格式错误"}，已拒绝写入`);
  }
  const existing = new Map<string, FrontmatterEntry>();
  for (const entry of parsed.entries) existing.set(entry.key, entry);
  const known = new Set<string>(orderedKeys);
  const indent = parsed.topIndent ?? "";
  const lines: string[] = [...parsed.leadingTrivia];
  for (const key of orderedKeys) {
    const entry = existing.get(key);
    if (hasOwn(fields, key)) {
      lines.push(
        ...serializeFrontmatterField(key, fields[key]).map((line) => `${indent}${line}`)
      );
      if (entry && entry.trailingLines.length > 0) lines.push(...entry.trailingLines);
    } else if (entry) {
      lines.push(...entry.rawLines, ...entry.trailingLines);
    }
  }
  for (const entry of parsed.entries) {
    if (known.has(entry.key)) continue;
    lines.push(...entry.rawLines, ...entry.trailingLines);
  }
  return replaceFrontmatter(content, ["---", ...lines, "---"].join("\n"));
}

export interface SetFrontmatterFieldOptions {
  /** 新字段插入位置：优先位于这些前序字段之后（按首次出现顺序取最后一个）。 */
  after?: readonly string[];
}

/**
 * 只写入/替换单个顶层字段：
 * - 已存在：仅替换该字段的行，保留其后续注释行；
 * - 不存在：按 after 前序字段之后插入（无前序则插入最前）；
 * - 其余字段的原始行、顺序、注释与正文保持不变。
 */
export function setFrontmatterFieldPreservingOrder(
  content: string,
  key: string,
  value: unknown,
  options: SetFrontmatterFieldOptions = {}
): string {
  const split = splitFrontmatter(content);
  if (!split.ok) {
    if (split.hasOpeningDelimiter) {
      throw new Error(`无法解析现有 frontmatter：${split.error ?? "格式错误"}，已拒绝写入`);
    }
    return `${serializeFrontmatter({ [key]: value })}\n${content}`;
  }
  const parsed = parseFrontmatterEntries(content);
  if (!parsed.ok) {
    throw new Error(`无法解析现有 frontmatter：${parsed.error ?? "格式错误"}，已拒绝写入`);
  }
  const indent = parsed.topIndent ?? "";
  const nextEntries = parsed.entries.map((entry) => ({
    ...entry,
    rawLines: [...entry.rawLines],
    trailingLines: [...entry.trailingLines]
  }));
  const serialized = serializeFrontmatterField(key, value).map((line) => `${indent}${line}`);
  const existing = nextEntries.find((entry) => entry.key === key);
  if (existing) {
    existing.rawLines = serialized;
    existing.value = value;
  } else {
    let insertIndex = 0;
    for (let i = 0; i < nextEntries.length; i += 1) {
      if (options.after?.includes(nextEntries[i].key)) insertIndex = i + 1;
    }
    nextEntries.splice(insertIndex, 0, {
      key,
      inlineValue: "",
      value,
      rawLines: serialized,
      trailingLines: []
    });
  }
  const outLines: string[] = [split.lines[0]];
  for (const line of parsed.leadingTrivia) outLines.push(line);
  for (const entry of nextEntries) {
    for (const line of entry.rawLines) outLines.push(line);
    for (const line of entry.trailingLines) outLines.push(line);
  }
  outLines.push(split.lines[split.closingIndex]);
  const rebuiltFrontmatter = outLines.join(split.newline || "\n");
  const rest = content.slice(split.closingLineEnd);
  const rebuilt = `${rebuiltFrontmatter}${split.closingLineEnding}${rest}`;
  const verify = parseFrontmatterEntries(rebuilt);
  if (!verify.ok) {
    throw new Error(`无法安全写入字段 ${key}：${verify.error ?? "frontmatter 复解析失败"}`);
  }
  return rebuilt;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}
