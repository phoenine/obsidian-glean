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
  leadingTrivia: string[];
  entries: FrontmatterEntry[];
}

export interface SplitFrontmatterResult {
  ok: boolean;
  error?: string;
  lines: string[];
  innerLines: string[];
  innerText: string;
  closingIndex: number;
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
 * 只有原文列首（不 trim）的 `---` 才是 frontmatter 边界，块文本内缩进的 `---` 不会误判为结束符。
 */
export function splitFrontmatter(content: string): SplitFrontmatterResult {
  const lines = content.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines.length === 0 || lines[0] !== "---") {
    return { ok: false, error: "缺少 frontmatter 起始分隔符", lines, innerLines: [], innerText: "", closingIndex: -1 };
  }
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) {
    return { ok: false, error: "frontmatter 缺少结束分隔符", lines, innerLines: [], innerText: "", closingIndex: -1 };
  }
  const innerLines = lines.slice(1, closingIndex);
  return {
    ok: true,
    lines,
    innerLines,
    innerText: innerLines.join("\n"),
    closingIndex
  };
}

/**
 * Replace the frontmatter block at the top of a markdown file, keeping the
 * rest of the body untouched. Returns the full new file content.
 */
export function replaceFrontmatter(content: string, newFrontmatter: string): string {
  const body = stripFrontmatter(content);
  return `${newFrontmatter}\n${body}`;
}

/** Extract everything after the closing column-0 `---` of the top frontmatter block. */
export function stripFrontmatter(content: string): string {
  const block = splitFrontmatter(content);
  if (!block.ok) return content;
  const body = block.lines.slice(block.closingIndex + 1).join("\n");
  return body.replace(/^\n+/, "");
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
    return { ok: false, error: block.error, leadingTrivia: [], entries: [] };
  }
  const doc = parseDocument(block.innerText, { uniqueKeys: true, prettyErrors: false, strict: true });
  const issue = doc.errors[0] ?? doc.warnings[0] ?? null;
  if (issue) {
    return {
      ok: false,
      error: formatYamlIssue(issue, block.innerText),
      leadingTrivia: [],
      entries: []
    };
  }
  const contents = doc.contents;
  if (contents === null || contents === undefined) {
    return { ok: true, leadingTrivia: [...block.innerLines], entries: [] };
  }
  if (!isMap(contents) || (contents as { flow?: boolean }).flow === true) {
    return {
      ok: false,
      error: "frontmatter 顶层必须是块状键值映射",
      leadingTrivia: [],
      entries: []
    };
  }
  const lineStarts = computeLineStarts(block.innerText);
  const drafts: Array<{ key: string; value: unknown; startLine: number; endLine: number }> = [];
  for (const pair of contents.items) {
    const keyNode = pair.key as { value?: unknown; range?: [number, number, number] } | null;
    if (!isScalar(keyNode) || typeof keyNode.value !== "string") {
      return { ok: false, error: "frontmatter 顶层键必须为字符串", leadingTrivia: [], entries: [] };
    }
    const keyRange = keyNode.range;
    if (!keyRange) {
      return { ok: false, error: `frontmatter 字段 ${keyNode.value} 缺少位置信息`, leadingTrivia: [], entries: [] };
    }
    const startLine = offsetToLine(lineStarts, keyRange[0]);
    let value: unknown = null;
    try {
      const valueNode = pair.value as { toJS?: (doc: unknown) => unknown } | null;
      value = valueNode && typeof valueNode.toJS === "function" ? valueNode.toJS(doc) : null;
    } catch {
      return { ok: false, error: `frontmatter 字段 ${keyNode.value} 解析失败`, leadingTrivia: [], entries: [] };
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
        leadingTrivia: [],
        entries: []
      };
    }
    drafts.push({ key: keyNode.value, value, startLine, endLine });
  }
  if (drafts.length === 0) {
    return { ok: true, leadingTrivia: [...block.innerLines], entries: [] };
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
  return { ok: true, leadingTrivia, entries };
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
