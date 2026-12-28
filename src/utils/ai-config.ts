import type { AiModelConfig, AiRuntime } from "../types";
import { t } from "../i18n";

export interface AiBaseUrlValidationResult {
  ok: boolean;
  /** 合法时为去除首尾空白后的地址；非法时为空字符串。 */
  value: string;
  /** 非法时的白话错误说明；合法时为空字符串。 */
  error: string;
}

/**
 * 共享的 AI API 地址校验（设置页与 transport 发请求前共用）：
 * - 只接受 http:// 或 https://；
 * - 必须能被 URL 解析且包含主机名（允许 localhost / 127.0.0.1 等本地地址）；
 * - 拒绝空字符串、内部空白、javascript: / file: / ftp: 等非法 scheme；
 * - 拒绝含用户名/密码、查询参数或 # 片段的地址，避免凭据进入错误文案或日志。
 */
export function validateAiBaseUrl(raw: unknown): AiBaseUrlValidationResult {
  const rawValue = typeof raw === "string" ? raw : "";
  const value = rawValue.trim();
  if (!value) {
    return { ok: false, value: "", error: t("ai.config.emptyUrl") };
  }
  if (/\s/.test(rawValue)) {
    return { ok: false, value: "", error: t("ai.config.whitespace") };
  }
  if (!/^https?:\/\//i.test(value)) {
    return { ok: false, value: "", error: t("ai.config.scheme") };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, value: "", error: t("ai.config.invalidFormat") };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, value: "", error: t("ai.config.scheme") };
  }
  if (!parsed.hostname) {
    return { ok: false, value: "", error: t("ai.config.missingHost") };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, value: "", error: t("ai.config.credentials") };
  }
  if (parsed.search || parsed.hash || value.includes("?") || value.includes("#")) {
    return { ok: false, value: "", error: t("ai.config.queryOrHash") };
  }
  if (pathnameContainsHiddenQueryOrHash(parsed.pathname)) {
    return { ok: false, value: "", error: t("ai.config.encodedQueryOrHash") };
  }
  return { ok: true, value, error: "" };
}

/**
 * 用于错误/超时文案的安全地址展示：只保留协议 + 主机 + 端口，
 * 不展示用户名/密码、路径、查询参数与 # 片段（非法地址回退为「该地址」）。
 */
export function formatAiBaseUrlForDisplay(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return t("ai.config.fallbackAddress");
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return t("ai.config.fallbackAddress");
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return t("ai.config.fallbackAddress");
  }
}

/** 检查路径中是否藏有字面量或（多重）百分号编码后的 ? / #（大小写不敏感）。 */
function pathnameContainsHiddenQueryOrHash(pathname: string): boolean {
  let current = pathname;
  for (let depth = 0; depth < 3; depth += 1) {
    if (current.includes("?") || current.includes("#") || /%3f|%23/i.test(current)) return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return /%3f|%23/i.test(current);
    }
    if (decoded === current) return false;
    current = decoded;
  }
  return current.includes("?") || current.includes("#") || /%3f|%23/i.test(current);
}

export function isAiRuntimeEnabled(runtime: unknown): boolean {
  return runtime === "openai-compatible" || runtime === "ollama" || runtime === "lm-studio";
}

export function isAiConfigEnabled(config: Pick<AiModelConfig, "runtime"> | null | undefined): boolean {
  return isAiRuntimeEnabled(config?.runtime);
}

export const AI_RUNTIME_LABELS: Record<AiRuntime, string> = {
  get "openai-compatible"(): string {
    return t("settings.ai.runtime.openai");
  },
  get "ollama"(): string {
    return t("settings.ai.runtime.ollama");
  },
  get "lm-studio"(): string {
    return t("settings.ai.runtime.lmStudio");
  },
  get "disabled"(): string {
    return t("settings.ai.runtime.disabled");
  }
};
