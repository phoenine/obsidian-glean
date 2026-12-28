/**
 * 心情配色纯逻辑（与 DOM / Obsidian 无关，便于 Node 测试）：
 * - 默认 5 种心情沿用定稿方案 A 的色点（以 styles.css 原 dot token 为准）；
 * - 自定义心情按配置色派生浅/深色主题可读配色（背景 / 边框 / 文字 / 色点）；
 * - 未配置或旧数据遗留的自定义心情使用稳定、可读、不与默认/已配置色碰撞的自动配色；
 * - 所有进入样式或持久化的颜色都经过严格 #RGB/#RRGGBB 校验，避免任意 CSS / HTML 注入。
 */
import type { Excerpt } from "../types";
import { t } from "../i18n";

export type MoodTheme = "light" | "dark";

export interface MoodPalette {
  /** 色点 / 进度条主色（合法 hex）。 */
  dot: string;
  /** 卡片 / 胶囊 / 预览背景（合法 hex）。 */
  bg: string;
  /** 边框颜色（合法 hex）。 */
  border: string;
  /** 文字颜色（在卡片底与主题底上均达 WCAG AA，合法 hex）。 */
  text: string;
}

export interface MoodPalettePair {
  light: MoodPalette;
  dark: MoodPalette;
}

export interface MoodColorOption {
  name: string;
  color: string;
}

/** 默认 5 种心情的定稿色点（与 styles.css 原有 --mood-*-dot 浅色 token 一致）。 */
export const DEFAULT_MOOD_COLORS: Readonly<Record<string, string>> = Object.freeze({
  "冷静": "#3e84e6",
  "警醒": "#e35c5c",
  "成长": "#d9941e",
  "认知": "#9b62cc",
  "治愈": "#269ea1"
});

/** 默认 5 种心情名称（保持定稿顺序）。 */
export const DEFAULT_MOOD_NAMES: readonly string[] = Object.freeze(["冷静", "警醒", "成长", "认知", "治愈"]);

/**
 * 未配置 / 旧数据遗留自定义心情的确定性自动色板：
 * 与默认 5 色相区分（玫粉 / 靛蓝 / 翡翠 / 橄榄 / 檀棕 / 紫红 / 赤陶 / 湖蓝 / 草绿）。
 */
export const CUSTOM_MOOD_PALETTE: readonly string[] = Object.freeze([
  "#c94f8a",
  "#5468d4",
  "#2f9e6e",
  "#7d9a2f",
  "#a9713f",
  "#b84fb0",
  "#d15a3f",
  "#3f8fb0",
  "#58a65c"
]);

/** 设置页预设色板：默认 5 色 + 自动备用色板（去重）。 */
export const MOOD_COLOR_SWATCHES: readonly string[] = Object.freeze(
  Array.from(new Set([...DEFAULT_MOOD_NAMES.map((name) => DEFAULT_MOOD_COLORS[name]), ...CUSTOM_MOOD_PALETTE]))
);

/** 未设心情（无 mood）的统计色点，沿用原 --mood-unset-dot 浅/深色 token。 */
export const UNSET_MOOD_DOT_LIGHT = "#aab6ac";
export const UNSET_MOOD_DOT_DARK = "#657467";

const LIGHT_BG_BASE = "#ffffff";
const LIGHT_BORDER_BASE = "#f4f6f4";
const LIGHT_PAGE_BASE = "#fbfcf8";
const DARK_BG_BASE = "#222923";
const DARK_BORDER_BASE = "#2b332d";
/** 文字/深色色点目标对比度略高于 WCAG AA 4.5，抵消量化取整误差。 */
const TARGET_TEXT_CONTRAST = 4.6;
const TARGET_DARK_DOT_CONTRAST = 4.5;

/** 默认 5 色在浅色主题下的定稿配色（由原 styles.css color-mix 折算为等价 hex）。 */
const DEFAULT_LIGHT_PALETTES: Readonly<Record<string, MoodPalette>> = Object.freeze({
  "冷静": { dot: "#3e84e6", bg: "#ecf3fe", border: "#c2d9f3", text: "#245ca8" },
  "警醒": { dot: "#e35c5c", bg: "#feefef", border: "#f3cdcb", text: "#b83333" },
  "成长": { dot: "#d9941e", bg: "#fdf4e3", border: "#eed7ad", text: "#8f5407" },
  "认知": { dot: "#9b62cc", bg: "#f5eefb", border: "#dbc9ea", text: "#6e389c" },
  "治愈": { dot: "#269ea1", bg: "#e7f6f6", border: "#b7e1e1", text: "#166c6f" }
});

