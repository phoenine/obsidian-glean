/**
 * 笔记阅读视图读书卡片（dataviewjs 渲染的 .x-card）动态心情配色：
 * - 复用 mood-colors / explore-logic 统一解析（设置 moods + 摘抄遗留心情 + 配置色），
 *   把浅 / 深色 MoodPalette 转成卡片 token；
 * - 不向 document 注入 <style> / <link> 元素：令牌以 CSS 自定义属性直接写到匹配的 .x-card 元素上，
 *   背景 / 渐变条 / 标签等静态样式由 styles.css 的 .x-card.zz-mood-xcard-themed 规则消费；
 * - 兼容新模板 data-zz-mood 属性与旧模板 x-mood-* 类名；通过 MutationObserver 覆盖阅读视图、
 *   工作台与 popout 窗口的新增卡片，卸载时断开监听并清理内联变量与标记类；
 * - 纯逻辑可在 Node 测试与无浏览器环境直接验证。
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

/** 动态配色应用到卡片后添加的标记类（styles.css 静态规则与清理用）。 */
export const MOOD_CARD_THEME_CLASS = "zz-mood-xcard-themed";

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

const CARD_TOKEN_VAR_KEYS: ReadonlyArray<readonly [keyof MoodCardThemeTokens, string]> = [
  ["dot", "dot"],
  ["bg", "bg"],
  ["bgEnd", "bg-end"],
  ["border", "border"],
  ["text", "text"],
  ["stripeFrom", "stripe-from"],
  ["stripeTo", "stripe-to"],
  ["tagBg", "tag-bg"],
  ["tagText", "tag-text"]
];

/** 卡片上会写入的全部内联 CSS 自定义属性名（卸载与失配清理时逐一移除）。 */
export const MOOD_CARD_THEME_VAR_NAMES: readonly string[] = [
  ...CARD_TOKEN_VAR_KEYS.map(([, suffix]) => `--zz-mood-card-light-${suffix}`),
  ...CARD_TOKEN_VAR_KEYS.map(([, suffix]) => `--zz-mood-card-dark-${suffix}`)
];

/**
 * 解析心情集合（设置 ∪ 摘抄遗留）为每张卡片使用的浅 / 深色 token 映射。
 * 任意心情名只作为 Map 键查找，不参与 CSS 选择器或字符串拼接。
 */
export function buildMoodCardThemeMap(
  moods: readonly string[],
  excerpts: readonly Pick<Excerpt, "mood">[] = [],
  moodColors?: Readonly<Record<string, string>>
): Map<string, MoodCardThemeTokenPair> {
  const paletteMap = resolveMoodPaletteMap(moods, excerpts, moodColors);
  const themes = new Map<string, MoodCardThemeTokenPair>();
  for (const mood of Object.keys(paletteMap)) {
    const palette = paletteMap[mood];
    if (palette) themes.set(mood, deriveMoodCardThemeTokens(palette));
  }
  return themes;
}

/** 生成写到卡片元素上的浅 / 深色 CSS 自定义属性（全部为校验过的 hex）。 */
export function moodCardThemeStyleVars(tokens: MoodCardThemeTokenPair): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [key, suffix] of CARD_TOKEN_VAR_KEYS) {
    vars[`--zz-mood-card-light-${suffix}`] = tokens.light[key];
    vars[`--zz-mood-card-dark-${suffix}`] = tokens.dark[key];
  }
  return vars;
}

function trimMoodName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/**
 * 读取卡片心情名：优先新模板 data-zz-mood 属性；否则兼容旧模板 x-mood-<name> 类名。
 * 当提供 knownMoods 时按完整心情名（包括含空格名字）优先匹配。
 */
