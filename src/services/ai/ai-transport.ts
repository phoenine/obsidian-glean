import { requestUrl } from "obsidian";
import type { AiModelConfig } from "../../types";
import { validateAiBaseUrl } from "../../utils/ai-config";

const REQUEST_TIMEOUT_MS = 120000;
export const CONNECTION_TEST_TIMEOUT_MS = 10000;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiConnectionTestResult {
  ok: boolean;
  status?: number;
  message: string;
  elapsedMs: number;
}

export interface AiConnectionTestOptions {
  /** 覆盖默认 10s 超时（测试或特殊场景使用）。 */
  timeoutMs?: number;
}

/** 轻量 AI transport：非流式 OpenAI-compatible `/chat/completions` 调用与连接测试。 */
export class AiTransport {
  async requestJson<T>(config: AiModelConfig, messages: ChatMessage[]): Promise<T> {
    const text = await this.requestText(config, messages, true);
    try {
      return parseJsonResponse<T>(text);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async requestText(config: AiModelConfig, messages: ChatMessage[], json = false): Promise<string> {
    const baseUrl = assertModelConfig(config);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json"
    };
    if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;

    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      temperature: 0.4
    };
    if (json) {
      body.response_format = { type: "json_object" };
    }

    const timeoutMessage = `AI 请求超时（${REQUEST_TIMEOUT_MS / 1000}s）。请检查 ${baseUrl} 是否可达。`;
    const response = await withTimeout(
      requestUrl({
        url: `${baseUrl}/chat/completions`,
        method: "POST",
        headers,
        body: JSON.stringify(body),
        throw: false
      }),
      REQUEST_TIMEOUT_MS,
      timeoutMessage
    );

    if (response.status < 200 || response.status >= 300) {
      const detail = response.text?.slice(0, 220) || `HTTP ${response.status}`;
      throw new Error(`AI 请求失败：${detail}`);
    }
    const content = response.json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("AI 未返回有效内容。");
    }
    return content.trim();
  }
}

/**
 * 校验模型配置并返回规范化后的 API 地址（去除尾部斜杠）。
 * 设置页与 transport 共用同一套 Base URL 规则；错误保持白话可读。
 */
export function assertModelConfig(config: AiModelConfig): string {
  if (config.runtime === "disabled") {
    throw new Error("AI 教练未启用，可在设置中开启。");
  }
  const urlValidation = validateAiBaseUrl(config.apiBaseUrl);
  if (!urlValidation.ok) {
    throw new Error(`API 地址无效：${urlValidation.error}，请在拾墨设置中修正。`);
  }
  if (!config.model.trim()) {
    throw new Error("AI 模型 ID 为空，请在拾墨设置中配置。");
  }
  if (config.runtime === "openai-compatible" && !config.apiKey.trim()) {
    throw new Error("API Key 为空，请在拾墨设置中配置。");
  }
  return urlValidation.value.replace(/\/+$/g, "");
}

/**
 * 轻量连接测试：GET {baseUrl}/models，带 Authorization 头，约 10s 超时。
 * - 只探测服务可用性，不发送摘抄原文或思考内容；
 * - 任何返回文案都经过 API Key 脱敏，绝不回显 Key。
 */
export async function testConnection(
  config: AiModelConfig,
  options: AiConnectionTestOptions = {}
): Promise<AiConnectionTestResult> {
  const startedAt = Date.now();
  const elapsed = (): number => Math.max(0, Date.now() - startedAt);
  const safe = (message: string): string => redactApiKey(message, config.apiKey);
  const fail = (message: string, status?: number): AiConnectionTestResult => ({
    ok: false,
    message: safe(message),
    elapsedMs: elapsed(),
    ...(status !== undefined ? { status } : {})
  });

  if (config.runtime === "disabled") {
    return fail("AI 教练未启用，请先选择服务商并确认启用。");
  }
  const validation = validateAiBaseUrl(config.apiBaseUrl);
  if (!validation.ok) {
    return fail(`API 地址无效：${validation.error}。`);
  }
  const baseUrl = validation.value.replace(/\/+$/g, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : CONNECTION_TEST_TIMEOUT_MS;

  try {
    const response = await withTimeout(
      requestUrl({
        url: `${baseUrl}/models`,
        method: "GET",
        headers,
        throw: false
      }),
      timeoutMs,
      "timeout"
    );
    const status = typeof response?.status === "number" ? response.status : 0;
    if (status >= 200 && status < 300) {
      const elapsedMs = elapsed();
      return {
        ok: true,
        status,
        message: safe(`连接成功（HTTP ${status}，耗时 ${elapsedMs}ms）`),
        elapsedMs
      };
    }
    if (status === 401 || status === 403) {
      return fail(`连接失败：服务拒绝了请求（HTTP ${status}），请检查 API Key 是否正确。`, status);
    }
    return fail(
      status > 0
        ? `连接失败：服务返回 HTTP ${status}，请检查 API 地址是否正确。`
        : "连接失败：未收到有效的 HTTP 响应，请检查 API 地址。",
      status > 0 ? status : undefined
    );
  } catch (error) {
    if (error instanceof AiTimeoutError) {
      const seconds = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`;
      return fail(`连接超时（${seconds}），请检查 API 地址与网络是否可达。`);
    }
    return fail("连接失败：无法连接到该地址，请检查网络或服务是否已启动。");
  }
}

function redactApiKey(message: string, apiKey: string): string {
  const secret = apiKey.trim();
  if (!secret) return message;
  return message.split(secret).join("***");
}

export function parseJsonResponse<T>(text: string): T {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const raw = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(raw) as T;
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(raw.slice(start, end + 1)) as T;
    }
    throw new Error("AI 返回内容不是有效 JSON。");
  }
}

class AiTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiTimeoutError";
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AiTimeoutError(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
