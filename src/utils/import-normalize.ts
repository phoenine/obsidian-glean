/**
 * 高亮导入的归一化与日期工具（纯函数，零 Obsidian 依赖）：
 * 稳定哈希、书名/作者/正文归一化、相似度、Apple Cocoa 日期与本地时间格式化。
 */
import { IMPORT_STORAGE_TEXT } from "./import-storage-text";

const COCOA_EPOCH_SECONDS = 978307200;
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/** 64 位风格稳定哈希（两组 32 位 FNV-1a 变体拼接为 16 位十六进制）。 */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 15;
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/** 通用文本清理：NFKC、去零宽字符、统一换行、去首尾空白。 */
export function cleanText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/\r\n?/g, "\n")
    .replace(ZERO_WIDTH, "")
    .normalize("NFKC")
    .trim();
}

/** 保留原文标点的清理（仅统一换行、去零宽字符、去首尾空白），用于 quote/insight/书名等原文展示。 */
export function cleanRawText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/\r\n?/g, "\n")
    .replace(ZERO_WIDTH, "")
    .trim();
}

/** 单行文本清理：NFKC、统一中英文引号、压缩连续空白。 */
export function normalizeInlineText(value: unknown): string {
  return cleanText(value)
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[ \t\u00A0]+/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

/** 正文/quote 的基线匹配归一化：NFKC、空白压缩、统一引号、大小写折叠。 */
export function normalizeQuoteForMatch(value: unknown): string {
  return normalizeInlineText(value).toLowerCase();
}

/** 用于 sourceHash / 稳定 ID 的原文归一化（不随本地编辑变化）。 */
export function normalizeQuoteForKey(value: unknown): string {
  return normalizeQuoteForMatch(value);
}

/** 字符合集相似度（Dice 系数，0–1），用于位置重叠高亮的高相似判断。 */
export function quoteSimilarity(a: string, b: string): number {
  const left = normalizeQuoteForKey(a).replace(/\s+/g, "");
  const right = normalizeQuoteForKey(b).replace(/\s+/g, "");
  if (!left || !right) return 0;
  if (left === right) return 1;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (longer.includes(shorter) && shorter.length >= 6) return 1;
  const grams = (text: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (let i = 0; i < text.length - 1; i += 1) {
      const gram = text.slice(i, i + 2);
      map.set(gram, (map.get(gram) ?? 0) + 1);
    }
    return map;
  };
  const aGrams = grams(left);
  const bGrams = grams(right);
  if (aGrams.size === 0 || bGrams.size === 0) return 0;
  let overlap = 0;
  for (const [gram, count] of aGrams) {
    overlap += Math.min(count, bGrams.get(gram) ?? 0);
  }
  return (2 * overlap) / (left.length - 1 + (right.length - 1));
}

/** 归一化后是否互相包含（用于重叠高亮合并判定）。 */
export function quoteContains(a: string, b: string): boolean {
  const left = normalizeQuoteForKey(a).replace(/[\s\p{P}]+/gu, "");
  const right = normalizeQuoteForKey(b).replace(/[\s\p{P}]+/gu, "");
  if (!left || !right) return false;
  return left.includes(right) || right.includes(left);
}

/* ============================ 日期 ============================ */

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

export function isValidDate(date: Date): boolean {
  return date instanceof Date && !Number.isNaN(date.getTime());
}

/** 本地时区 `YYYY/MM/DD`。 */
export function formatSlashDateLocal(date: Date): string {
  const d = isValidDate(date) ? date : new Date();
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

/** 本地时区 `YYYY-MM-DD-HH-mm-ss`（摘抄文件名时间戳）。 */
export function formatFilenameTimestampLocal(date: Date): string {
  const d = isValidDate(date) ? date : new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
}

/** 本地时区 `YYYY/MM/DD HH:mm`（账本导入历史展示）。 */
export function formatRunTimeLocal(date: Date): string {
  const d = isValidDate(date) ? date : new Date();
  return `${formatSlashDateLocal(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Apple Books Core Data 的 Cocoa 2001 epoch 秒 → 本地时区 Date。
 * 缺失 / 非法 / 超出合理范围时回退 fallback（导入日）。
 */
export function parseCocoaDate(value: unknown, fallback: Date): { date: Date; fallbackUsed: boolean } {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return { date: fallback, fallbackUsed: true };
  }
  const ms = (numeric + COCOA_EPOCH_SECONDS) * 1000;
  if (!Number.isFinite(ms)) return { date: fallback, fallbackUsed: true };
  const date = new Date(ms);
  if (!isValidDate(date)) return { date: fallback, fallbackUsed: true };
  const year = date.getUTCFullYear();
  if (year < 2001 || year > 2200) return { date: fallback, fallbackUsed: true };
  return { date, fallbackUsed: false };
}

/* ============================ 书名 / 作者 ============================ */

/** 去掉首尾书名号/引号与空白（不改变内部文字）。 */
export function stripBookBrackets(title: unknown): string {
  return cleanText(title)
    .replace(/^[\s《「『【]+/u, "")
    .replace(/[\s》」』】]+$/u, "")
    .replace(/^["']+|["']+$/g, "")
    .trim();
}

/** 书名比较键：去《》、NFKC、全半角统一、去空白与标点符号、小写。 */
export function normalizeTitleBase(title: unknown): string {
  return stripBookBrackets(title)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[《》]/g, "")
    .replace(/[\p{P}\p{S}\s]/gu, "");
}

/**
 * 书名变体：完整标题、冒号/破折号前的主题名、去尾部括号丛书/副标题后缀。
 * 用于「《纳瓦尔宝典》 ↔ 《纳瓦尔宝典：财富与幸福指南》」这类带副标题全名的匹配。
 */
export function titleVariants(title: unknown): string[] {
  const base = stripBookBrackets(title);
  if (!base) return [];
  const rawCandidates: string[] = [];
  const addRaw = (value: string) => {
    const trimmed = value.trim();
    if (trimmed) rawCandidates.push(trimmed);
  };
  addRaw(base);

  const colonIndex = base.search(/[:：]/);
  if (colonIndex > 0) addRaw(base.slice(0, colonIndex));

  const dashParts = base.split(/\s*(?:——|—|–|--|\s-\s)\s*/u);
  for (const part of dashParts) addRaw(part);

  // 尾部括号后缀（如「（套装）」「(XXX 系列)」），可迭代剥离
  const queue = [...rawCandidates];
  for (let i = 0; i < queue.length; i += 1) {
    let current = queue[i];
    let stripped = current.replace(/\s*[（(\[【][^（）()\[\]【】]*[）)\]】]\s*$/u, "").trim();
    while (stripped && stripped !== current) {
      addRaw(stripped);
      queue.push(stripped);
      current = stripped;
      stripped = current.replace(/\s*[（(\[【][^（）()\[\]【】]*[）)\]】]\s*$/u, "").trim();
    }
  }

  const keys: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawCandidates) {
    const key = normalizeTitleBase(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

function isMostlyCjk(text: string): boolean {
  return /[\u3400-\u9FFF\uF900-\uFAFF]/u.test(text);
}

const CN_NUMERAL_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

function parseVolumeNumber(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  if (/^[0-9]+$/.test(text)) {
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  if (!/^[零〇一二两三四五六七八九十百千]+$/u.test(text)) return null;
  if (!/[十百千]/.test(text)) {
    // 无单位连续数字按位转换（一〇一=101、一零一=101）；多位前导零视为歧义保守拒绝
    if (text.length > 1 && /^[零〇]/u.test(text)) return null;
    let digits = "";
    for (const ch of text) {
      if (!(ch in CN_NUMERAL_DIGITS)) return null;
      digits += String(CN_NUMERAL_DIGITS[ch]);
    }
    return digits.length > 0 ? Number(digits) : null;
  }
  // 含十/百/千：仅接受结构明确的写法（十/十一/二十/一百零一/一百一十/一百一十一/一千零一/一千二百等）
  // 一百一、一千二、十十、百百、一〇十、一〇十一等歧义省略/重复单位/非法混写一律返回 null 转待确认
  const unitValue: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  let total = 0;
  let lastUnit = Number.POSITIVE_INFINITY;
  let index = 0;
  let sawAny = false;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "零" || ch === "〇") {
      if (!sawAny || index === 0 || index + 1 >= text.length) return null;
      if (!(text[index - 1] in unitValue)) return null;
      const next = text[index + 1];
      if (!(next in CN_NUMERAL_DIGITS) || CN_NUMERAL_DIGITS[next] <= 0) return null;
      const afterNext = text[index + 2];
      if (afterNext === undefined) {
        // 零后仅剩末位数字：只有跳过了更低数位（前一百/千）才合法（一百零一、一千零一）
        if (lastUnit <= 10) return null;
        total += CN_NUMERAL_DIGITS[next];
        index += 2;
        sawAny = true;
        continue;
      }
      if (afterNext in unitValue) {
        // 零后接「数字+单位」：必须跳过至少一个数位（一千零一十合法；一百零一十不合法）
        if (unitValue[afterNext] >= lastUnit / 10) return null;
        index += 1;
        continue;
      }
      return null;
    }
    if (ch in CN_NUMERAL_DIGITS) {
      const digit = CN_NUMERAL_DIGITS[ch];
      if (digit <= 0) return null;
      const next = text[index + 1];
      if (next && next in unitValue) {
        const unit = unitValue[next];
        if (unit >= lastUnit) return null;
        total += digit * unit;
        lastUnit = unit;
        index += 2;
        sawAny = true;
        continue;
      }
      if (!next) {
        // 末位裸数字只允许紧跟在十之后（十一、一百一十一）；一百一/一千二歧义拒绝
        if (lastUnit !== 10) return null;
        total += digit;
        index += 1;
        sawAny = true;
        continue;
      }
      return null;
    }
    if (ch in unitValue) {
      const unit = unitValue[ch];
      if (unit >= lastUnit) return null;
      if (unit === 10 && index === 0) {
        total += 10;
        lastUnit = 10;
        index += 1;
        sawAny = true;
        continue;
      }
      return null;
    }
    return null;
  }
  return sawAny ? total : null;
}

function stripTrailingBracketGroups(text: string): string {
  let current = text.trim();
  for (;;) {
    const match = /[（(\[【][^（）()\[\]【】]*[）)\]】]\s*$/u.exec(current);
    if (!match) return current;
    current = current.slice(0, match.index).trim();
  }
}

type BracketVolumeSpecial =
  | { kind: "key"; key: string; ambiguous: boolean }
  | null;

/** 识别结构化的方向卷次（上卷/卷上/上册/册上）与套装/范围表达（上中下、上、中、下、1-2、一至二）。 */
function analyzeStructuredVolumeContent(content: string): BracketVolumeSpecial {
  const text = content.normalize("NFKC").trim();
  if (!text) return null;
  // 多方向套装/卷次集合：上中下、上、中、下、上中下册、卷上中下
  const directionSet = /^(?:([部卷册集])\s*)?([上中下](?:\s*[、,，/／]?\s*[上中下])+)(?:\s*([部卷册集]))?$/u.exec(text);
  if (directionSet) {
    const directions = directionSet[2].replace(/[\s、,，/／]/gu, "");
    const unit = directionSet[3] ?? directionSet[1] ?? "";
    return { kind: "key", key: `?d:${directions}${unit}`, ambiguous: true };
  }
  // 卷次/套装范围：1-2、1~2、一-二、一至二、第1-2卷、卷一至卷二、1-2册
  const rangeVolume = /^(?:第?|卷|册)?\s*([0-9零〇一二两三四五六七八九十百千万亿兆廿卅卌]+)\s*([部卷册集])?\s*(?:[-–—~～至到])\s*(?:第?|卷|册)?\s*([0-9零〇一二两三四五六七八九十百千万亿兆廿卅卌]+)\s*([部卷册集])?$/u.exec(text);
  if (rangeVolume) {
    return { kind: "key", key: `?range:${normalizeTitleBase(text)}`, ambiguous: true };
  }
  // 单方向+单位：上卷 / 卷上 / 上册 / 册上
  const directionWithUnit = /^(?:([上中下])\s*([部卷册集])|([部卷册集])\s*([上中下]))$/u.exec(text);
  if (directionWithUnit) {
    const direction = directionWithUnit[1] ?? directionWithUnit[4] ?? "";
    const unit = directionWithUnit[2] ?? directionWithUnit[3] ?? "";
    return { kind: "key", key: `d:${direction}${unit}`, ambiguous: false };
  }
  // 裸方向：上/中/下
  const bareDirection = /^([上中下])$/u.exec(text);
  if (bareDirection) return { kind: "key", key: `d:${bareDirection[1]}`, ambiguous: false };
  return null;
}

/**
 * 统一分析疑似卷号片段：
 * - 保留显式分卷单位（部/卷/册/集）与数字归一（v:101卷、v:11部）
 * - 扩大疑似片段识别（阿拉伯数字+中文单位混写、亿/兆等未支持单位、缺位/重复/逆序等）
 * - 任何无法严格解析的疑似卷号均标记 ambiguous，供完整标题相等/强等价判定保守拒绝
 */
function analyzeTitleVolumes(title: unknown): { keys: string[]; ambiguous: boolean } {
  const raw = cleanText(title).normalize("NFKC");
  const keys = new Set<string>();
  let ambiguous = false;
  if (!raw) return { keys: [], ambiguous: false };
  const numeralPattern = "[0-9零〇一二两三四五六七八九十百千万亿兆廿卅卌]+";
  const record = (numeralRaw: string, unit: string) => {
    const parsed = parseVolumeNumber(numeralRaw);
    if (parsed === null) {
      ambiguous = true;
      keys.add(`?v:${numeralRaw}${unit}`);
      return;
    }
    keys.add(`v:${parsed}${unit}`);
  };

  // 第X部/卷/册/集（含混写、未支持单位等）
  for (const match of raw.matchAll(new RegExp(`第\\s*(${numeralPattern})\\s*([部卷册集])`, "gu"))) {
    record(match[1], match[2]);
  }
  // 卷X/册X（保留显式单位）
  for (const match of raw.matchAll(new RegExp(`([卷册])\\s*(${numeralPattern})`, "gu"))) {
    record(match[2], match[1]);
  }
  // 括号内完整疑似卷号/方向/范围片段（含无「第」的 1百卷、第101卷、第一亿卷、101、一百一、卷上、上中下、1-2 等）
  for (const match of raw.matchAll(/[（(\[【]\s*([^（）()\[\]【】]+?)\s*[）)\]】]/gu)) {
    const content = match[1].trim();
    if (!content) continue;
    const structured = analyzeStructuredVolumeContent(content);
    if (structured) {
      if (structured.ambiguous) ambiguous = true;
      keys.add(structured.key);
      continue;
    }
    const bracketVolume = new RegExp(`^第?\\s*(${numeralPattern})\\s*([部卷册集])?$`, "u").exec(content);
    if (bracketVolume) {
      record(bracketVolume[1], bracketVolume[2] ?? "");
    }
  }
  // 非括号方向表达：上卷/卷上/上册/册上（含单位与方向层级）
  for (const match of raw.matchAll(/([上中下])\s*([部卷册集])/gu)) {
    keys.add(`d:${match[1]}${match[2]}`);
  }
  for (const match of raw.matchAll(/([部卷册集])\s*([上中下])/gu)) {
    keys.add(`d:${match[2]}${match[1]}`);
  }
  // 非括号孤立方向：上/中/下
  for (const match of raw.matchAll(/(?:^|[\s·])([上中下])(?=$|[\s·])/gu)) {
    keys.add(`d:${match[1]}`);
  }
  // 非括号套装/范围表达：上中下、上、中、下、1-2、一至二
  for (const match of raw.matchAll(/(?:^|[\s·])(?:([部卷册集])\s*)?([上中下](?:\s*[、,，/／]?\s*[上中下])+)(?:\s*([部卷册集]))?(?=$|[\s·])/gu)) {
    ambiguous = true;
    const directions = match[2].replace(/[\s、,，/／]/gu, "");
    keys.add(`?d:${directions}${match[3] ?? match[1] ?? ""}`);
  }
  for (const match of raw.matchAll(/(?:^|[\s·])(?:第?|卷|册)?\s*([0-9零〇一二两三四五六七八九十百千万亿兆廿卅卌]+)\s*([部卷册集])?\s*(?:[-–—~～至到])\s*(?:第?|卷|册)?\s*([0-9零〇一二两三四五六七八九十百千万亿兆廿卅卌]+)\s*([部卷册集])?(?=$|[\s·])/gu)) {
    ambiguous = true;
    keys.add(`?range:${normalizeTitleBase(match[0].trim())}`);
  }
  // vol/part/book 英文写法
  for (const match of raw.matchAll(/\b(vol(?:ume)?|part|book)\s*\.?\s*([0-9ivx]+)\b/giu)) {
    keys.add(`${match[1].toLowerCase()}${match[2].toLowerCase()}`);
  }
  // 任意位置「数字片段+分卷单位」若无法严格解析，同样标记歧义（不依赖问号键）
  for (const match of raw.matchAll(new RegExp(`(${numeralPattern})\\s*([部卷册集])`, "gu"))) {
    if (parseVolumeNumber(match[1]) === null) {
      ambiguous = true;
      keys.add(`?v:${match[1]}${match[2]}`);
    }
  }
  return { keys: [...keys].sort(), ambiguous };
}

/** 提取互斥卷号（保留显式单位；不确定项以 ?v: 保留原串）。 */
export function extractTitleVolumeKeys(title: unknown): string[] {
  return analyzeTitleVolumes(title).keys;
}

function titleMainKey(title: unknown): string {
  const base = cleanText(title).normalize("NFKC").trim();
  if (!base) return "";
  const withoutBrackets = stripTrailingBracketGroups(stripBookBrackets(base));
  const separator = /[:：]|(?:——|—|–|--|\s-\s)/u.exec(withoutBrackets);
  const main = separator && separator.index > 0 ? withoutBrackets.slice(0, separator.index) : withoutBrackets;
  return normalizeTitleBase(main);
}

function titleSubtitleKey(title: unknown): string {
  const raw = stripBookBrackets(title).normalize("NFKC").trim();
  if (!raw) return "";
  const separator = /[:：]|(?:——|—|–|--|\s-\s)/u.exec(raw);
  if (!separator || separator.index <= 0) return "";
  const tail = raw.slice(separator.index + separator[0].length);
  return normalizeTitleBase(stripTrailingBracketGroups(tail));
}

function normalizeBracketContent(content: string): string {
  const trimmed = content.normalize("NFKC").trim();
  const structured = analyzeStructuredVolumeContent(trimmed);
  if (structured) return structured.key;
  const numbered = /^第?\s*([0-9零〇一二两三四五六七八九十百千万亿兆廿卅卌]+)\s*([部卷册集])?$/u.exec(trimmed);
  if (numbered) {
    const parsed = parseVolumeNumber(numbered[1]);
    if (parsed !== null) return `v:${parsed}${numbered[2] ?? ""}`;
    return `?${normalizeTitleBase(trimmed)}`;
  }
  return normalizeTitleBase(trimmed);
}

function trailingBracketContents(title: unknown): string[] {
  let current = stripBookBrackets(title).normalize("NFKC").trim();
  const contents: string[] = [];
  for (;;) {
    const match = /[（(\[【]([^（）()\[\]【】]*)[）)\]】]\s*$/u.exec(current);
    if (!match) break;
    const content = normalizeBracketContent(match[1]);
    if (content) contents.unshift(content);
    current = current.slice(0, match.index).trim();
  }
  return contents;
}

function hasAmbiguousTitleVolume(title: unknown): boolean {
  return analyzeTitleVolumes(title).ambiguous;
}

function titlesStronglyEquivalent(a: unknown, b: unknown): boolean {
  if (hasAmbiguousTitleVolume(a) || hasAmbiguousTitleVolume(b)) return false;
  const mainA = titleMainKey(a);
  const mainB = titleMainKey(b);
  if (!mainA || !mainB || mainA !== mainB) return false;
  const va = extractTitleVolumeKeys(a);
  const vb = extractTitleVolumeKeys(b);
  if (va.length === 0 && vb.length === 0) {
    // 无卷号：继续检查括注/副标题
  } else if (va.length === 0 || vb.length === 0) {
    return false;
  } else if (va.join("|") !== vb.join("|")) {
    return false;
  }
  const ba = trailingBracketContents(a);
  const bb = trailingBracketContents(b);
  // 单侧普通括号后缀（年份/版次/周年/榜单/套装/修订版等）不触发冲突；
  // 明确分卷单位/歧义已由 analyzeTitleVolumes 在卷号键与 ambiguous 中处理。
  if (ba.length > 0 && bb.length > 0 && ba.join("|") !== bb.join("|")) return false;
  const sa = titleSubtitleKey(a);
  const sb = titleSubtitleKey(b);
  if (sa && sb && sa !== sb) return false;
  return true;
}

/**
 * 两个书名的匹配强度：
 * 3 = 完整标题相等；2 = 强等价（仅单侧明确副标题/非卷号括号后缀等，且无冲突卷号/不同实质副标题）；
 * 1 = 弱匹配（普通前缀续字、互斥卷号、双方不同实质副标题等，仅作为待确认候选，不自动归属）；0 = 不匹配。
 */
export function matchTitleStrength(a: unknown, b: unknown): 0 | 1 | 2 | 3 {
  const av = titleVariants(a);
  const bv = titleVariants(b);
  if (av.length === 0 || bv.length === 0) return 0;
  const ambiguousVolume = hasAmbiguousTitleVolume(a) || hasAmbiguousTitleVolume(b);
  if (!ambiguousVolume && av[0] === bv[0]) return 3;
  let sharedVariant = false;
  for (const x of av) {
    for (const y of bv) {
      if (x === y) sharedVariant = true;
    }
  }
  if (sharedVariant && !ambiguousVolume && titlesStronglyEquivalent(a, b)) return 2;
  for (const x of av) {
    for (const y of bv) {
      if (x === y) return 1;
      const shorter = x.length <= y.length ? x : y;
      const longer = x.length <= y.length ? y : x;
      const minLength = isMostlyCjk(shorter) ? 2 : 4;
      if (shorter.length >= minLength && longer.startsWith(shorter)) return 1;
    }
  }
  return 0;
}

/** 拆分作者字符串（逗号、顿号、分号、斜杠、&、and）。 */
export function splitAuthorRaw(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((item) => splitAuthorRaw(item));
  }
  return cleanText(raw)
    .split(/(?:\s*,|\s*，|\s*;|\s*；|\s*\/|\s*&|\s+and\s+|\s*、)\s*/i)
    .map((item) => item.trim())
    .filter(Boolean);
}

const UNKNOWN_AUTHOR_WORDS = /^(?:unknown|未知|未知作者|匿名|佚名|n\/a|na|none|null|-|—)$/i;

/**
 * 冻结的持久化 ID 用作者归一化（必须与 main 基线完全一致）：
 * 仅去掉开头国籍括号、空白后的角色后缀、Unknown 占位与标点，绝不用于匹配提示。
 */
export function normalizeAuthorNameBaseline(raw: unknown): string {
  let text = cleanText(raw);
  if (!text) return "";
  if (UNKNOWN_AUTHOR_WORDS.test(text)) return "";
  text = text.replace(/^[\s]*[\[(（【][^\]）)】]{1,8}[\])）】][\s]*/u, "");
  text = text.replace(/^[\s]*[\[(（【][^\]）)】]{1,8}[\])）】][\s]*/u, "");
  text = text.replace(/[\s]+(?:编著|著|译|编)$/u, "");
  text = text.replace(/unknown/gi, "").replace(/未知作者?|匿名|佚名/gu, "");
  text = text.replace(/[·•．.'"`]/g, "").replace(/[\p{P}\p{S}\s]/gu, "").toLowerCase();
  return text;
}

