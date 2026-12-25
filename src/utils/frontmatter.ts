/**
 * Frontmatter (YAML) 解析与序列化辅助：
 * - 序列化保持 KnowledgeOS 现有风格（普通标量裸写、需要时双引号、数组块列表、空值 `key:`）；
 * - 对歧义标量（注释、数字样字符串、关键字、缩进空白）安全引用；
 * - 支持嵌套映射 / 对象数组等复杂 YAML 节点；
 * - 解析时保留每个顶层字段的原始行，以便编辑摘抄时原样保留未修改的旧值/未知结构。
 */

export interface FrontmatterEntry {
  key: string;
  /** 首行冒号后的文本（已 trim）。 */
  inlineValue: string;
  /** 该字段的 key 行与缩进续行（原样保留）。 */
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
 * Replace the frontmatter block at the top of a markdown file, keeping the
 * rest of the body untouched. Returns the full new file content.
 */
export function replaceFrontmatter(content: string, newFrontmatter: string): string {
  const body = stripFrontmatter(content);
  return `${newFrontmatter}\n${body}`;
}

/** Extract everything after the closing `---` of the top frontmatter block. */
export function stripFrontmatter(content: string): string {
  const lines = content.split("\n");
  if (lines.length === 0 || lines[0].trim() !== "---") {
    return content;
  }
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) {
    return content;
  }
  const body = lines.slice(closingIndex + 1).join("\n");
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
 * Parse top-level frontmatter entries from raw markdown content.
 * Unknown nested structures are preserved as raw lines; malformed structural
 * syntax (missing delimiters, unparseable top-level lines) returns ok=false.
 */
export function parseFrontmatterEntries(content: string): ParsedFrontmatterEntries {
  const lines = content.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines.length === 0 || lines[0].trim() !== "---") {
    return { ok: false, error: "缺少 frontmatter 起始分隔符", leadingTrivia: [], entries: [] };
  }
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) {
    return { ok: false, error: "frontmatter 缺少结束分隔符", leadingTrivia: [], entries: [] };
  }
  const innerLines = lines.slice(1, closingIndex);
  const entries: FrontmatterEntry[] = [];
  const leadingTrivia: string[] = [];
  let current: FrontmatterEntry | null = null;

  for (let i = 0; i < innerLines.length; i++) {
    const line = innerLines[i];
    const trimmed = line.trim();
    const isIndented = /^[ \t]/.test(line);
    const isEmpty = trimmed === "";
    const isComment = trimmed.startsWith("#");

    if (current) {
      if (isIndented) {
        current.rawLines.push(line);
        continue;
      }
      if (isEmpty || isComment) {
        if (continuesNestedBlock(innerLines, i + 1)) current.rawLines.push(line);
        else current.trailingLines.push(line);
        continue;
      }
    } else if (isEmpty || isComment) {
      leadingTrivia.push(line);
      continue;
    }

    const match = /^([^\s:#][^:]*?):(?:\s*(.*))?$/.exec(line.trimEnd());
    if (!match) {
      return { ok: false, error: `frontmatter 第 ${i + 2} 行无法解析`, leadingTrivia, entries };
    }
    const key = match[1].trim();
    const inlineValue = (match[2] ?? "").trim();
    current = { key, inlineValue, rawLines: [line], trailingLines: [] };
    entries.push(current);
  }

  return { ok: true, leadingTrivia, entries };
}

function continuesNestedBlock(lines: string[], startIndex: number): boolean {
  for (let i = startIndex; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    return /^[ \t]/.test(lines[i]);
  }
  return false;
}

export interface YamlScalarParseResult {
  ok: boolean;
  value?: string | null;
  error?: string;
}

/** Parse a scalar value written on a single line (plain / single / double quoted). */
export function parseYamlScalarValue(text: string): YamlScalarParseResult {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed.startsWith('"')) return parseDoubleQuotedScalar(trimmed);
  if (trimmed.startsWith("'")) return parseSingleQuotedScalar(trimmed);
  const commentIndex = findPlainCommentStart(trimmed);
  const body = (commentIndex >= 0 ? trimmed.slice(0, commentIndex) : trimmed).trim();
  if (body === "" || /^(?:null|~)$/i.test(body)) return { ok: true, value: null };
  return { ok: true, value: body };
}

