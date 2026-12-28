import { requestUrl } from "obsidian";
import type { AiModelConfig } from "../../types";
import { formatAiBaseUrlForDisplay, validateAiBaseUrl } from "../../utils/ai-config";

const REQUEST_TIMEOUT_MS = 120000;
export const CONNECTION_TEST_TIMEOUT_MS = 10000;
const REDACTED = "[REDACTED]";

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

export interface AiRequestOptions {
  /** 覆盖默认请求超时（测试使用）。 */
  timeoutMs?: number;
}

/** 轻量 AI transport：非流式 OpenAI-compatible `/chat/completions` 调用与连接测试。 */
export class AiTransport {
  async requestJson<T>(config: AiModelConfig, messages: ChatMessage[], options: AiRequestOptions = {}): Promise<T> {
    try {
      const text = await this.requestText(config, messages, true, options);
      return parseJsonResponse<T>(text);
    } catch (error) {
      throw sanitizeAiError(error, config);
    }
  }

  async requestText(
    config: AiModelConfig,
    messages: ChatMessage[],
    json = false,
    options: AiRequestOptions = {}
  ): Promise<string> {
    try {
      return await this.requestTextInner(config, messages, json, options);
    } catch (error) {
      throw sanitizeAiError(error, config);
    }
  }

  private async requestTextInner(
    config: AiModelConfig,
    messages: ChatMessage[],
    json: boolean,
    options: AiRequestOptions
  ): Promise<string> {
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

    const safeBaseUrl = formatAiBaseUrlForDisplay(baseUrl);
    const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : REQUEST_TIMEOUT_MS;
    const timeoutMessage = `AI 请求超时（${formatTimeoutLabel(timeoutMs)}）。请检查 ${safeBaseUrl} 是否可达。`;
    let response;
    try {
      response = await withTimeout(
        requestUrl({
          url: `${baseUrl}/chat/completions`,
          method: "POST",
          headers,
          body: JSON.stringify(body),
          throw: false
        }),
        timeoutMs,
        timeoutMessage
      );
    } catch (error) {
      if (error instanceof AiTimeoutError) throw error;
      // 网络层错误可能携带请求地址或请求头，统一替换为不泄露任何凭据的简明原因。
      throw new Error(`AI 请求失败：无法连接到 ${safeBaseUrl}，请检查网络或服务是否已启动。`);
    }

    if (response.status < 200 || response.status >= 300) {
      // 先对完整响应体脱敏再截断，避免 Key 恰好跨越 220 字符截断边界时只泄露半截。
      const redactedDetail = redactSensitiveText(response.text ?? "", config.apiKey);
      const detail = redactedDetail.slice(0, 220).trim() || `HTTP ${response.status}`;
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
 * - OpenAI 兼容服务必须已填写 API Key 才发起探测，本地 Ollama / LM Studio 可留空；
 * - 任何返回文案都经过 API Key / Bearer 脱敏，绝不回显 Key。
 */
export async function testConnection(
  config: AiModelConfig,
  options: AiConnectionTestOptions = {}
): Promise<AiConnectionTestResult> {
  const startedAt = Date.now();
  const elapsed = (): number => Math.max(0, Date.now() - startedAt);
  const safe = (message: string): string => redactSensitiveText(message, config.apiKey);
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
  if (config.runtime === "openai-compatible" && !config.apiKey.trim()) {
    return fail("API Key 为空，请在拾墨设置中填写后再测试连接。");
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
      return fail(`连接超时（${formatTimeoutLabel(timeoutMs)}），请检查 API 地址与网络是否可达。`);
    }
    return fail("连接失败：无法连接到该地址，请检查网络或服务是否已启动。");
  }
}

/** 把异常统一包装为不含 API Key / Bearer 值 / 凭据地址的错误（transport 出口兜底）。 */
export function sanitizeAiError(error: unknown, config: Pick<AiModelConfig, "apiKey"> | string): Error {
  const apiKey = typeof config === "string" ? config : config.apiKey;
  const raw = error instanceof Error ? error.message : String(error);
  return new Error(redactSensitiveText(raw, apiKey));
}

/**
 * 统一脱敏：替换配置的 API Key（含任意大小写百分号编码 / 逐字符编码变体）与任意
 * Authorization Bearer 值，并把文案中出现的 http(s) 地址清洗为仅协议+主机+端口的安全展示值。
 */
export function redactSensitiveText(message: string, apiKey?: string | null): string {
  let text = String(message ?? "");
  const secrets = new Set<string>();
  if (typeof apiKey === "string") {
    if (apiKey.trim()) secrets.add(apiKey.trim());
    if (apiKey) secrets.add(apiKey);
  }
  for (const secret of secrets) {
    if (!secret) continue;
    const encodedPattern = buildEncodedSecretPattern(secret);
    if (encodedPattern) {
      text = text.replace(encodedPattern, REDACTED);
    } else {
      text = text.split(secret).join(REDACTED);
    }
  }
  text = text.replace(/Bearer\s+[^\s"'<>，。；]+/gi, `Bearer ${REDACTED}`);
  text = text.replace(/https?:\/\/[^\s"'<>()[\]{}，。；]+/gi, (url) => formatAiBaseUrlForDisplay(url));
  return text;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hexCharClass(hexChar: string): string {
  const lower = hexChar.toLowerCase();
  if (/[0-9]/.test(lower)) return lower;
  return `[${lower}${lower.toUpperCase()}]`;
}

function percentBytePattern(byteHex: string): string {
  const normalized = byteHex.toLowerCase();
  return `%${hexCharClass(normalized[0] ?? "0")}${hexCharClass(normalized[1] ?? "0")}`;
}

/**
 * 为每个字符同时匹配字面量与其 UTF-8 字节的百分号编码（hex 大小写不敏感），
 * 从而覆盖 raw Key、encodeURIComponent/encodeURI、任意大小写混合以及逐字符编码形式。
 */
function buildEncodedSecretPattern(secret: string): RegExp | null {
  if (!secret) return null;
  try {
    let pattern = "";
    for (const char of Array.from(secret)) {
      const literal = escapeRegExp(char);
      const codePoint = char.codePointAt(0) ?? 0;
      let encoded: string;
      if (codePoint < 128) {
        encoded = percentBytePattern(codePoint.toString(16).padStart(2, "0"));
      } else {
        const percentEncoded = encodeURIComponent(char);
        const bytes = percentEncoded.match(/%[0-9a-fA-F]{2}/g) ?? [];
        if (bytes.length === 0) {
          encoded = literal;
        } else {
          encoded = bytes.map((byte) => percentBytePattern(byte.slice(1))).join("");
        }
      }
      pattern += `(?:${literal}|${encoded})`;
    }
    // 字面量分支也按大小写不敏感匹配，保守覆盖“把整个编码串大小写变换”的等价/近似泄露形式。
    return new RegExp(pattern, "gi");
  } catch {
    return null;
  }
}

function formatTimeoutLabel(timeoutMs: number): string {
  if (timeoutMs >= 1000) return `${Math.round(timeoutMs / 1000)}s`;
  return `${timeoutMs}ms`;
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

/**
 * 等待 Promise 并超时。
 * Obsidian 的 requestUrl 不提供 AbortSignal/取消能力（见 obsidian.d.ts），因此无法真正中止底层请求；
 * 这里保证：
 * - 超时后 Promise 只 settle 一次，晚到的成功/失败结果被安全吞掉，不会二次回调或触发写入；
 * - 底层 Promise 同时挂上 resolve/reject 处理器，避免超时后的晚到拒绝成为未处理拒绝；
 * - 无论正常返回、异常还是超时都会清理计时器，不遗留定时器泄漏。
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const settle = (run: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      run();
    };
    timer = setTimeout(() => settle(() => reject(new AiTimeoutError(message))), timeoutMs);
    promise.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error))
    );
  });
}
