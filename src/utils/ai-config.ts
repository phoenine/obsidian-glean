import type { AiModelConfig, AiRuntime } from "../types";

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
 * - 拒绝空字符串、内部空白、javascript: / file: / ftp: 等非法 scheme。
 */
export function validateAiBaseUrl(raw: unknown): AiBaseUrlValidationResult {
  const rawValue = typeof raw === "string" ? raw : "";
  const value = rawValue.trim();
  if (!value) {
    return { ok: false, value: "", error: "API 地址不能为空" };
  }
  if (/\s/.test(rawValue)) {
    return { ok: false, value: "", error: "API 地址不能包含空白字符" };
  }
  if (!/^https?:\/\//i.test(value)) {
    return { ok: false, value: "", error: "API 地址只支持 http:// 或 https:// 开头" };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, value: "", error: "API 地址格式不正确" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, value: "", error: "API 地址只支持 http:// 或 https:// 开头" };
  }
  if (!parsed.hostname) {
    return { ok: false, value: "", error: "API 地址缺少主机名" };
  }
  return { ok: true, value, error: "" };
}

export function isAiRuntimeEnabled(runtime: unknown): boolean {
  return runtime === "openai-compatible" || runtime === "ollama" || runtime === "lm-studio";
}

export function isAiConfigEnabled(config: Pick<AiModelConfig, "runtime"> | null | undefined): boolean {
  return isAiRuntimeEnabled(config?.runtime);
}

export const AI_RUNTIME_LABELS: Record<AiRuntime, string> = {
  "openai-compatible": "OpenAI 兼容",
  "ollama": "Ollama（本地）",
  "lm-studio": "LM Studio（本地）",
  "disabled": "关闭"
};