/** Parse a scalar field entry (including block scalars `|` / `>`). */
export function parseYamlScalarFromEntry(entry: FrontmatterEntry): YamlScalarParseResult {
  const inline = entry.inlineValue.trim();
  if (/^[|>][+\-]?\d*$/.test(inline)) return parseBlockScalarEntry(entry);
  if (inline === "" && entry.rawLines.length > 1) {
    const continuation = entry.rawLines.slice(1).filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));
    if (continuation.length > 0) return { ok: false, error: `字段 ${entry.key} 不是标量` };
  }
  return parseYamlScalarValue(inline);
}

export interface YamlStringListParseResult {
  ok: boolean;
  values?: string[];
  error?: string;
}

/** Parse a string list entry (block list, flow list or legacy single scalar). */
export function parseYamlStringListFromEntry(entry: FrontmatterEntry): YamlStringListParseResult {
  const inline = entry.inlineValue.trim();
  if (inline === "" || /^(?:null|~)$/i.test(inline)) {
    const continuation = entry.rawLines.slice(1).filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));
    if (continuation.length === 0) return { ok: true, values: [] };
    const values: string[] = [];
    for (const line of continuation) {
      const match = /^\s*-\s*(.*)$/.exec(line);
      if (!match) return { ok: false, error: `${entry.key} 不是字符串列表` };
      const itemText = match[1].trim();
      if (itemText.startsWith("{") || itemText.startsWith("[")) {
        return { ok: false, error: `${entry.key} 含复杂列表项，无法作为标签解析` };
      }
      const parsed = parseYamlScalarValue(itemText);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      if (parsed.value !== null && parsed.value !== undefined && parsed.value !== "") values.push(parsed.value);
    }
    return { ok: true, values };
  }
  if (inline.startsWith("[")) {
    if (!inline.endsWith("]")) return { ok: false, error: `${entry.key} 列表未闭合` };
    const inner = inline.slice(1, -1).trim();
    if (!inner) return { ok: true, values: [] };
    const parts = splitFlowSequence(inner);
    if (!parts) return { ok: false, error: `${entry.key} 列表格式无法解析` };
    const values: string[] = [];
    for (const part of parts) {
      const parsed = parseYamlScalarValue(part);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      if (parsed.value !== null && parsed.value !== undefined && parsed.value !== "") values.push(parsed.value);
    }
    return { ok: true, values };
  }
  if (inline.startsWith("{") || inline.startsWith("-")) {
    return { ok: false, error: `${entry.key} 不是字符串列表` };
  }
  const parsed = parseYamlScalarValue(inline);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return {
    ok: true,
    values: parsed.value === null || parsed.value === undefined || parsed.value === "" ? [] : [parsed.value]
  };
}

function parseDoubleQuotedScalar(trimmed: string): YamlScalarParseResult {
  let escaped = false;
  let end = -1;
  for (let i = 1; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      end = i;
      break;
    }
  }
  if (end === -1) return { ok: false, error: "双引号字符串未闭合" };
  const rest = trimmed.slice(end + 1).trim();
  if (rest && !rest.startsWith("#")) return { ok: false, error: "双引号字符串后存在无法解析的内容" };
  const inner = trimmed.slice(1, end);
  try {
    const value = JSON.parse(trimmed.slice(0, end + 1));
    if (typeof value !== "string") return { ok: false, error: "双引号字符串解析失败" };
    return { ok: true, value };
  } catch {
    return { ok: true, value: decodeYamlDoubleQuoted(inner) };
  }
}

