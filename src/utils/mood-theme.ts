/**
 * 笔记阅读视图读书卡片（dataviewjs 渲染的 .x-card）动态心情配色：
 * - 复用 mood-colors / explore-logic 统一解析（设置 moods + 摘抄遗留心情 + 配置色），
 *   把浅 / 深色 MoodPalette 转成作用域限定在 .x-card 的 CSS 变量与规则；
 * - 同时生成新模板稳定钩子 `.x-card.zz-mood[data-zz-mood="..."]` 与旧模板兼容
 *   `.x-card.x-mood-<name>` 的卡片 / ::after / .x-tag 规则；
 * - 所有心情名经 CSS 转义，颜色 token 均为校验过的 hex，避免任意 CSS 注入；
 * - 纯函数生成 CSS + 轻量 DOM 宿主 / 控制器，便于 Node 测试与 onload/onunload 生命周期管理。
 */
import type { Excerpt } from "../types";
import { resolveMoodPaletteMap } from "./explore-logic";
import {
  contrastRatio,
  mixHexColors,
  normalizeHexColor,
  type MoodPalette,
  type MoodPalettePair
} from "./mood-colors";

/** 注入到阅读视图 head 的全局样式元素 id。 */
export const MOOD_THEME_STYLE_ID = "zz-mood-theme";

const MIN_TEXT_CONTRAST = 4.5;

/** 单主题下笔记卡片使用的完整颜色 token（全部为校验过的 hex）。 */
export interface MoodCardThemeTokens {
  dot: string;
  bg: string;
  bgEnd: string;
  border: string;
  text: string;
  stripeFrom: string;
  stripeTo: string;
  tagBg: string;
  tagText: string;
}

export interface MoodCardThemeTokenPair {
  light: MoodCardThemeTokens;
  dark: MoodCardThemeTokens;
}

/**
 * 把任意主题调色板的 bg 与主色 dot 按比例混合，若导致正文文字对比度低于 AA
 * 则逐步减小主色占比回退到 bg 本身，保证标签 / 渐变底上的文字始终可读。
 */
function tintReadableOn(base: string, accent: string, accentWeight: number, text: string): string {
  const normalizedBase = normalizeHexColor(base);
  const normalizedAccent = normalizeHexColor(accent);
  const normalizedText = normalizeHexColor(text);
  if (!normalizedBase || !normalizedAccent || !normalizedText) {
    return normalizedBase ?? base;
  }
  const weight = Math.min(1, Math.max(0, accentWeight));
  for (let step = 0; step <= 20; step += 1) {
    const currentWeight = weight * (1 - step / 20);
    const candidate = mixHexColors(normalizedBase, normalizedAccent, 1 - currentWeight);
    if (contrastRatio(normalizedText, candidate) >= MIN_TEXT_CONTRAST) return candidate;
  }
  return normalizedBase;
}

function deriveThemeTokens(palette: MoodPalette, dark: boolean): MoodCardThemeTokens {
  const dot = normalizeHexColor(palette.dot) ?? palette.dot;
  const bg = normalizeHexColor(palette.bg) ?? palette.bg;
  const border = normalizeHexColor(palette.border) ?? palette.border;
  const text = normalizeHexColor(palette.text) ?? palette.text;
  const bgEnd = tintReadableOn(bg, dot, dark ? 0.08 : 0.07, text);
  const tagBg = tintReadableOn(bg, dot, dark ? 0.18 : 0.14, text);
  const stripeTo = mixHexColors(dot, bg, dark ? 0.55 : 0.6);
  return {
    dot,
    bg,
    bgEnd,
    border,
    text,
    stripeFrom: dot,
    stripeTo,
    tagBg,
    tagText: text
  };
}

/** 从统一浅 / 深色调色板派生笔记卡片额外 token（渐变条 / 卡底 / 标签底色等）。 */
export function deriveMoodCardThemeTokens(palette: MoodPalettePair): MoodCardThemeTokenPair {
  return {
    light: deriveThemeTokens(palette.light, false),
    dark: deriveThemeTokens(palette.dark, true)
  };
}

function isCssIdentifierCodeUnit(codeUnit: number): boolean {
  return (
    codeUnit >= 0x80 ||
    codeUnit === 0x2d ||
    codeUnit === 0x5f ||
    (codeUnit >= 0x30 && codeUnit <= 0x39) ||
    (codeUnit >= 0x41 && codeUnit <= 0x5a) ||
    (codeUnit >= 0x61 && codeUnit <= 0x7a)
  );
}

/**
 * 等价于 CSS.escape 的标识符转义实现（不依赖浏览器全局 CSS.escape）：
 * 处理空格、引号、反斜杠、分号、花括号、`</style>` 等潜在注入字符。
 */
