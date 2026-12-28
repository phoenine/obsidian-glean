/**
 * 拾墨界面文案 i18n 基础设施：
 * - 支持显式语言设置（zh / en）与跟随 Obsidian（auto）；
 * - auto 读取 Obsidian 的 getLanguage()：zh* 视为简体中文，其余非空语言视为 English，
 *   读取失败 / 空值回退 zh（兼容旧界面与既有测试）；
 * - t(key, vars?) 按当前 locale 取文案并支持 {name} 占位符插值；
 * - 缺失文案运行时回退 zh，再回退 key 本身。
 */
import { getLanguage } from "obsidian";
import type { AppLanguage, ZhaiZhaiSettings } from "../types";
import { en } from "./en";
import { zh, type TranslationDictionary, type TranslationKey } from "./zh";

export type { TranslationKey, TranslationDictionary } from "./zh";

export type Locale = "zh" | "en";
export type TranslationVars = Record<string, string | number>;
export type LocaleChangeListener = (locale: Locale) => void;

const DICTIONARIES: Record<Locale, TranslationDictionary> = { zh, en };

let currentLanguage: AppLanguage = "auto";
let currentLocale: Locale = "zh";
const localeListeners = new Set<LocaleChangeListener>();

function readObsidianLanguage(): string | null {
  try {
    if (typeof getLanguage !== "function") return null;
    const value = getLanguage();
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** 纯解析：把语言设置与系统语言解析为界面 locale（不读取 Obsidian 全局状态）。 */
export function resolveLocaleForLanguage(language: AppLanguage, systemLanguage?: string | null): Locale {
  if (language === "zh") return "zh";
  if (language === "en") return "en";
  const raw = typeof systemLanguage === "string" ? systemLanguage.trim().toLowerCase() : "";
  if (!raw) return "zh";
  if (raw === "zh" || raw.startsWith("zh-") || raw.startsWith("zh_")) return "zh";
  return "en";
}

/**
 * 解析语言设置对应的界面 locale：
 * - "zh" / "en" 显式覆盖系统语言；
 * - "auto" 未传 systemLanguage 时读取 Obsidian getLanguage()，缺失 / 异常回退 zh。
 */
export function resolveLocale(language: AppLanguage, systemLanguage?: string | null): Locale {
  if (language === "zh" || language === "en") return language;
  const effective = systemLanguage === undefined ? readObsidianLanguage() : systemLanguage;
  return resolveLocaleForLanguage("auto", effective);
}

function interpolate(template: string, vars?: TranslationVars): string {
  if (!vars) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) => (
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  ));
}

/** 按指定 locale 取文案（测试与特殊场景用）；缺失 en 回退 zh，再回退 key。 */
export function translate(locale: Locale, key: TranslationKey, vars?: TranslationVars): string {
  const dictionary = DICTIONARIES[locale] ?? zh;
  let template: string | undefined = dictionary[key];
  if (typeof template !== "string" || template.length === 0) template = zh[key];
  if (typeof template !== "string" || template.length === 0) return String(key);
  return interpolate(template, vars);
}

/** 按当前 locale 取界面文案。 */
export function t(key: TranslationKey, vars?: TranslationVars): string {
  return translate(currentLocale, key, vars);
}

export function getCurrentLocale(): Locale {
  return currentLocale;
}

export function getCurrentLanguage(): AppLanguage {
  return currentLanguage;
}

/** 更新当前语言设置并解析 locale；locale 变化时通知监听者。 */
export function setLanguage(language: AppLanguage): Locale {
  const safeLanguage: AppLanguage = language === "zh" || language === "en" ? language : "auto";
  currentLanguage = safeLanguage;
  const nextLocale = resolveLocale(safeLanguage);
  if (nextLocale !== currentLocale) {
    currentLocale = nextLocale;
    for (const listener of [...localeListeners]) {
      try {
        listener(currentLocale);
      } catch (error) {
        console.error("拾墨语言切换监听失败", error);
      }
    }
  }
  return currentLocale;
}

/** 从插件设置同步当前 locale（main 加载设置后 / 每次保存设置后调用）。 */
export function setLanguageFromSettings(settings: Pick<ZhaiZhaiSettings, "language">): Locale {
  return setLanguage(settings?.language ?? "auto");
}

/** 订阅 locale 变化；返回取消订阅函数。 */
export function onLocaleChange(listener: LocaleChangeListener): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}