function decodeYamlDoubleQuoted(inner: string): string {
  const escapes: Record<string, string> = {
    "0": "\0",
    a: "\x07",
    b: "\b",
    t: "\t",
    "\t": "\t",
    n: "\n",
    v: "\v",
    f: "\f",
    r: "\r",
    e: "\x1b",
    " ": " ",
    '"': '"',
    "/": "/",
    "\\": "\\",
    N: "\u0085",
    _: "\u00a0",
    L: "\u2028",
    P: "\u2029"
  };
  return inner.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_match, esc: string) => {
    if (esc.startsWith("x") || esc.startsWith("u") || esc.startsWith("U")) {
      const codePoint = Number.parseInt(esc.slice(1), 16);
      if (Number.isFinite(codePoint) && codePoint <= 0x10ffff) return String.fromCodePoint(codePoint);
    }
    return escapes[esc] ?? esc;
  });
}

function parseSingleQuotedScalar(trimmed: string): YamlScalarParseResult {
  let value = "";
  let i = 1;
  let closed = false;
  for (; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "'") {
      if (trimmed[i + 1] === "'") {
        value += "'";
        i += 1;
        continue;
      }
      closed = true;
      break;
    }
    value += ch;
  }
  if (!closed) return { ok: false, error: "单引号字符串未闭合" };
  const rest = trimmed.slice(i + 1).trim();
  if (rest && !rest.startsWith("#")) return { ok: false, error: "单引号字符串后存在无法解析的内容" };
  return { ok: true, value };
}

function findPlainCommentStart(text: string): number {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "#" && (i === 0 || /\s/.test(text[i - 1]))) return i;
  }
  return -1;
}

function parseBlockScalarEntry(entry: FrontmatterEntry): YamlScalarParseResult {
  const indicator = entry.inlineValue.trim();
  const style = indicator[0];
  const chomp = indicator.includes("-") ? "strip" : indicator.includes("+") ? "keep" : "clip";
  const digitMatch = /([1-9])/.exec(indicator);
  const explicitIndent = digitMatch ? Number(digitMatch[1]) : 0;
  const continuation = entry.rawLines.slice(1);
  if (continuation.length === 0) return { ok: true, value: "" };
  let indent = explicitIndent;
  if (!indent) {
    for (const line of continuation) {
      if (line.trim() === "") continue;
      const match = /^[ \t]*/.exec(line);
      indent = match ? match[0].length : 0;
      break;
    }
  }
  if (indent === 0) return { ok: true, value: "" };
  const contentLines: string[] = [];
  for (const line of continuation) {
    if (line.trim() === "") {
      contentLines.push("");
      continue;
    }
    const leading = /^[ \t]*/.exec(line);
    if (!leading || leading[0].length < indent) {
      return { ok: false, error: `字段 ${entry.key} 的块标量缩进不一致` };
    }
    contentLines.push(line.slice(indent));
  }
  let text = style === "|" ? contentLines.join("\n") : foldBlockLines(contentLines);
  if (chomp === "strip") text = text.replace(/\n+$/, "");
  else if (chomp === "clip" && text !== "") text = `${text.replace(/\n+$/, "")}\n`;
  return { ok: true, value: text };
}

function foldBlockLines(lines: string[]): string {
  const parts: string[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) {
      parts.push(paragraph.join(" "));
      paragraph = [];
    }
  };
  for (const line of lines) {
    if (line === "") {
      flush();
      parts.push("");
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return parts.join("\n");
}

function splitFlowSequence(inner: string): string[] | null {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      current += ch;
      if (quote === '"' && escaped) {
        escaped = false;
        continue;
      }
      if (quote === '"' && ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && inner[i + 1] === "'") {
          current += inner[i + 1];
          i += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === "]" || ch === "}") {
      depth -= 1;
      current += ch;
      continue;
    }
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote || depth !== 0) return null;
  if (current.trim() !== "" || inner.trim() !== "") parts.push(current.trim());
  for (const part of parts) {
    if (part.startsWith("[") || part.startsWith("{")) return null;
  }
  return parts;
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