/** 默认 5 色在深色主题下的定稿配色（由原 styles.css color-mix 折算为等价 hex）。 */
const DEFAULT_DARK_PALETTES: Readonly<Record<string, MoodPalette>> = Object.freeze({
  "冷静": { dot: "#74b0fc", bg: "#2a3940", border: "#3c5771", text: "#96c5ff" },
  "警醒": { dot: "#f78585", bg: "#41332e", border: "#734743", text: "#ffa3a3" },
  "成长": { dot: "#f0b751", bg: "#413b25", border: "#735a2e", text: "#f7ca74" },
  "认知": { dot: "#c694ed", bg: "#3a3643", border: "#624f74", text: "#dab2f7" },
  "治愈": { dot: "#5cccd0", bg: "#263d38", border: "#305f5d", text: "#8ce2e6" }
});

interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** 严格校验并归一化 #RGB / #RRGGBB 为小写 #rrggbb；非法输入返回 null。 */
export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return null;
  const raw = match[1];
  const expanded = raw.length === 3 ? raw.split("").map((char) => char + char).join("") : raw;
  return `#${expanded.toLowerCase()}`;
}

export function isValidHexColor(value: unknown): boolean {
  return normalizeHexColor(value) !== null;
}

function parseRgb(hex: string): Rgb {
  const normalized = normalizeHexColor(hex);
  if (!normalized) throw new RangeError(`Invalid hex color: ${String(hex)}`);
  return {
    r: parseInt(normalized.slice(1, 3), 16),
    g: parseInt(normalized.slice(3, 5), 16),
    b: parseInt(normalized.slice(5, 7), 16)
  };
}