export function resolveMoodCardMood(element: Element, knownMoods?: Iterable<string>): string | null {
  const attrMood = trimMoodName(element.getAttribute("data-zz-mood"));
  if (attrMood) return attrMood;
  const classAttr = element.getAttribute("class") ?? "";
  if (!classAttr) return null;
  if (knownMoods) {
    const sorted = [...knownMoods]
      .map((name) => name.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    for (const mood of sorted) {
      const marker = `x-mood-${mood}`;
      let start = classAttr.indexOf(marker);
      while (start >= 0) {
        const before = start === 0 ? " " : classAttr[start - 1];
        const end = start + marker.length;
        const after = end >= classAttr.length ? " " : classAttr[end];
        if (/\s/.test(before) && /\s/.test(after)) return mood;
        start = classAttr.indexOf(marker, start + 1);
      }
    }
  }
  for (const token of classAttr.split(/\s+/)) {
    if (token.startsWith("x-mood-") && token.length > "x-mood-".length) {
      return token.slice("x-mood-".length);
    }
  }
  return null;
}

/** 卡片元素上需要的最小 DOM 能力（真实 HTMLElement 与测试替身均满足）。 */
export interface MoodCardStyleElement {
  getAttribute(name: string): string | null;
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
  classList: {
    add(...tokens: string[]): void;
    remove(...tokens: string[]): void;
  };
}

/** 把一组浅/深色 token 写成卡片内联 CSS 变量；传入 null 则清理变量与标记类。 */
export function applyMoodCardTheme(
  element: MoodCardStyleElement,
  tokens: MoodCardThemeTokenPair | null
): void {
  if (!tokens) {
    for (const name of MOOD_CARD_THEME_VAR_NAMES) {
      element.style.removeProperty(name);
    }
    element.classList.remove(MOOD_CARD_THEME_CLASS);
    return;
  }
  const vars = moodCardThemeStyleVars(tokens);
  for (const [name, value] of Object.entries(vars)) {
    element.style.setProperty(name, value);
  }
  element.classList.add(MOOD_CARD_THEME_CLASS);
}

/** 文档来源宿主：真实桌面端返回主文档与所有 popout 窗口文档。 */
export interface MoodThemeStyleHost {
  getDocuments(): readonly Document[];
}

export function createMoodThemeDocumentHost(getDocuments: () => readonly Document[]): MoodThemeStyleHost {
  return { getDocuments };
}

function isHtmlElementNode(node: Node | null | undefined): node is HTMLElement {
  return Boolean(node && node.nodeType === 1);
}

function queryCardElements(doc: Document): HTMLElement[] {
  if (!doc || typeof doc.querySelectorAll !== "function") return [];
  return Array.from(doc.querySelectorAll<HTMLElement>(".x-card"));
}

/**
 * 卡片心情配色控制器：
 * - 每次 update 重新解析 token 并同步到当前所有文档；
 * - 为每个文档挂 MutationObserver，捕获阅读视图 / popout 中后渲染的 .x-card；
 * - remove 断开全部监听、移除写入的 CSS 变量与标记类，支持再次 update 重新启用。
 */
export class MoodThemeStyleController {
  private readonly host: MoodThemeStyleHost;
  private themes = new Map<string, MoodCardThemeTokenPair>();
  private knownMoods: string[] = [];
  private observers = new Map<Document, () => void>();
  private documents = new Set<Document>();

  constructor(host: MoodThemeStyleHost) {
    this.host = host;
  }

  update(
    moods: readonly string[],
    excerpts: readonly Pick<Excerpt, "mood">[] = [],
    moodColors?: Readonly<Record<string, string>>
  ): void {
    this.themes = buildMoodCardThemeMap(moods, excerpts, moodColors);
    this.knownMoods = [...this.themes.keys()].sort((a, b) => b.length - a.length);
    this.sync();
  }

  /** 同步文档集合（含新打开的 popout）并应用当前配色。 */
  sync(): void {
    const documents = this.host.getDocuments().filter((doc): doc is Document => Boolean(doc));
    const nextDocuments = new Set(documents);
    for (const [doc, disconnect] of [...this.observers]) {
      if (!nextDocuments.has(doc)) {
        disconnect();
        this.observers.delete(doc);
        this.documents.delete(doc);
        for (const element of queryCardElements(doc)) {
          applyMoodCardTheme(element, null);
        }
      }
    }
    for (const doc of documents) {
      this.documents.add(doc);
      if (!this.observers.has(doc)) {
        const disconnect = this.observeDocument(doc);
        if (disconnect) this.observers.set(doc, disconnect);
      }
      this.applyDocument(doc);
    }
  }

  remove(): void {
    for (const disconnect of this.observers.values()) disconnect();
    this.observers.clear();
    for (const doc of this.documents) {
      for (const element of queryCardElements(doc)) {
        applyMoodCardTheme(element, null);
      }
    }
    this.documents.clear();
    this.themes = new Map();
    this.knownMoods = [];
  }

  private observeDocument(doc: Document): (() => void) | null {
    const ObserverCtor = doc.defaultView?.MutationObserver;
    const target = doc.body ?? doc.documentElement;
    if (typeof ObserverCtor !== "function" || !target) return null;
    let observer: MutationObserver;
    try {
      observer = new ObserverCtor((records) => this.handleMutations(records));
      observer.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-zz-mood"]
      });
    } catch {
      return null;
    }
    return () => observer.disconnect();
  }

  private handleMutations(records: readonly MutationRecord[]): void {
    for (const record of records) {
      if (record.type === "attributes") {
        const target = record.target;
        if (isHtmlElementNode(target) && typeof target.matches === "function" && target.matches(".x-card")) {
          this.applyElement(target);
        }
        continue;
      }
      if (record.type !== "childList") continue;
      for (const node of Array.from(record.addedNodes)) {
        if (!isHtmlElementNode(node)) continue;
        if (typeof node.matches === "function" && node.matches(".x-card")) {
          this.applyElement(node);
        }
        if (typeof node.querySelectorAll === "function") {
          for (const element of Array.from(node.querySelectorAll<HTMLElement>(".x-card"))) {
            this.applyElement(element);
          }
        }
      }
    }
  }

  private applyDocument(doc: Document): void {
    for (const element of queryCardElements(doc)) {
      this.applyElement(element);
    }
  }

  private applyElement(element: HTMLElement): void {
    const mood = resolveMoodCardMood(element, this.knownMoods);
    const tokens = mood ? this.themes.get(mood) ?? null : null;
    applyMoodCardTheme(element, tokens);
  }
}