export function escapeCssIdentifier(value: unknown): string {
  const input = String(value ?? "");
  let result = "";
  for (let index = 0; index < input.length; index += 1) {
    const codeUnit = input.charCodeAt(index);
    const char = input.charAt(index);
    if (codeUnit === 0x0000) {
      result += "\uFFFD";
      continue;
    }
    if (
      (codeUnit >= 0x0001 && codeUnit <= 0x001f) ||
      codeUnit === 0x007f ||
      (index === 0 && codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
      (index === 1 && codeUnit >= 0x0030 && codeUnit <= 0x0039 && input.charCodeAt(0) === 0x002d)
    ) {
      result += `\\${codeUnit.toString(16)} `;
      continue;
    }
    if (index === 0 && input.length === 1 && codeUnit === 0x002d) {
      result += `\\${char}`;
      continue;
    }
    if (codeUnit === 0x003c) {
      result += "\\3c ";
      continue;
    }
    if (codeUnit === 0x003e) {
      result += "\\3e ";
      continue;
    }
    if (isCssIdentifierCodeUnit(codeUnit)) {
      result += char;
      continue;
    }
    result += `\\${char}`;
  }
  return result;
}

function isCssStringSafeChar(codeUnit: number): boolean {
  return (
    codeUnit >= 0x80 ||
    codeUnit === 0x2e ||
    codeUnit === 0x2d ||
    codeUnit === 0x5f ||
    (codeUnit >= 0x30 && codeUnit <= 0x39) ||
    (codeUnit >= 0x41 && codeUnit <= 0x5a) ||
    (codeUnit >= 0x61 && codeUnit <= 0x7a)
  );
}

/**
 * 转义 CSS 双引号字符串 / 属性选择器值内容：
 * 控制字符用十六进制转义；ASCII 标点与空白（包括 `"`、`'`、`\`、空格、`;`、`{}`、
 * `:`、`<`、`>`、`/`）一律反斜杠转义，`</style>` 不会以原始形态出现在样式文本中。
 */
export function escapeCssString(value: unknown): string {
  const input = String(value ?? "");
  let result = "";
  for (let index = 0; index < input.length; index += 1) {
    const codeUnit = input.charCodeAt(index);
    const char = input.charAt(index);
    if (codeUnit === 0x0000) {
      result += "\uFFFD";
      continue;
    }
    if (codeUnit <= 0x001f || codeUnit === 0x007f) {
      result += `\\${codeUnit.toString(16)} `;
      continue;
    }
    if (codeUnit === 0x003c) {
      result += "\\3c ";
      continue;
    }
    if (codeUnit === 0x003e) {
      result += "\\3e ";
      continue;
    }
    if (isCssStringSafeChar(codeUnit)) {
      result += char;
      continue;
    }
    result += `\\${char}`;
  }
  return result;
}

function formatSelectorBlock(selectors: readonly string[], declarations: readonly string[]): string {
  return `${selectors.join(",\n")} {\n${declarations.join("\n")}\n}`;
}

function formatCardDeclarations(tokens: MoodCardThemeTokens): string[] {
  return [
    `  --zz-mood-card-dot: ${tokens.dot};`,
    `  --zz-mood-card-bg: ${tokens.bg};`,
    `  --zz-mood-card-bg-end: ${tokens.bgEnd};`,
    `  --zz-mood-card-border: ${tokens.border};`,
    `  --zz-mood-card-text: ${tokens.text};`,
    `  --zz-mood-card-stripe-from: ${tokens.stripeFrom};`,
    `  --zz-mood-card-stripe-to: ${tokens.stripeTo};`,
    `  --zz-mood-card-tag-bg: ${tokens.tagBg};`,
    `  --zz-mood-card-tag-text: ${tokens.tagText};`,
    "  background: linear-gradient(180deg, var(--zz-mood-card-bg) 0%, var(--zz-mood-card-bg-end) 100%);",
    "  border-color: var(--zz-mood-card-border);"
  ];
}

function formatCardRule(selectors: readonly string[], tokens: MoodCardThemeTokens): string {
  return formatSelectorBlock(selectors, formatCardDeclarations(tokens));
}

function formatAfterRule(selectors: readonly string[]): string {
  return formatSelectorBlock(
    selectors.map((selector) => `${selector}::after`),
    [
      "  background: linear-gradient(90deg, var(--zz-mood-card-stripe-from) 0%, var(--zz-mood-card-stripe-to) 100%);"
    ]
  );
}

function formatTagRule(selectors: readonly string[]): string {
  return formatSelectorBlock(
    selectors.map((selector) => `${selector} .x-tag`),
    [
      "  background: var(--zz-mood-card-tag-bg);",
      "  color: var(--zz-mood-card-tag-text);"
    ]
  );
}

/**
 * 生成全局 `<style id="zz-mood-theme">` 的样式文本：
 * - 心情集合 = 设置 moods ∪ 摘抄遗留心情，颜色走 resolveMoodPaletteMap 统一解析；
 * - 每个心情输出新模板钩子与旧模板兼容两套选择器；
 * - 浅色基础规则 + body.theme-dark 深色覆盖规则；
 * - 所有规则作用域限定在 `.x-card`，不产生裸全局规则。
 */
export function buildMoodThemeCss(
  moods: readonly string[],
  excerpts: readonly Pick<Excerpt, "mood">[] = [],
  moodColors?: Readonly<Record<string, string>>
): string {
  const paletteMap = resolveMoodPaletteMap(moods, excerpts, moodColors);
  const rules: string[] = [
    "/* 拾墨 Glean · 笔记卡片心情配色（由插件根据设置动态注入，请勿手改） */"
  ];
  for (const mood of Object.keys(paletteMap)) {
    const tokens = deriveMoodCardThemeTokens(paletteMap[mood]);
    const hookSelector = `.x-card.zz-mood[data-zz-mood="${escapeCssString(mood)}"]`;
    const legacySelector = `.x-card.x-mood-${escapeCssIdentifier(mood)}`;
    const lightSelectors = [hookSelector, legacySelector];
    const darkSelectors = lightSelectors.map((selector) => `body.theme-dark ${selector}`);
    rules.push(formatCardRule(lightSelectors, tokens.light));
    rules.push(formatAfterRule(lightSelectors));
    rules.push(formatTagRule(lightSelectors));
    rules.push(formatCardRule(darkSelectors, tokens.dark));
    rules.push(formatAfterRule(darkSelectors));
    rules.push(formatTagRule(darkSelectors));
  }
  return `${rules.join("\n\n")}\n`;
}

/** 轻量样式元素接口（Obsidian HTMLElement / 测试替身均满足）。 */
export interface MoodThemeStyleElement {
  id: string;
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

/** 轻量样式宿主：封装 document 查询 / 创建 / 挂载，便于无浏览器测试。 */
export interface MoodThemeStyleHost {
  listById(id: string): MoodThemeStyleElement[];
  createStyle(): MoodThemeStyleElement;
  appendStyle(element: MoodThemeStyleElement): void;
}

export function createMoodThemeStyleHost(doc: Document): MoodThemeStyleHost {
  return {
    listById(id: string): MoodThemeStyleElement[] {
      if (typeof doc.querySelectorAll === "function") {
        const matches = doc.querySelectorAll(`#${id}`);
        if (matches && matches.length > 0) {
          return Array.from(matches) as unknown as MoodThemeStyleElement[];
        }
      }
      const single = doc.getElementById(id);
      return single ? ([single] as unknown as MoodThemeStyleElement[]) : [];
    },
    createStyle(): MoodThemeStyleElement {
      return doc.createElement("style") as unknown as MoodThemeStyleElement;
    },
    appendStyle(element: MoodThemeStyleElement): void {
      const target = doc.head ?? doc.body ?? doc.documentElement;
      target?.appendChild(element as unknown as Node);
    }
  };
}

/** 动态样式控制器：注入 / 更新 / 去重 / 卸载移除。 */
export class MoodThemeStyleController {
  constructor(private host: MoodThemeStyleHost) {}

  update(
    moods: readonly string[],
    excerpts: readonly Pick<Excerpt, "mood">[] = [],
    moodColors?: Readonly<Record<string, string>>
  ): string {
    const css = buildMoodThemeCss(moods, excerpts, moodColors);
    this.applyCss(css);
    return css;
  }

  applyCss(css: string): void {
    const existing = this.host.listById(MOOD_THEME_STYLE_ID);
    const [first, ...duplicates] = existing;
    for (const duplicate of duplicates) duplicate.remove();
    let style = first;
    if (!style) {
      style = this.host.createStyle();
      style.id = MOOD_THEME_STYLE_ID;
      style.setAttribute("data-zz-mood-theme", "true");
      this.host.appendStyle(style);
    }
    if (style.textContent !== css) style.textContent = css;
  }

  remove(): void {
    for (const style of this.host.listById(MOOD_THEME_STYLE_ID)) {
      style.remove();
    }
  }

  getCss(): string | null {
    const [style] = this.host.listById(MOOD_THEME_STYLE_ID);
    return style ? style.textContent : null;
  }
}