function rgbToHex(rgb: Rgb): string {
  const toHex = (value: number): string => {
    const clamped = Math.min(255, Math.max(0, Math.round(value)));
    return clamped.toString(16).padStart(2, "0");
  };
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

/** 按权重混合两个合法 hex 颜色：weightA 为第一个颜色的占比（0–1）。 */
export function mixHexColors(colorA: string, colorB: string, weightA: number): string {
  const a = parseRgb(colorA);
  const b = parseRgb(colorB);
  const weight = Math.min(1, Math.max(0, weightA));
  return rgbToHex({
    r: a.r * weight + b.r * (1 - weight),
    g: a.g * weight + b.g * (1 - weight),
    b: a.b * weight + b.b * (1 - weight)
  });
}

function relativeLuminance(hex: string): number {
  const rgb = parseRgb(hex);
  const channel = (value: number): number => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

/** WCAG 2.x 对比度（1–21）。非法颜色会抛 RangeError。 */
export function contrastRatio(foreground: string, background: string): number {
  const fg = normalizeHexColor(foreground);
  const bg = normalizeHexColor(background);
  if (!fg || !bg) throw new RangeError(`Invalid hex color for contrast ratio: ${String(foreground)} / ${String(background)}`);
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function meetsContrast(color: string, backgrounds: readonly string[], target: number): boolean {
  return backgrounds.every((background) => contrastRatio(color, background) >= target);
}

/** 通过向黑色混合逐步压暗，得到在所有给定浅色底上达标的文字色。 */
function readableTextOnLight(accent: string, backgrounds: readonly string[]): string {
  if (meetsContrast(accent, backgrounds, TARGET_TEXT_CONTRAST)) return accent;
  for (let step = 1; step <= 50; step += 1) {
    const candidate = mixHexColors(accent, "#000000", 1 - step / 50);
    if (meetsContrast(candidate, backgrounds, TARGET_TEXT_CONTRAST)) return candidate;
  }
  return "#000000";
}

/** 通过向白色混合逐步提亮，得到在所有给定深色底上达标的文字 / 色点。 */
function lightenForDark(accent: string, backgrounds: readonly string[], target: number): string {
  if (meetsContrast(accent, backgrounds, target)) return accent;
  for (let step = 1; step <= 50; step += 1) {
    const candidate = mixHexColors(accent, "#ffffff", 1 - step / 50);
    if (meetsContrast(candidate, backgrounds, target)) return candidate;
  }
  return "#ffffff";
}

/** 根据任意合法主色派生指定主题的可读配色（背景/边框/文字/色点）。 */
export function deriveMoodPalette(color: string, theme: MoodTheme): MoodPalette {
  const normalized = normalizeHexColor(color);
  if (!normalized) throw new RangeError(`Invalid mood color: ${String(color)}`);
  if (theme === "light") {
    const bg = mixHexColors(normalized, LIGHT_BG_BASE, 0.12);
    const border = mixHexColors(normalized, LIGHT_BORDER_BASE, 0.32);
    const text = readableTextOnLight(normalized, [bg, LIGHT_BG_BASE, LIGHT_PAGE_BASE]);
    return { dot: normalized, bg, border, text };
  }
  const bg = mixHexColors(normalized, DARK_BG_BASE, 0.15);
  const border = mixHexColors(normalized, DARK_BORDER_BASE, 0.36);
  const dot = lightenForDark(normalized, [DARK_BG_BASE], TARGET_DARK_DOT_CONTRAST);
  const text = lightenForDark(normalized, [bg, DARK_BG_BASE], TARGET_TEXT_CONTRAST);
  return { dot, bg, border, text };
}

/** 取某心情的浅/深色完整配色；默认 5 色的定稿色保持与原 CSS token 一致。 */
export function getMoodPalettePair(mood: string, color: string): MoodPalettePair {
  const name = String(mood ?? "").trim();
  const normalized = normalizeHexColor(color) ?? normalizeHexColor(DEFAULT_MOOD_COLORS[name]) ?? "#3e84e6";
  const defaultColor = normalizeHexColor(DEFAULT_MOOD_COLORS[name]);
  if (defaultColor && normalized === defaultColor && DEFAULT_LIGHT_PALETTES[name] && DEFAULT_DARK_PALETTES[name]) {
    const light = DEFAULT_LIGHT_PALETTES[name];
    const dark = DEFAULT_DARK_PALETTES[name];
    return { light: { ...light }, dark: { ...dark } };
  }
  return {
    light: deriveMoodPalette(normalized, "light"),
    dark: deriveMoodPalette(normalized, "dark")
  };
}

/** 仅凭配置色取配色（设置页预览等没有稳定心情名的场景）。 */
export function getMoodPalettePairForColor(color: string): MoodPalettePair {
  const normalized = normalizeHexColor(color) ?? "#3e84e6";
  return {
    light: deriveMoodPalette(normalized, "light"),
    dark: deriveMoodPalette(normalized, "dark")
  };
}

/** 生成可直接写入元素 style 的 CSS 自定义属性（全部值为严格校验 hex）。 */
export function moodPaletteStyleVars(palette: MoodPalettePair): Record<string, string> {
  return {
    "--zz-mood-light-dot": palette.light.dot,
    "--zz-mood-light-bg": palette.light.bg,
    "--zz-mood-light-border": palette.light.border,
    "--zz-mood-light-text": palette.light.text,
    "--zz-mood-dark-dot": palette.dark.dot,
    "--zz-mood-dark-bg": palette.dark.bg,
    "--zz-mood-dark-border": palette.dark.border,
    "--zz-mood-dark-text": palette.dark.text
  };
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function defineOwnValue<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

function lookupColorEntry(
  moodColors: Readonly<Record<string, string>> | undefined,
  name: string
): unknown {
  if (!moodColors || typeof moodColors !== "object" || !hasOwn(moodColors, name)) return undefined;
  return moodColors[name];
}

function hashMoodName(name: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index += 1) {
    hash ^= name.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const h = ((hue % 360) + 360) % 360 / 360;
  const s = Math.min(1, Math.max(0, saturation));
  const l = Math.min(1, Math.max(0, lightness));
  const hueToRgb = (p: number, q: number, t: number): number => {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  let r = l;
  let g = l;
  let b = l;
  if (s !== 0) {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hueToRgb(p, q, h + 1 / 3);
    g = hueToRgb(p, q, h);
    b = hueToRgb(p, q, h - 1 / 3);
  }
  return rgbToHex({ r: r * 255, g: g * 255, b: b * 255 });
}

/** 自动色板耗尽时的兜底：按名称哈希在色相环上确定性取色并避让已占用颜色。 */
function autoMoodFallbackColor(name: string, used: ReadonlySet<string>): string {
  const hash = hashMoodName(name);
  const baseHue = hash % 360;
  const saturation = 0.52 + ((hash >>> 9) % 16) / 100;
  const lightness = 0.4 + ((hash >>> 15) % 10) / 100;
  for (let step = 0; step < 360; step += 1) {
    const candidate = hslToHex(baseHue + step * 17, saturation, lightness);
    if (!used.has(candidate)) return candidate;
  }
  return "#64748b";
}

/** 未配置自定义心情的确定性自动色：避开默认色与已占用颜色，可读且稳定。 */
export function autoMoodColor(mood: string, usedColors: readonly string[] = []): string {
  const name = String(mood ?? "").trim();
  const used = new Set<string>();
  for (const color of usedColors) {
    const normalized = normalizeHexColor(color);
    if (normalized) used.add(normalized);
  }
  for (const defaultColor of Object.values(DEFAULT_MOOD_COLORS)) used.add(defaultColor);
  const start = hashMoodName(name) % CUSTOM_MOOD_PALETTE.length;
  for (let offset = 0; offset < CUSTOM_MOOD_PALETTE.length; offset += 1) {
    const candidate = CUSTOM_MOOD_PALETTE[(start + offset) % CUSTOM_MOOD_PALETTE.length];
    if (!used.has(candidate)) return candidate;
  }
  return autoMoodFallbackColor(name, used);
}

/**
 * 批量解析心情颜色：配置色优先，其次默认 5 色，其余使用确定性自动色；
 * 自动色会避开已配置/已分配颜色，且未配置心情按名称规范排序后统一分配，
 * 因此结果只取决于「名称集合 + 配置色」，与输入顺序无关，保证同一组心情内不撞色且稳定。
 */
export function resolveMoodColors(
  moods: readonly string[],
  moodColors?: Readonly<Record<string, string>>
): Record<string, string> {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const mood of moods) {
    const name = String(mood ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  const used: string[] = [];
  for (const value of Object.values(moodColors ?? {})) {
    const normalized = normalizeHexColor(value);
    if (normalized && !used.includes(normalized)) used.push(normalized);
  }
  for (const defaultColor of Object.values(DEFAULT_MOOD_COLORS)) {
    if (!used.includes(defaultColor)) used.push(defaultColor);
  }
  const resolved = new Map<string, string>();
  const pending: string[] = [];
  for (const name of names) {
    const configured = normalizeHexColor(lookupColorEntry(moodColors, name));
    if (configured) {
      resolved.set(name, configured);
      continue;
    }
    const defaultColor = normalizeHexColor(DEFAULT_MOOD_COLORS[name]);
    if (defaultColor) {
      resolved.set(name, defaultColor);
      continue;
    }
    pending.push(name);
  }
  const assigned = new Map<string, string>();
  const sortedPending = [...pending].sort(compareMoodNames);
  for (const name of sortedPending) {
    const auto = autoMoodColor(name, used);
    assigned.set(name, auto);
    used.push(auto);
  }
  const result: Record<string, string> = {};
  for (const name of names) {
    const color = resolved.get(name) ?? assigned.get(name);
    if (color) defineOwnValue(result, name, color);
  }
  return result;
}

function compareMoodNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * 一次性解析一组心情的完整浅/深色配色映射：
 * 所有渲染消费点（卡片/详情/标题/聚合/统计/快切条）共用同一份解析结果，
 * 避免单名称解析与批量避让撞色产生不一致。
 */
export function buildMoodPaletteMap(
  moodNames: readonly string[],
  moodColors?: Readonly<Record<string, string>>
): Record<string, MoodPalettePair> {
  const resolved = resolveMoodColors(moodNames, moodColors);
  const map: Record<string, MoodPalettePair> = {};
  for (const name of Object.keys(resolved)) {
    defineOwnValue(map, name, getMoodPalettePair(name, resolved[name]));
  }
  return map;
}

/** 从统一配色映射读取某心情配色；未设置/不存在返回 null。 */
export function lookupMoodPalette(
  paletteMap: Readonly<Record<string, MoodPalettePair>> | null | undefined,
  mood: string | null | undefined
): MoodPalettePair | null {
  const name = String(mood ?? "").trim();
  if (!name || !paletteMap || typeof paletteMap !== "object") return null;
  if (!hasOwn(paletteMap, name)) return null;
  return paletteMap[name] ?? null;
}

/** 单名称兜底解析颜色（无全量数据上下文；数据渲染请统一使用 buildMoodPaletteMap / resolveMoodPaletteMap）。 */
export function resolveMoodColor(
  mood: string | null | undefined,
  moodColors?: Readonly<Record<string, string>>
): string {
  const name = String(mood ?? "").trim();
  if (!name) return CUSTOM_MOOD_PALETTE[0];
  const resolved = resolveMoodColors([name], moodColors);
  return resolved[name] ?? autoMoodColor(name, Object.values(moodColors ?? {}));
}

/** 取某心情的完整配色（配置色优先，旧数据自定义心情自动配色）。 */
export function getMoodPalettePairForMood(
  mood: string | null | undefined,
  moodColors?: Readonly<Record<string, string>>
): MoodPalettePair {
  const name = String(mood ?? "").trim();
  const color = resolveMoodColor(name, moodColors);
  return getMoodPalettePair(name, color);
}

/** 设置页：从 settings 构造可编辑行（名称 + 已解析颜色）。 */
export function moodOptionsFromSettings(
  moods: readonly string[],
  moodColors?: Readonly<Record<string, string>>
): MoodColorOption[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const mood of moods) {
    const name = String(mood ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  if (names.length === 0) return defaultMoodOptions();
  const resolved = resolveMoodColors(names, moodColors);
  return names.map((name) => ({ name, color: resolved[name] }));
}

/** 默认心情编辑行（定稿方案 A）。 */
export function defaultMoodOptions(): MoodColorOption[] {
  return DEFAULT_MOOD_NAMES.map((name) => ({ name, color: DEFAULT_MOOD_COLORS[name] }));
}

/** 校验设置页心情行：空名称 / 重复名称 / 非法颜色均不通过。 */
export interface MoodRowValidation {
  ok: boolean;
  rowErrors: string[];
  generalError: string | null;
  options: MoodColorOption[];
}

export function validateMoodRows(rows: readonly { name: string; color: string }[]): MoodRowValidation {
  if (rows.length === 0) {
    return { ok: false, rowErrors: [], generalError: t("settings.mood.errAtLeastOne"), options: [] };
  }
  const trimmed = rows.map((row) => row.name.trim());
  const counts = new Map<string, number>();
  for (const name of trimmed) {
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const rowErrors = rows.map((row, index) => {
    const name = trimmed[index];
    const nameError = !name
      ? t("settings.mood.errEmptyName")
      : (counts.get(name) ?? 0) > 1
        ? t("settings.mood.errDuplicateName", { name })
        : "";
    const colorError = normalizeHexColor(row.color) ? "" : t("settings.mood.hexError");
    return [nameError, colorError].filter(Boolean).join(t("settings.mood.errSeparator"));
  });
  const ok = rowErrors.every((error) => error === "");
  const options = rows.map((row, index) => ({
    name: trimmed[index],
    color: normalizeHexColor(row.color) ?? resolveMoodColor(trimmed[index], {})
  }));
  return { ok, rowErrors, generalError: null, options };
}

/** 把编辑行归一化为 settings.moodColors 可读映射（仅保留当前配置项）。 */
export function buildMoodColorsRecord(options: readonly MoodColorOption[]): Record<string, string> {
  return Object.fromEntries(
    options.map((option) => {
      const name = option.name.trim();
      const color = normalizeHexColor(option.color) ?? resolveMoodColor(name, {});
      return [name, color];
    })
  );
}

/** 设置页「添加心情」默认名称：避免与现有名称重复。 */
export function suggestMoodName(existingNames: readonly string[]): string {
  const used = new Set(existingNames.map((name) => String(name ?? "").trim()).filter(Boolean));
  if (!used.has("新心情")) return "新心情";
  for (let index = 2; index <= 9999; index += 1) {
    const candidate = `新心情 ${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return "新心情 10000";
}

/** 设置页新手势的默认配色：优先用自动色板中未占用的颜色。 */
export function suggestMoodColor(moodName: string, usedColors: readonly string[]): string {
  return autoMoodColor(moodName, usedColors);
}

/** 供测试/调用方检查：从 excerpt 列表提取出现过的自定义心情名（去重、保持出现顺序）。 */
export function collectDataCustomMoods(configuredMoods: readonly string[], excerpts: readonly Excerpt[]): string[] {
  const configured = new Set(configuredMoods.map((mood) => mood.trim()).filter(Boolean));
  const result: string[] = [];
  const seen = new Set<string>();
  for (const excerpt of excerpts) {
    const mood = String(excerpt.mood ?? "").trim();
    if (!mood || configured.has(mood) || seen.has(mood)) continue;
    seen.add(mood);
    result.push(mood);
  }
  return result;
}