/** 去掉作者名中的括号内容（国籍、英文原名/译名、译者等）与明确角色标记（需分隔符，避免截断“张译”）。 */
function stripAuthorDecorations(raw: unknown): string {
  return cleanText(raw)
    .replace(/[\(（\[【][^\)）\]】]*[\)）\]】]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/[\s·,，、]+(?:编著|著|译|编)$/u, "")
    .trim();
}

/** 作者名归一化：去掉全部括号内容、Unknown 占位与分隔标点、大小写折叠。 */
export function normalizeAuthorName(raw: unknown): string {
  let text = cleanText(raw);
  if (!text) return "";
  if (UNKNOWN_AUTHOR_WORDS.test(text)) return "";
  text = stripAuthorDecorations(text);
  text = text.replace(/unknown/gi, "").replace(/未知作者?|匿名|佚名/gu, "");
  text = text.replace(/[·•．.'"`]/g, "").replace(/[\p{P}\p{S}\s]/gu, "").toLowerCase();
  return text;
}

/** 作者兼容键集合（额外生成忽略英文名的单字母缩写变体）。 */
export function authorKeys(raw: unknown): string[] {
  const text = stripAuthorDecorations(raw)
    .replace(/unknown/gi, "")
    .replace(/未知作者?|匿名|佚名/gu, "");
  const keys = new Set<string>();
  const full = normalizeAuthorName(text);
  if (full) keys.add(full);
  // 英文名去掉单字母中间名缩写：David D. Burns → davidburns
  const tokens = text.split(/[\s,，;；/&、]+|(?:\s+and\s+)/i).map((t) => t.replace(/[\p{P}\p{S}]/gu, "").toLowerCase()).filter(Boolean);
  if (tokens.length > 1) {
    const meaningful = tokens.filter((token) => token.length > 1);
    if (meaningful.length > 0) keys.add(meaningful.join(""));
  }
  return [...keys];
}

export type AuthorCompatibility = "compatible" | "conflict" | "missing";

/** 来源作者与书架作者集合比较：共享至少一个归一化作者即兼容。 */
export function compareAuthors(sourceAuthorRaw: unknown, bookAuthors: readonly unknown[]): AuthorCompatibility {
  const sourceAuthors = splitAuthorRaw(sourceAuthorRaw);
  const sourceKeys = sourceAuthors.flatMap((name) => authorKeys(name));
  const bookKeys = bookAuthors.flatMap((author) => splitAuthorRaw(author)).flatMap((name) => authorKeys(name));
  if (sourceKeys.length === 0 || bookKeys.length === 0) return "missing";
  for (const sourceKey of sourceKeys) {
    for (const bookKey of bookKeys) {
      if (sourceKey === bookKey) return "compatible";
      const shorter = sourceKey.length <= bookKey.length ? sourceKey : bookKey;
      const longer = sourceKey.length <= bookKey.length ? bookKey : sourceKey;
      const minLength = /[\u3400-\u9FFF]/u.test(shorter) ? 2 : 4;
      if (shorter.length >= minLength && longer.includes(shorter)) return "compatible";
    }
  }
  return "conflict";
}

/** 作者字符串列表（用于新建书籍）。 */
export function normalizeAuthorList(raw: unknown): string[] {
  const list = splitAuthorRaw(raw);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of list) {
    // 持久化用户确认的原姓名：只做文本清理与 Unknown 占位过滤，角色标记仅在匹配副本去掉
    const cleaned = cleanText(name).trim();
    if (!cleaned || UNKNOWN_AUTHOR_WORDS.test(cleaned)) continue;
    const key = normalizeAuthorName(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

/** 截断摘要（预览 / 墓碑展示，不暴露过长正文）。 */
export function summarizeQuote(quote: string | null | undefined, maxLength = 84): string {
  const clean = normalizeInlineText(quote);
  if (!clean) return IMPORT_STORAGE_TEXT.emptyQuotePreview;
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength)}…`;
}
